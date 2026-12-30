# Standalone mode

The whole portal in one browser tab: the exchange simulator and the OMS run in the page, so there is no Keycloak, no
certificate to accept and no Vuu server.

```sh
bun install
bun run standalone          # build, then serve on http://localhost:5120
```

It opens signed in as **alice** (view and trade, account `ACC-US-01`).

| Command | Does |
| --- | --- |
| `bun run standalone` | Builds `apps/standalone/dist` and serves it |
| `bun run dev:standalone` | Dev server with hot reload, same port |
| `bun run build:standalone` | Builds only, and fails if the JavaScript and CSS pass 2.5 MB gzipped |

`TRADER_STANDALONE_PORT` moves the port. A busy port is reported, not taken over.

## How it works

`apps/standalone` renders the portal host's own `App` ([portal-integration.md](portal-integration.md)) with every
trading feature, and swaps what is around them:

| Part | Full stack | Standalone |
| --- | --- | --- |
| Login | Keycloak | `AuthenticationProvider mode="local"` with a fixed user (`src/user.ts`) |
| Module list | Portal Vuu server, from `default-modules.yaml` | `tradingRemoteModules()`, from the same `catalog.ts`, filtered by the user's navigation roles |
| Trading data | Trading Vuu server | [`@heswell/trading-test-data`](../packages/trading-test-data/README.md), with both permission modes `strict` |
| Features | One module-federation remote each | Lazy chunks of one build |

`RemoteModule` still loads the features. `rsbuild.config.ts` aliases the federation runtime it imports to
`src/federationRuntime.ts`, which looks a feature up in `src/featureModules.generated.ts`. `bun run features:sync`
generates that file from the catalog, and CI checks it, so a feature added to the catalog needs nothing more here.

## Limits

- One user: signing in as others and logging out are not built yet.
- A reload starts a new market and loses your orders. Layouts and settings are kept, in the browser.
- Each tab is its own market. Browsers slow the timers of hidden tabs, and the market with them.
- The simulator's admin commands and tables do not check the `sim-admin` role, as they do on the server. No screen
  offers them to alice.
- The notification bell stays empty: the in-browser server has no `NOTIFICATIONS` table.
- Deployment under a sub-path is not supported: assets and routes assume `/`.
- It does not exercise the WebSocket, token exchange, reconnecting or module federation. Use `start:all` for those.
