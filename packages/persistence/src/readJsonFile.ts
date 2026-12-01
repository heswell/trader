import { closeSync, openSync, readSync } from "node:fs";

const READ_BYTES = 4 * 1024 * 1024;
/** Objects this close to the root are read member by member. */
const SPLIT_DEPTH = 4;

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const COMMA = 0x2c;
const COLON = 0x3a;
const OPEN_ARRAY = 0x5b;
const CLOSE_ARRAY = 0x5d;
const OPEN_OBJECT = 0x7b;
const CLOSE_OBJECT = 0x7d;

const isSpace = (byte: number) =>
  byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09;

/**
 * Parse a JSON file without ever holding its text: the outer objects are
 * read member by member, arrays in them row by row, and each piece goes
 * through JSON.parse. For format 1 snapshots, which are one JSON value.
 */
class JsonFileReader {
  readonly #fd: number;
  #buffer = Buffer.allocUnsafe(READ_BYTES);
  #pos = 0;
  #end = 0;
  /** Start of the piece being scanned (-1 = none): kept when reading on. */
  #mark = -1;

  constructor(fd: number) {
    this.#fd = fd;
  }

  read(): unknown {
    const value = this.#value(0);
    if (this.#next() !== -1) throw Error("unexpected data after the JSON");
    return value;
  }

  /** Read more bytes; false at the end of the file. */
  #fill() {
    const keep = this.#mark === -1 ? this.#pos : this.#mark;
    if (keep > 0) {
      this.#buffer.copyWithin(0, keep, this.#end);
      this.#pos -= keep;
      this.#end -= keep;
      if (this.#mark !== -1) this.#mark = 0;
    }
    if (this.#end === this.#buffer.length) {
      const larger = Buffer.allocUnsafe(this.#buffer.length * 2);
      this.#buffer.copy(larger, 0, 0, this.#end);
      this.#buffer = larger;
    }
    const n = readSync(
      this.#fd,
      this.#buffer,
      this.#end,
      this.#buffer.length - this.#end,
      null,
    );
    this.#end += n;
    return n > 0;
  }

  /** The byte at the current position, or -1 at the end of the file. */
  #peek() {
    if (this.#pos >= this.#end && !this.#fill()) return -1;
    return this.#buffer[this.#pos];
  }

  /** The next byte that isn't white space, or -1 at the end of the file. */
  #next() {
    for (;;) {
      const byte = this.#peek();
      if (byte === -1 || !isSpace(byte)) return byte;
      this.#pos++;
    }
  }

  #expect(byte: number) {
    const found = this.#next();
    if (found !== byte) {
      throw Error(
        found === -1
          ? "unexpected end of file"
          : `expected ${String.fromCharCode(byte)}, found ${String.fromCharCode(found)}`,
      );
    }
    this.#pos++;
  }

  #value(depth: number): unknown {
    const byte = this.#next();
    if (byte === OPEN_OBJECT && depth < SPLIT_DEPTH) return this.#object(depth);
    if (byte === OPEN_ARRAY) return this.#array();
    return this.#piece();
  }

  #object(depth: number) {
    const result: Record<string, unknown> = {};
    this.#expect(OPEN_OBJECT);
    if (this.#next() === CLOSE_OBJECT) {
      this.#pos++;
      return result;
    }
    for (;;) {
      if (this.#next() !== QUOTE) throw Error("expected a member name");
      const key = this.#piece() as string;
      this.#expect(COLON);
      result[key] = this.#value(depth + 1);
      if (this.#next() !== COMMA) break;
      this.#pos++;
    }
    this.#expect(CLOSE_OBJECT);
    return result;
  }

  #array() {
    const result: unknown[] = [];
    this.#expect(OPEN_ARRAY);
    if (this.#next() === CLOSE_ARRAY) {
      this.#pos++;
      return result;
    }
    for (;;) {
      this.#next();
      result.push(this.#piece());
      if (this.#next() !== COMMA) break;
      this.#pos++;
    }
    this.#expect(CLOSE_ARRAY);
    return result;
  }

  /** Scan one whole value and JSON.parse it. */
  #piece(): unknown {
    this.#mark = this.#pos;
    let depth = 0;
    let inString = false;
    for (;;) {
      const byte = this.#peek();
      if (byte === -1) {
        if (depth > 0 || inString) throw Error("unexpected end of file");
        break;
      }
      if (inString) {
        this.#pos++;
        if (byte === BACKSLASH) {
          if (this.#peek() === -1) throw Error("unexpected end of file");
          this.#pos++;
        } else if (byte === QUOTE) {
          inString = false;
          if (depth === 0) break;
        }
      } else if (byte === QUOTE) {
        inString = true;
        this.#pos++;
      } else if (byte === OPEN_OBJECT || byte === OPEN_ARRAY) {
        depth++;
        this.#pos++;
      } else if (byte === CLOSE_OBJECT || byte === CLOSE_ARRAY) {
        if (depth === 0) break;
        this.#pos++;
        if (--depth === 0) break;
      } else if (depth === 0 && (byte === COMMA || isSpace(byte))) {
        break;
      } else {
        this.#pos++;
      }
    }
    const text = this.#buffer.toString("utf8", this.#mark, this.#pos);
    this.#mark = -1;
    return JSON.parse(text);
  }
}

export const readJsonFile = (path: string): unknown => {
  const fd = openSync(path, "r");
  try {
    return new JsonFileReader(fd).read();
  } finally {
    closeSync(fd);
  }
};
