import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
} from "node:fs";
import { join, resolve } from "node:path";
import {
  appendArchive,
  BACKUP_DIR,
  LineWriter,
  readLines,
  syncDir,
  writeAll,
} from "./files";
import { acquireLock } from "./lock";
import { readJsonFile } from "./readJsonFile";
import {
  SnapshotBuilder,
  type SnapshotRecord,
  snapshotRecords,
} from "./snapshotRecords";
import type {
  LoadResult,
  PersistenceStore,
  StoredSnapshot,
  StoreEntry,
  StoreOptions,
} from "./types";

/** Format 2 is `.ndjson`; format 1 (one JSON value) was `.json`. */
const SNAPSHOT = /^snapshot-(\d+)\.(?:nd)?json$/;
const SNAPSHOT_TMP = /^snapshot-\d+\.(?:nd)?json\.tmp$/;
const JOURNAL = /^journal-(\d+)\.ndjson$/;
export const LOCK = "LOCK";
const pad = (n: number) => String(n).padStart(12, "0");

/**
 * Versions from before format 2 don't see `.ndjson` snapshots: they would
 * start from the journal alone, and then delete it. They do read every
 * journal file, and stop at a corrupt entry before changing anything, so this
 * one (seq 0 is never used) keeps them out.
 */
const FORMAT_GUARD = `journal-${pad(0)}.ndjson`;
const FORMAT_GUARD_TEXT =
  "This data was saved by a newer trading server (snapshot format 2).\nUse that version: an older one would lose it. See docs/persistence.md.\n";

const readSnapshot = (path: string): StoredSnapshot => {
  if (path.endsWith(".json")) {
    const { seq, ts, data } = readJsonFile(path) as StoredSnapshot;
    if (typeof seq !== "number" || typeof data !== "object" || data === null)
      throw Error("not a snapshot");
    return { seq, ts, data };
  }
  const builder = new SnapshotBuilder();
  let header: { format: number; seq: number; ts: number } | undefined;
  let records = 0;
  let ended = false;
  for (const { text } of readLines(path)) {
    if (ended) throw Error("data after the end of the snapshot");
    const line = JSON.parse(text);
    if (!header) {
      if (line.format !== 2) throw Error(`unknown format ${line.format}`);
      header = line;
    } else if ("end" in line) {
      if (line.end !== records)
        throw Error(`${records} records, expected ${line.end}`);
      ended = true;
    } else {
      builder.add(line as SnapshotRecord);
      records++;
    }
  }
  if (!header || !ended) throw Error("the snapshot is incomplete");
  return {
    seq: header.seq,
    ts: header.ts,
    data: builder.value as Record<string, unknown>,
  };
};

interface JournalLine {
  seq: number;
  ts: number;
  s: string;
  d: unknown;
}

/**
 * Directory store: `snapshot-<seq>.ndjson` (written a record at a time to a
 * temp file, fsynced and renamed, so a snapshot is either complete or absent)
 * plus append-only `journal-<firstSeq>.ndjson` segments, one JSON entry per
 * line. Each snapshot starts a new segment and deletes the segments and
 * snapshots it supersedes. A snapshot that can't be read fails the load and
 * is never deleted. A `LOCK` file (pid) stops two live processes sharing a
 * dir.
 */
export class FileStore implements PersistenceStore {
  readonly kind = "file" as const;
  readonly dir: string;
  readonly #fsync: boolean;
  #fd: number | undefined;
  #seq = 0;
  #sinceSnapshot = 0;
  #unlock: (() => void) | undefined;

  constructor(dir: string, { fsync = false }: StoreOptions = {}) {
    this.dir = resolve(dir);
    this.#fsync = fsync;
    mkdirSync(this.dir, { recursive: true });
    this.#unlock = acquireLock(join(this.dir, LOCK), `dir ${this.dir}`);
  }

  get location() {
    return this.dir;
  }

  #files(pattern: RegExp) {
    return readdirSync(this.dir)
      .map((name) => {
        const match = pattern.exec(name);
        return match && name !== FORMAT_GUARD
          ? { name, n: Number(match[1]) }
          : undefined;
      })
      .filter((f): f is { name: string; n: number } => f !== undefined)
      .sort((a, b) => a.n - b.n || a.name.length - b.name.length);
  }

  load(): LoadResult {
    const warnings: string[] = [];
    let snapshot: StoredSnapshot | undefined;
    const newest = this.#files(SNAPSHOT).at(-1);
    if (newest) {
      try {
        snapshot = readSnapshot(join(this.dir, newest.name));
      } catch (err) {
        // Starting without it would lose its state: the next snapshot
        // deletes the files it supersedes. So stop, and change nothing.
        throw Error(
          `cannot read snapshot ${join(this.dir, newest.name)}: ${(err as Error).message}. No data was changed (see docs/persistence.md, Unreadable snapshots)`,
        );
      }
    }
    const after = snapshot?.seq ?? 0;
    const entries: StoreEntry[] = [];
    let last = after;
    for (const { name } of this.#files(JOURNAL)) {
      const path = join(this.dir, name);
      let n = 0;
      let bad: { n: number; start: number; length: number } | undefined;
      for (const { text, start } of readLines(path)) {
        n++;
        if (bad) {
          if (text === "") continue;
          throw Error(`${name}:${bad.n}: corrupt journal entry`);
        }
        let line: JournalLine;
        try {
          line = JSON.parse(text);
        } catch {
          bad = { n, start, length: text.length };
          continue;
        }
        if (line.seq <= last) continue;
        last = line.seq;
        entries.push({
          seq: line.seq,
          ts: line.ts,
          stream: line.s,
          data: line.d,
        });
      }
      if (bad) {
        // A write cut short by a crash: drop it so later appends start clean.
        if (bad.length > 0) {
          warnings.push(
            `${name}: dropped torn last line (${bad.length} bytes)`,
          );
        }
        truncateSync(path, bad.start);
      }
    }
    // Left behind by snapshots that failed; the lock means none is running.
    for (const name of readdirSync(this.dir)) {
      if (SNAPSHOT_TMP.test(name))
        rmSync(join(this.dir, name), { force: true });
    }
    this.#seq = last;
    this.#sinceSnapshot = entries.length;
    return { snapshot, entries, warnings };
  }

  append(stream: string, data: unknown, ts: number) {
    const seq = ++this.#seq;
    if (this.#fd === undefined) {
      this.#fd = openSync(join(this.dir, `journal-${pad(seq)}.ndjson`), "a");
    }
    const line: JournalLine = { seq, ts, s: stream, d: data };
    writeAll(this.#fd, Buffer.from(`${JSON.stringify(line)}\n`));
    if (this.#fsync) fsyncSync(this.#fd);
    this.#sinceSnapshot++;
    return seq;
  }

  snapshot(data: Record<string, unknown>, ts: number) {
    const seq = this.#seq;
    const name = `snapshot-${pad(seq)}.ndjson`;
    const tmp = join(this.dir, `${name}.tmp`);
    this.#writeGuard();
    try {
      const fd = openSync(tmp, "w");
      try {
        const writer = new LineWriter(fd);
        writer.write(JSON.stringify({ format: 2, seq, ts }));
        let records = 0;
        for (const record of snapshotRecords(data)) {
          writer.write(JSON.stringify(record));
          records++;
        }
        writer.write(JSON.stringify({ end: records }));
        writer.flush();
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, join(this.dir, name));
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
    syncDir(this.dir);
    this.#closeSegment();
    for (const file of this.#files(JOURNAL)) {
      rmSync(join(this.dir, file.name), { force: true });
    }
    for (const file of this.#files(SNAPSHOT)) {
      if (file.name !== name && file.n <= seq)
        rmSync(join(this.dir, file.name), { force: true });
    }
    this.#sinceSnapshot = 0;
  }

  /** Before the first format 2 snapshot, so there is never one without it. */
  #writeGuard() {
    const path = join(this.dir, FORMAT_GUARD);
    const bytes = Buffer.from(FORMAT_GUARD_TEXT);
    if (existsSync(path) && statSync(path).size === bytes.length) return;
    const fd = openSync(path, "w");
    try {
      writeAll(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    syncDir(this.dir);
  }

  archive(day: string, records: Iterable<unknown>) {
    appendArchive(this.dir, day, records);
  }

  /**
   * Keep the snapshot and journal in `backups/<name>`. Hard links where
   * possible: instant, and they take no space until the originals are
   * deleted (the store never rewrites a file it has linked).
   */
  backup(name: string) {
    const parent = join(this.dir, BACKUP_DIR);
    const target = join(parent, name);
    const tmp = `${target}.tmp`;
    if (existsSync(target)) throw Error(`backup ${target} already exists`);
    rmSync(tmp, { force: true, recursive: true });
    mkdirSync(tmp, { recursive: true });
    for (const file of [...this.#files(SNAPSHOT), ...this.#files(JOURNAL)]) {
      const from = join(this.dir, file.name);
      const to = join(tmp, file.name);
      try {
        linkSync(from, to);
      } catch {
        copyFileSync(from, to, constants.COPYFILE_FICLONE);
        const fd = openSync(to, "r+");
        try {
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
      }
      if (statSync(to).size !== statSync(from).size)
        throw Error(`backup of ${from} is incomplete`);
    }
    syncDir(tmp);
    renameSync(tmp, target);
    syncDir(parent);
    syncDir(this.dir);
    return target;
  }

  #closeSegment() {
    if (this.#fd !== undefined) closeSync(this.#fd);
    this.#fd = undefined;
  }

  get entriesSinceSnapshot() {
    return this.#sinceSnapshot;
  }

  clear() {
    this.#closeSegment();
    if (existsSync(this.dir)) {
      for (const name of readdirSync(this.dir)) {
        if (
          SNAPSHOT.test(name) ||
          JOURNAL.test(name) ||
          SNAPSHOT_TMP.test(name)
        )
          rmSync(join(this.dir, name), { force: true });
      }
    }
    this.#seq = 0;
    this.#sinceSnapshot = 0;
  }

  close() {
    this.#closeSegment();
    this.#unlock?.();
    this.#unlock = undefined;
  }
}
