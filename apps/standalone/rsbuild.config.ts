import { resolve } from "node:path";
import { defineConfig } from "@rsbuild/core";
import { pluginReact } from "@rsbuild/plugin-react";

const path = (relative: string) => resolve(import.meta.dirname, relative);

/**
 * One minified build of the portal host, every trading feature and the
 * engines. Features are lazy chunks, not module-federation remotes: the
 * federation runtime that vuu-ui's RemoteModule imports is replaced by
 * src/federationRuntime.ts. `--base /trader/` builds for a sub-path
 * (scripts/pages/build-site.ts).
 */
export default defineConfig({
  plugins: [pluginReact()],
  source: {
    entry: { index: "./src/index.tsx" },
    preEntry: "@vuu-ui/vuu-theme/index.css",
  },
  html: { template: "./public/index.html" },
  output: {
    copy: [
      {
        context: path("../portal-host/public"),
        from: "**/*",
        globOptions: { ignore: ["**/index.html"] },
      },
    ],
  },
  resolve: {
    alias: {
      "@module-federation/enhanced/runtime": path("src/federationRuntime.ts"),
      "react-router-dom$": path("src/router.ts"),
    },
  },
  server: {
    // routes such as /trading/orders are the app's
    historyApiFallback: true,
    port: Number(process.env.TRADER_STANDALONE_PORT ?? 5120),
    strictPort: true,
  },
  tools: {
    rspack: {
      module: {
        rules: [
          {
            // as portal-build's cssInline (scripts/features/sync-build-config.ts)
            test: /\.tsx?$/,
            enforce: "pre",
            include: [
              path("../../packages/trading-ui/src"),
              path("../features/trading/src"),
            ],
            use: [path("../showcase/css-inline-loader.cjs")],
          },
        ],
      },
    },
  },
});
