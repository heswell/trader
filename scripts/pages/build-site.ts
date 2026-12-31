/**
 * bun run build:pages [--base=/trader/]
 *
 * Builds the public demo site into dist/pages, as GitHub Pages serves it:
 *
 *   <base>            the standalone app (apps/standalone)
 *   <base>showcase/   the component showcase (apps/showcase)
 *   <base>404.html    the app again: Pages answers an unknown path, such as
 *                     /trader/trading/orders, with it, and the app routes it
 *
 * CI builds it, tests it (scripts/e2e/standalone.ts) and publishes it from main.
 */
import { copyFileSync, cpSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");
export const SITE_DIR = resolve(root, "dist/pages");
export const DEFAULT_BASE = "/trader/";

const run = async (cwd: string, ...cmd: string[]) => {
  const child = Bun.spawn(cmd, {
    cwd: resolve(root, cwd),
    stdout: "inherit",
    stderr: "inherit",
  });
  if ((await child.exited) !== 0) throw Error(`${cmd.join(" ")} failed`);
};

export const buildSite = async (base = DEFAULT_BASE) => {
  if (!/^\/([\w.-]+\/)*$/.test(base))
    throw Error(`--base must start and end with "/": ${base}`);
  await run(".", "bun", "run", "features:sync");
  // two apps with nothing in common, so side by side
  await Promise.all([
    run("apps/standalone", "bunx", "rsbuild", "build", "--base", base),
    run(
      "apps/showcase",
      ...["bunx", "rsbuild", "build", "--base", `${base}showcase/`],
    ),
  ]);
  await run("apps/standalone", "bun", "./scripts/check-size.ts");
  rmSync(SITE_DIR, { force: true, recursive: true });
  cpSync(resolve(root, "apps/standalone/dist"), SITE_DIR, { recursive: true });
  cpSync(resolve(root, "apps/showcase/dist"), resolve(SITE_DIR, "showcase"), {
    recursive: true,
  });
  copyFileSync(resolve(SITE_DIR, "index.html"), resolve(SITE_DIR, "404.html"));
  console.log(`built ${SITE_DIR} for ${base}`);
};

if (import.meta.main) {
  const flag = process.argv.find((arg) => arg.startsWith("--base="));
  await buildSite(flag?.slice("--base=".length));
}
