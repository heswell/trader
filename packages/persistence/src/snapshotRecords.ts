/**
 * A snapshot as a stream of small JSON records, so neither writing nor
 * reading one ever needs the whole snapshot as a single string. Objects near
 * the root are split by key and long arrays by row:
 *
 * - `{p, o: 1}` an object at path `p` (its members follow);
 * - `{p, a: [...]}` the next rows of the array at `p`;
 * - `{p, v}` a whole value.
 */
export type SnapshotRecord =
  | { p: string[]; o: 1 }
  | { p: string[]; a: unknown[] }
  | { p: string[]; v: unknown };

/** Rows of a long array in one record. */
export const ROWS_PER_RECORD = 500;
/** Objects this close to the root are split by key. */
const SPLIT_DEPTH = 3;

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  if (typeof (value as { toJSON?: unknown }).toJSON === "function")
    return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/** The records of `value`, with the same result as a JSON round trip. */
export function* snapshotRecords(
  value: unknown,
  path: string[] = [],
): Generator<SnapshotRecord> {
  if (Array.isArray(value) && value.length > ROWS_PER_RECORD) {
    for (let i = 0; i < value.length; i += ROWS_PER_RECORD) {
      yield { p: path, a: value.slice(i, i + ROWS_PER_RECORD) };
    }
  } else if (path.length < SPLIT_DEPTH && isPlainObject(value)) {
    yield { p: path, o: 1 };
    for (const key of Object.keys(value)) {
      yield* snapshotRecords(value[key], [...path, key]);
    }
  } else if (value !== undefined && typeof value !== "function") {
    yield { p: path, v: value };
  }
}

/** Rebuilds the value from its records, in order. */
export class SnapshotBuilder {
  #root: Record<string, unknown> = {};

  get value() {
    return this.#root.value;
  }

  add(record: SnapshotRecord) {
    const path = ["value", ...record.p];
    const key = path.pop() as string;
    let parent = this.#root;
    for (const step of path) {
      const next = parent[step];
      if (typeof next !== "object" || next === null) {
        throw Error(`record for ${record.p.join(".")} has no parent`);
      }
      parent = next as Record<string, unknown>;
    }
    if ("a" in record) {
      const rows = parent[key];
      if (Array.isArray(rows)) for (const row of record.a) rows.push(row);
      else parent[key] = record.a;
    } else {
      parent[key] = "o" in record ? {} : record.v;
    }
  }
}
