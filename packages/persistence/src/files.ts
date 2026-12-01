import {
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

const READ_BYTES = 4 * 1024 * 1024;
const WRITE_BYTES = 1024 * 1024;

/** Write every byte: one writeSync may write only part of a buffer. */
export const writeAll = (fd: number, bytes: Uint8Array) => {
  let written = 0;
  while (written < bytes.length) {
    written += writeSync(fd, bytes, written, bytes.length - written);
  }
};

/** Writes lines to `fd` about a megabyte at a time. Call `flush` at the end. */
export class LineWriter {
  readonly #fd: number;
  #lines: string[] = [];
  #length = 0;

  constructor(fd: number) {
    this.#fd = fd;
  }

  write(line: string) {
    this.#lines.push(line, "\n");
    this.#length += line.length + 1;
    if (this.#length >= WRITE_BYTES) this.flush();
  }

  flush() {
    if (this.#lines.length)
      writeAll(this.#fd, Buffer.from(this.#lines.join("")));
    this.#lines = [];
    this.#length = 0;
  }
}

/** The file's lines with their byte offsets, read a few megabytes at a time. */
export function* readLines(
  path: string,
): Generator<{ text: string; start: number }> {
  const fd = openSync(path, "r");
  try {
    const chunk = Buffer.allocUnsafe(READ_BYTES);
    // parts of a line that started in an earlier chunk
    let parts: Buffer[] = [];
    let start = 0;
    let offset = 0;
    for (;;) {
      const n = readSync(fd, chunk, 0, chunk.length, null);
      if (n === 0) break;
      let from = 0;
      for (;;) {
        const to = chunk.subarray(0, n).indexOf(10, from);
        if (to === -1) break;
        const end = chunk.subarray(from, to);
        const text = parts.length
          ? Buffer.concat([...parts, end]).toString("utf8")
          : end.toString("utf8");
        parts = [];
        yield { text, start };
        from = to + 1;
        start = offset + from;
      }
      if (from < n) parts.push(Buffer.from(chunk.subarray(from, n)));
      offset += n;
    }
    if (parts.length) {
      yield { text: Buffer.concat(parts).toString("utf8"), start };
    }
  } finally {
    closeSync(fd);
  }
}

/** fsync a directory, so a rename or new file in it survives a power loss. */
export const syncDir = (dir: string) => {
  try {
    const fd = openSync(dir, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Not supported on every platform; a rename is still atomic.
  }
};

export const ARCHIVE_DIR = "archive";
export const BACKUP_DIR = "backups";

/**
 * Append records to `<dir>/archive/orders-<day>.ndjson` and fsync them. A
 * line cut short by a crash is closed off first, so it can't join a new one.
 */
export const appendArchive = (
  dir: string,
  day: string,
  records: Iterable<unknown>,
) => {
  const archive = join(dir, ARCHIVE_DIR);
  if (!existsSync(archive)) {
    mkdirSync(archive, { recursive: true });
    syncDir(dir);
  }
  const fd = openSync(join(archive, `orders-${day}.ndjson`), "a+");
  try {
    const { size } = fstatSync(fd);
    if (size > 0) {
      const last = Buffer.alloc(1);
      readSync(fd, last, 0, 1, size - 1);
      if (last[0] !== 10) writeAll(fd, Buffer.from("\n"));
    }
    const writer = new LineWriter(fd);
    for (const record of records) writer.write(JSON.stringify(record));
    writer.flush();
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  syncDir(archive);
};
