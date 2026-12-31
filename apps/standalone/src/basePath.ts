/**
 * The path the app is served under: `/`, or `/trader` on GitHub Pages
 * (`rsbuild build --base /trader/`). Tests run without a build, at `/`.
 */
const BASE = (import.meta.env.BASE_URL ?? "/").replace(/\/+$/, "");

/** The router's `basename`. */
export const BASENAME = BASE || "/";

/** The browser path of one of the app's own, e.g. `/trading/orders`. */
export const toBrowserPath = (appPath: string) => `${BASE}${appPath}`;

/** The app's path in a browser path; `/` for the base itself. */
export const toAppPath = (browserPath: string) =>
  BASE && (browserPath === BASE || browserPath.startsWith(`${BASE}/`))
    ? browserPath.slice(BASE.length) || "/"
    : browserPath;
