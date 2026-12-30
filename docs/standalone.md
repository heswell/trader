# Standalone mode

The whole portal in one browser tab: the exchange simulator and the OMS run in the page, so there is no Keycloak, no
certificate to accept and no Vuu server.

```sh
bun install
bun run standalone          # build, then serve on http://localhost:5120
```

It opens on a page that asks who you are. There are no passwords: this shows what each role can do, it is not security.

| User | Accounts | Can |
| --- | --- | --- |
| alice, bob, carol, erin | Their own | View and trade |
| dave | `ACC-EU-02` | View only: no price ladder or order ticket, and orders are refused |
| sam | All | View, Desk overview, approve limits, kill switch; not trade |
| admin | All | As sam, plus the Simulator pages and commands |

- **Switch user**, above Log out in the user menu, changes user without a reload. The market and orders carry on; the
  new user has their own layouts, watchlists, last account and colour mode. An order not yet sent is dropped.
- **Log out** returns to the sign-in page, with the market still running.
- **`http://localhost:5120/?user=sam`** signs in as Sam. It works on any page's address.
- A reload keeps the user for that tab. A new tab asks again.

The users are `SEEDED_USERS` (`apps/features/trading/src/seededUsers.ts`), which the Keycloak realm is built from too.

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
| Login | Keycloak | `AuthenticationProvider mode="local"` with the user chosen on `src/SignIn.tsx` |
| Module list | Portal Vuu server, from `default-modules.yaml` | `tradingRemoteModules()`, from the same `catalog.ts`, filtered by the user's navigation roles |
| Trading data | Trading Vuu server | [`@heswell/trading-test-data`](../packages/trading-test-data/README.md), with both permission modes `strict` |
| Features | One module-federation remote each | Lazy chunks of one build |

`RemoteModule` still loads the features. `rsbuild.config.ts` aliases the federation runtime it imports to
`src/federationRuntime.ts`, which looks a feature up in `src/featureModules.generated.ts`. `bun run features:sync`
generates that file from the catalog, and CI checks it, so a feature added to the catalog needs nothing more here.

## Limits

- A reload starts a new market and loses your orders. Layouts and settings are kept, in the browser.
- Each tab is its own market. Browsers slow the timers of hidden tabs, and the market with them.
- Deployment under a sub-path is not supported: assets and routes assume `/`.
- It does not exercise the WebSocket, token exchange, reconnecting or module federation. Use `start:all` for those.
