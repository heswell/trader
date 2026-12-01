import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { appendArchive, BACKUP_DIR, syncDir } from "./files";
import { acquireLock } from "./lock";
import { SnapshotBuilder, snapshotRecords } from "./snapshotRecords";
import type {
  LoadResult,
  PersistenceStore,
  StoreEntry,
  StoreOptions,
} from "./types";

interface JournalRow {
  seq: number;
  ts: number;
  stream: string;
  data: string;
}

/**
 * SQLite store (bun:sqlite, WAL mode): a `journal` table of entries, a
 * single-row `snapshot` table and its records in `snapshot_records` (older
 * databases hold the whole snapshot in `snapshot.data`, which is '' now). A
 * snapshot replaces them and deletes the entries it covers in one
 * transaction. `fsync` maps to
 * `PRAGMA synchronous=FULL` (else NORMAL: durable across a process crash,
 * the last transactions may be lost on power failure).
 */
export class SqliteStore implements PersistenceStore {
  readonly kind = "sqlite" as const;
  readonly location: string;
  readonly #db: Database;
  readonly #insert;
  #seq = 0;
  #sinceSnapshot = 0;
  #unlock: (() => void) | undefined;

  constructor(file: string, { fsync = false }: StoreOptions = {}) {
    this.location = file === ":memory:" ? file : resolve(file);
    if (file !== ":memory:") {
      mkdirSync(dirname(this.location), { recursive: true });
      this.#unlock = acquireLock(
        `${this.location}.lock`,
        `database ${this.location}`,
      );
    }
    const db = new Database(this.location, { create: true, strict: true });
    db.exec("PRAGMA journal_mode = WAL");
    db.exec(`PRAGMA synchronous = ${fsync ? "FULL" : "NORMAL"}`);
    db.exec(
      "CREATE TABLE IF NOT EXISTS journal (seq INTEGER PRIMARY KEY, ts INTEGER NOT NULL, stream TEXT NOT NULL, data TEXT NOT NULL)",
    );
    db.exec(
      "CREATE TABLE IF NOT EXISTS snapshot (id INTEGER PRIMARY KEY CHECK (id = 1), seq INTEGER NOT NULL, ts INTEGER NOT NULL, data TEXT NOT NULL)",
    );
    db.exec(
      "CREATE TABLE IF NOT EXISTS snapshot_records (n INTEGER PRIMARY KEY, data TEXT NOT NULL)",
    );
    this.#db = db;
    this.#insert = db.prepare(
      "INSERT INTO journal (seq, ts, stream, data) VALUES ($seq, $ts, $stream, $data)",
    );
  }

  load(): LoadResult {
    const row = this.#db
      .query("SELECT seq, ts, data FROM snapshot WHERE id = 1")
      .get() as { seq: number; ts: number; data: string } | null;
    const snapshot = row
      ? {
          seq: row.seq,
          ts: row.ts,
          data: row.data === "" ? this.#records() : JSON.parse(row.data),
        }
      : undefined;
    const after = snapshot?.seq ?? 0;
    const entries: StoreEntry[] = [];
    const rows = this.#db
      .query(
        "SELECT seq, ts, stream, data FROM journal WHERE seq > $after ORDER BY seq",
      )
      .iterate({ after }) as Iterable<JournalRow>;
    for (const { seq, ts, stream, data } of rows)
      entries.push({ seq, ts, stream, data: JSON.parse(data) });
    this.#seq = entries.length ? entries[entries.length - 1].seq : after;
    this.#sinceSnapshot = entries.length;
    return { snapshot, entries, warnings: [] };
  }

  #records() {
    const builder = new SnapshotBuilder();
    const rows = this.#db
      .query("SELECT data FROM snapshot_records ORDER BY n")
      .iterate() as Iterable<{ data: string }>;
    for (const { data } of rows) builder.add(JSON.parse(data));
    if (builder.value === undefined) throw Error("the snapshot has no records");
    return builder.value as Record<string, unknown>;
  }

  append(stream: string, data: unknown, ts: number) {
    const seq = ++this.#seq;
    this.#insert.run({ seq, ts, stream, data: JSON.stringify(data) });
    this.#sinceSnapshot++;
    return seq;
  }

  snapshot(data: Record<string, unknown>, ts: number) {
    const seq = this.#seq;
    this.#db.transaction(() => {
      this.#db.exec("DELETE FROM snapshot_records");
      const insert = this.#db.query(
        "INSERT INTO snapshot_records (n, data) VALUES ($n, $data)",
      );
      let n = 0;
      for (const record of snapshotRecords(data))
        insert.run({ n: n++, data: JSON.stringify(record) });
      this.#db
        .query(
          "INSERT OR REPLACE INTO snapshot (id, seq, ts, data) VALUES (1, $seq, $ts, '')",
        )
        .run({ seq, ts });
      this.#db.query("DELETE FROM journal WHERE seq <= $seq").run({ seq });
    })();
    this.#sinceSnapshot = 0;
  }

  archive(day: string, records: Iterable<unknown>) {
    if (this.location === ":memory:") return;
    appendArchive(dirname(this.location), day, records);
  }

  /** A copy of the database in `backups/<name>`. */
  backup(name: string) {
    if (this.location === ":memory:") return this.location;
    const parent = join(dirname(this.location), BACKUP_DIR);
    const target = join(parent, name);
    const tmp = `${target}.tmp`;
    if (existsSync(target)) throw Error(`backup ${target} already exists`);
    rmSync(tmp, { force: true, recursive: true });
    mkdirSync(tmp, { recursive: true });
    this.#db
      .query("VACUUM INTO $file")
      .run({ file: join(tmp, basename(this.location)) });
    renameSync(tmp, target);
    syncDir(parent);
    return target;
  }

  get entriesSinceSnapshot() {
    return this.#sinceSnapshot;
  }

  clear() {
    this.#db.transaction(() => {
      this.#db.exec("DELETE FROM journal");
      this.#db.exec("DELETE FROM snapshot");
      this.#db.exec("DELETE FROM snapshot_records");
    })();
    this.#seq = 0;
    this.#sinceSnapshot = 0;
  }

  close() {
    this.#db.close();
    this.#unlock?.();
    this.#unlock = undefined;
  }
}
