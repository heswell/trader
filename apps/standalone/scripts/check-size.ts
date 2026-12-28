/**
 * Fails when the built JavaScript and CSS, gzipped, pass the limit: the
 * standalone app is a public page's download, and a stray import of a server
 * package or a second copy of vuu-ui shows up here first.
 */
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";

const LIMIT_MB = 2.5;
const dist = resolve(import.meta.dir, "../dist");

let total = 0;
for (const entry of readdirSync(dist, {
  recursive: true,
  withFileTypes: true,
})) {
  if (!entry.isFile() || !/\.(js|css)$/.test(entry.name)) continue;
  total += gzipSync(readFileSync(resolve(entry.parentPath, entry.name))).length;
}
const mb = total / 1e6;
if (mb === 0) throw Error(`nothing built in ${dist}`);
console.log(
  `JavaScript and CSS: ${mb.toFixed(2)} MB gzipped (limit ${LIMIT_MB})`,
);
if (mb > LIMIT_MB) {
  console.error(
    "Over the limit: find what grew, or raise LIMIT_MB on purpose.",
  );
  process.exit(1);
}
