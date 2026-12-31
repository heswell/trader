/**
 * Serves dist/pages (scripts/pages/build-site.ts) as GitHub Pages does: under
 * the base path only, index.html for a directory, a redirect to its trailing
 * slash, and 404.html with status 404 for anything unknown.
 *
 * bun ./scripts/pages/serve-site.ts    http://localhost:5121/trader/
 */
import { existsSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { DEFAULT_BASE, SITE_DIR } from "./build-site";

const kindOf = (path: string) => {
  if (path !== SITE_DIR && !path.startsWith(SITE_DIR + sep)) return undefined;
  if (!existsSync(path)) return undefined;
  return statSync(path).isDirectory() ? "directory" : "file";
};

export const serveSite = (port = 0, base = DEFAULT_BASE) => {
  if (!existsSync(resolve(SITE_DIR, "index.html")))
    throw Error(`${SITE_DIR} not built: bun run build:pages`);
  return Bun.serve({
    hostname: "localhost",
    port,
    fetch(request) {
      const { pathname, search } = new URL(request.url);
      if (`${pathname}/` === base)
        return Response.redirect(`${base}${search}`, 301);
      if (!pathname.startsWith(base))
        return new Response("Not this site", { status: 404 });
      const relative = decodeURIComponent(pathname.slice(base.length));
      const path = resolve(SITE_DIR, relative);
      const kind = kindOf(path);
      if (kind === "file") return new Response(Bun.file(path));
      if (kind === "directory") {
        if (!pathname.endsWith("/"))
          return Response.redirect(`${pathname}/${search}`, 301);
        return new Response(Bun.file(resolve(path, "index.html")));
      }
      return new Response(Bun.file(resolve(SITE_DIR, "404.html")), {
        status: 404,
      });
    },
  });
};

if (import.meta.main) {
  const { port } = serveSite(5121);
  console.log(`http://localhost:${port}${DEFAULT_BASE}`);
}
