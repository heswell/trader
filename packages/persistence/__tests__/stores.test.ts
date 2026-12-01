import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createStore,
  FileStore,
  MemoryStore,
  type PersistenceStore,
  SqliteStore,
} from "../src/server";
import { readLines } from "../src/files";
import { readJsonFile } from "../src/readJsonFile";
import { ROWS_PER_RECORD } from "../src/snapshotRecords";

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "trader-persistence-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

interface Kind {
  name: string;
  /** Open a store on the same backing location each call. */
  factory: () => () => PersistenceStore;
}

const kinds: Kind[] = [
  {
    name: "memory",
    factory: () => {
      const store = new MemoryStore();
      return () => store;
    },
  },
  {
    name: "file",
    factory: () => {
      const dir = tempDir();
      return () => new FileStore(dir);
    },
  },
  {
    name: "sqlite",
    factory: () => {
      const file = join(tempDir(), "t.sqlite");
      return () => new SqliteStore(file);
    },
  },
];

describe.each(kinds)("$name store", ({ factory }) => {
  test("empty load", () => {
    const store = factory()();
    expect(store.load()).toEqual({
      snapshot: undefined,
      entries: [],
      warnings: [],
    });
    store.close();
  });

  test("journal survives reopen, in order, with increasing seq", () => {
    const open = factory();
    const a = open();
    a.load();
    expect(a.append("exchange", { k: "x", n: 1 }, 10)).toBe(1);
    expect(a.append("oms", { k: "y" }, 11)).toBe(2);
    expect(a.entriesSinceSnapshot).toBe(2);
    a.close();
    const b = open();
    const loaded = b.load();
    expect(loaded.snapshot).toBeUndefined();
    expect(loaded.entries).toEqual([
      { seq: 1, ts: 10, stream: "exchange", data: { k: "x", n: 1 } },
      { seq: 2, ts: 11, stream: "oms", data: { k: "y" } },
    ]);
    expect(b.append("oms", { k: "z" }, 12)).toBe(3);
    b.close();
  });

  test("snapshot compacts the journal and later entries follow it", () => {
    const open = factory();
    const a = open();
    a.load();
    a.append("oms", 1, 1);
    a.append("oms", 2, 2);
    a.snapshot({ oms: { n: 2 }, exchange: { t: 0 } }, 3);
    expect(a.entriesSinceSnapshot).toBe(0);
    a.append("oms", 3, 4);
    a.close();
    const b = open();
    const loaded = b.load();
    expect(loaded.snapshot).toEqual({
      seq: 2,
      ts: 3,
      data: { oms: { n: 2 }, exchange: { t: 0 } },
    });
    expect(loaded.entries).toEqual([{ seq: 3, ts: 4, stream: "oms", data: 3 }]);
    expect(b.entriesSinceSnapshot).toBe(1);
    b.snapshot({ oms: { n: 3 } }, 5);
    b.close();
    const c = open();
    expect(c.load()).toEqual({
      snapshot: { seq: 3, ts: 5, data: { oms: { n: 3 } } },
      entries: [],
      warnings: [],
    });
    expect(c.append("oms", 4, 6)).toBe(4);
    c.close();
  });

  test("a snapshot longer than one record comes back the same", () => {
    const open = factory();
    const a = open();
    a.load();
    const rows = Array.from({ length: ROWS_PER_RECORD * 2 + 1 }, (_, i) => ({
      id: `O-${i}`,
      text: 'é \n "quoted" 😀',
      skipped: undefined,
    }));
    const data = {
      meta: { version: 1, none: null, empty: {} },
      oms: { parents: rows, children: [], ext: { a: { b: { c: rows } } } },
      reports: rows,
      skipped: undefined,
    };
    a.snapshot(data, 1);
    a.snapshot(data, 2);
    a.close();
    const b = open();
    expect(b.load().snapshot?.data).toEqual(JSON.parse(JSON.stringify(data)));
    b.close();
  });

  test("a snapshot that fails keeps the last one and the journal", () => {
    const open = factory();
    const a = open();
    a.load();
    a.snapshot({ oms: { n: 1 } }, 1);
    a.append("oms", 2, 2);
    const broken = { oms: { n: 2 }, bad: { n: 1n } };
    expect(() => a.snapshot(broken, 3)).toThrow();
    expect(a.entriesSinceSnapshot).toBe(1);
    expect(a.append("oms", 3, 4)).toBe(2);
    a.close();
    const b = open();
    const loaded = b.load();
    expect(loaded.snapshot?.data).toEqual({ oms: { n: 1 } });
    expect(loaded.entries.map((e) => e.data)).toEqual([2, 3]);
    b.close();
  });

  test("stored data is a copy", () => {
    const store = factory()();
    store.load();
    const data = { n: 1 };
    store.append("oms", data, 1);
    data.n = 2;
    expect(store.load().entries[0].data).toEqual({ n: 1 });
    store.close();
  });

  test("clear removes everything", () => {
    const open = factory();
    const a = open();
    a.load();
    a.append("oms", 1, 1);
    a.snapshot({ oms: 1 }, 2);
    a.append("oms", 2, 3);
    a.clear();
    a.close();
    const b = open();
    expect(b.load()).toEqual({
      snapshot: undefined,
      entries: [],
      warnings: [],
    });
    b.close();
  });
});

describe("file store", () => {
  test("drops a torn last line with a warning and keeps appending", () => {
    const dir = tempDir();
    const a = new FileStore(dir);
    a.load();
    a.append("oms", { n: 1 }, 1);
    a.append("oms", { n: 2 }, 2);
    a.close();
    const [segment] = readdirSync(dir).filter((f) => f.startsWith("journal-"));
    appendFileSync(join(dir, segment), '{"seq":3,"ts":3,"s":"oms","d":{"n"');
    const b = new FileStore(dir);
    const loaded = b.load();
    expect(loaded.entries.map((e) => e.data)).toEqual([{ n: 1 }, { n: 2 }]);
    expect(loaded.warnings[0]).toContain("torn last line");
    expect(b.append("oms", { n: 3 }, 3)).toBe(3);
    b.close();
    const c = new FileStore(dir);
    expect(c.load().entries.map((e) => e.data)).toEqual([
      { n: 1 },
      { n: 2 },
      { n: 3 },
    ]);
    c.close();
  });

  test("a corrupt line before the end fails the load", () => {
    const dir = tempDir();
    const a = new FileStore(dir);
    a.load();
    a.append("oms", 1, 1);
    a.close();
    const [segment] = readdirSync(dir).filter((f) => f.startsWith("journal-"));
    appendFileSync(
      join(dir, segment),
      'garbage\n{"seq":3,"ts":3,"s":"oms","d":3}\n',
    );
    expect(() => new FileStore(dir).load()).toThrow("corrupt journal entry");
  });

  test("removes unfinished snapshot temp files, and only those", () => {
    const dir = tempDir();
    const a = new FileStore(dir);
    a.load();
    a.append("oms", 1, 1);
    a.snapshot({ oms: 1 }, 2);
    a.close();
    appendFileSync(join(dir, "snapshot-000000000009.json.tmp"), "{");
    appendFileSync(join(dir, "snapshot-000000000010.ndjson.tmp"), "{");
    appendFileSync(join(dir, "mine.tmp"), "{");
    const b = new FileStore(dir);
    expect(b.load().snapshot?.data).toEqual({ oms: 1 });
    expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([
      "mine.tmp",
    ]);
    b.close();
  });

  const format1 = (dir: string, seq: number, data: unknown) =>
    writeFileSync(
      join(dir, `snapshot-${String(seq).padStart(12, "0")}.json`),
      JSON.stringify({ format: 1, seq, ts: 7, data }),
    );

  test("loads a format 1 snapshot and its journal, then replaces it", () => {
    const dir = tempDir();
    const data = { oms: { parents: [{ id: "é" }, { id: "b" }] }, reports: [] };
    format1(dir, 2, data);
    writeFileSync(
      join(dir, "journal-000000000003.ndjson"),
      '{"seq":3,"ts":8,"s":"oms","d":3}\n',
    );
    const a = new FileStore(dir);
    const loaded = a.load();
    expect(loaded.snapshot).toEqual({ seq: 2, ts: 7, data });
    expect(loaded.entries.map((e) => e.data)).toEqual([3]);
    a.snapshot({ oms: 3 }, 9);
    expect(readdirSync(dir).filter((f) => f.startsWith("snapshot-"))).toEqual([
      "snapshot-000000000003.ndjson",
    ]);
    a.close();
  });

  test("a format 1 snapshot is replaced even with nothing new to save", () => {
    const dir = tempDir();
    format1(dir, 2, { oms: 1 });
    const a = new FileStore(dir);
    a.load();
    a.snapshot({ oms: 2 }, 9);
    a.close();
    expect(readdirSync(dir).filter((f) => f.startsWith("snapshot-"))).toEqual([
      "snapshot-000000000002.ndjson",
    ]);
    // a crash before the old one is deleted: the new one wins
    format1(dir, 2, { oms: 1 });
    const b = new FileStore(dir);
    expect(b.load().snapshot?.data).toEqual({ oms: 2 });
    b.close();
  });

  const contents = (dir: string) =>
    Object.fromEntries(
      readdirSync(dir)
        .filter((f) => f !== "LOCK")
        .map((f) => [f, readFileSync(join(dir, f), "utf8")]),
    );

  test.each([
    ["cut short", (path: string, size: number) => truncateSync(path, size - 9)],
    [
      "cut at a line",
      (path: string) => {
        const lines = readFileSync(path, "utf8").trimEnd().split("\n");
        writeFileSync(path, `${lines.slice(0, -1).join("\n")}\n`);
      },
    ],
    [
      "missing a record",
      (path: string) => {
        const lines = readFileSync(path, "utf8").split("\n");
        lines.splice(2, 1);
        writeFileSync(path, lines.join("\n"));
      },
    ],
    ["empty", (path: string) => truncateSync(path, 0)],
  ] as const)(
    "refuses a snapshot that is %s, and changes nothing",
    (_, damage) => {
      const dir = tempDir();
      const a = new FileStore(dir);
      a.load();
      a.append("oms", 1, 1);
      a.snapshot({ meta: 1, oms: { n: 1 }, reports: [] }, 2);
      a.append("oms", 2, 3);
      a.close();
      const name = readdirSync(dir).find((f) => f.startsWith("snapshot-"));
      const path = join(dir, name as string);
      damage(path, readFileSync(path).length);
      const before = contents(dir);
      const b = new FileStore(dir);
      expect(() => b.load()).toThrow("No data was changed");
      b.close();
      expect(contents(dir)).toEqual(before);
    },
  );

  test("refuses a damaged format 1 snapshot, even with an older good one", () => {
    const dir = tempDir();
    format1(dir, 1, { oms: 1 });
    format1(dir, 2, { oms: 2 });
    const path = join(dir, "snapshot-000000000002.json");
    truncateSync(path, readFileSync(path).length - 1);
    const before = contents(dir);
    const store = new FileStore(dir);
    expect(() => store.load()).toThrow("cannot read snapshot");
    store.close();
    expect(contents(dir)).toEqual(before);
  });

  test("leaves a file that stops versions from before format 2", () => {
    const dir = tempDir();
    const a = new FileStore(dir);
    a.load();
    a.snapshot({ oms: 1 }, 1);
    a.append("oms", 2, 2);
    a.snapshot({ oms: 2 }, 3);
    a.close();
    // how those versions read every journal file
    const guard = readFileSync(
      join(dir, "journal-000000000000.ndjson"),
      "utf8",
    );
    const lines = guard.trimEnd().split("\n");
    expect(lines.length).toBeGreaterThan(1);
    expect(() => JSON.parse(lines[0])).toThrow();
    const b = new FileStore(dir);
    expect(b.load()).toMatchObject({ entries: [], warnings: [] });
    b.clear();
    b.close();
    expect(existsSync(join(dir, "journal-000000000000.ndjson"))).toBe(false);
  });

  test("a live process holding the dir blocks a second store", () => {
    const dir = tempDir();
    appendFileSync(join(dir, "LOCK"), String(process.ppid));
    expect(() => new FileStore(dir)).toThrow("is in use by process");
  });

  test("a stale lock (dead pid) is taken over", () => {
    const dir = tempDir();
    appendFileSync(join(dir, "LOCK"), "999999999");
    const store = new FileStore(dir);
    store.close();
  });
});

describe.each([
  ["file", (dir: string) => new FileStore(dir)],
  ["sqlite", (dir: string) => new SqliteStore(join(dir, "t.sqlite"))],
] as const)("%s store archive and backup", (_, open) => {
  test("archives by day, and closes off a torn line", () => {
    const dir = tempDir();
    const store = open(dir);
    store.archive("2026-12-01", [{ n: 1 }, { n: 2 }]);
    const path = join(dir, "archive", "orders-2026-12-01.ndjson");
    appendFileSync(path, '{"n":');
    store.archive("2026-12-01", [{ n: 3 }]);
    expect(readFileSync(path, "utf8")).toBe(
      '{"n":1}\n{"n":2}\n{"n":\n{"n":3}\n',
    );
    store.load();
    store.clear();
    store.close();
    expect(existsSync(path)).toBe(true);
  });

  test("a backup keeps the state from before later snapshots", () => {
    const dir = tempDir();
    const a = open(dir);
    a.load();
    a.snapshot({ oms: { n: 1 } }, 1);
    a.append("oms", 2, 2);
    a.close();
    const b = open(dir);
    b.load();
    const backup = b.backup("before");
    expect(() => b.backup("before")).toThrow("already exists");
    b.append("oms", 3, 3);
    b.snapshot({ oms: { n: 3 } }, 4);
    b.clear();
    b.close();
    const c = open(backup);
    const loaded = c.load();
    expect(loaded.snapshot?.data).toEqual({ oms: { n: 1 } });
    expect(loaded.entries.map((e) => e.data)).toEqual([2]);
    c.close();
  });
});

test("sqlite: loads a snapshot saved as one value", () => {
  const file = join(tempDir(), "t.sqlite");
  new SqliteStore(file).close();
  const db = new Database(file);
  db.exec(
    `INSERT INTO snapshot (id, seq, ts, data) VALUES (1, 4, 5, '{"oms":1}')`,
  );
  db.close();
  const store = new SqliteStore(file);
  expect(store.load().snapshot).toEqual({ seq: 4, ts: 5, data: { oms: 1 } });
  store.close();
});

describe("reading large files in pieces", () => {
  const file = (text: string) => {
    const path = join(tempDir(), "f");
    writeFileSync(path, text);
    return path;
  };

  test("JSON split anywhere, with multi-byte text and escapes", () => {
    // rows across several 4 MB reads, with one row larger than a read
    const row = (i: number) => ({
      i,
      s: `é😀\\" ]},{[ ${"x".repeat(i % 97)}`,
      n: [1, -2.5e3, null, true, { a: [] }],
    });
    const value = {
      format: 1,
      data: {
        oms: {
          rows: Array.from({ length: 60_000 }, (_, i) => row(i)),
          big: ["y".repeat(9_000_000)],
        },
        deep: { a: { b: { c: { d: [{}] } } } },
        scalars: [0, "", false],
        empty: {},
        none: [],
        last: 12.5,
      },
    };
    expect(readJsonFile(file(JSON.stringify(value)))).toEqual(value);
    const small = { ...value, data: { ...value.data, oms: 1 } };
    expect(readJsonFile(file(JSON.stringify(small, null, 2)))).toEqual(small);
  });

  test.each([
    "",
    "{",
    '{"a":1',
    '{"a":[1,2}',
    '{"a":"x',
    '{"a":1}}',
    '{"a":1} 2',
    '{"a":[1,]}',
    '{"a" 1}',
    '{"a":{"b":tru}}',
  ])("rejects %p", (text) => {
    expect(() => readJsonFile(file(text))).toThrow();
  });

  test("lines across reads, with offsets and no final newline", () => {
    const long = "é".repeat(3_000_000);
    const lines = [...readLines(file(`a\n${long}\n\nend`))];
    expect(lines.map((l) => l.text.length)).toEqual([1, 3_000_000, 0, 3]);
    expect(lines.map((l) => l.start)).toEqual([0, 2, 6_000_003, 6_000_004]);
    expect(lines[1].text === long).toBe(true);
  });
});

describe("createStore", () => {
  test("creates each kind", () => {
    const dir = tempDir();
    for (const store of ["memory", "file", "sqlite"] as const) {
      const s = createStore({ store, dir });
      expect(s.kind).toBe(store);
      s.close();
    }
    expect(() => createStore({ store: "duckdb" as never, dir })).toThrow(
      "unknown persistence store",
    );
  });
});
