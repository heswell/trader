/**
 * Stands in for `react-router-dom` (rsbuild.config.ts aliases it), which is
 * itself only these re-exports. vuu-ui's PortalShell makes its router with no
 * `basename`, so the app would only work at `/` (docs/upstream-issues.md 124);
 * here the router gets the path this build is served under.
 */
import { createBrowserRouter as createRouter } from "react-router";
import { BASENAME } from "./basePath";

export * from "react-router";
export { HydratedRouter, RouterProvider } from "react-router/dom";

export const createBrowserRouter: typeof createRouter = (routes, options) =>
  createRouter(routes, { basename: BASENAME, ...options });
