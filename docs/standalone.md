# Standalone mode

Try it at **<https://heswell.github.io/trader/>**, or run it yourself.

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
- **Demo**, above Switch user, runs a market scenario or resets the demo. See [The demo market](#the-demo-market).
- **Log out** returns to the sign-in page, with the market still running.
- **`http://localhost:5120/?user=sam`** signs in as Sam. It works on any page's address.
- A reload keeps the user for that tab. A new tab asks again.

Signing in at `/` opens the Trader workspace, or Desk overview for sam and admin. Any other address is kept.

The users are `SEEDED_USERS` (`apps/features/trading/src/seededUsers.ts`), which the Keycloak realm is built from too.

| Command | Does |
| --- | --- |
| `bun run standalone` | Builds `apps/standalone/dist` and serves it |
| `bun run dev:standalone` | Dev server with hot reload, same port |
| `bun run build:standalone` | Builds only, and fails if the JavaScript and CSS pass 2.5 MB gzipped |

`TRADER_STANDALONE_PORT` moves the port. A busy port is reported, not taken over.

## The demo market

`createDemoTradingData` ([`packages/trading-test-data/src/demo.ts`](../packages/trading-test-data/src/demo.ts)) fills the
market before the first page opens:

- Positions with half an hour of P&L, and working, filled, stopped and cancelled orders for each trader.
- Alice's AAPL position is at 91% of its limit, and Bob has asked for a limit increase that Sam can approve.
- Alice and Carol each have a UK 100 draft basket. All its names have live books, as do the options.
- On a first visit each channel holds an instrument: the trader's largest positions, or one per region for supervisors.

**Demo** in the user menu is there for every user:

- Flash crash, News jump, Liquidity crunch and Client liquidation run on the active channel's instrument. Calm market
  runs on them all. Scenarios end by themselves. The Simulator pages (admin) have the full set.
- **Reset the demo…** asks first, then clears every user's saved layouts, watchlists and settings in this browser and
  starts a new market. You stay signed in.

Two settings differ from the trading server's. The background flow trades only for the simulated clients, so users see
no messages for orders they did not place. Algos slice every 15 seconds, not every 250 ms, so a small order does not
fill one share at a time.

### Speed

Measured 2026-12-30 on the built app in a visible window, on a busy laptop: starting the market blocks the page for
about 1 second, after the first page is drawn. With the Trader workspace open, 95% of 20 ms timers ran less than 5 ms
late, 99% less than 55 ms, and the worst 108 ms. The engine therefore runs in the page, not in a worker. The books that
only the UK 100 basket needs trade slowly to keep it that way.

## How it works

`apps/standalone` renders the portal host's own `App` ([portal-integration.md](portal-integration.md)) with every
trading feature, and swaps what is around them:

| Part | Full stack | Standalone |
| --- | --- | --- |
| Login | Keycloak | `AuthenticationProvider mode="local"` with the user chosen on `src/SignIn.tsx` |
| Module list | Portal Vuu server, from `default-modules.yaml` | `tradingRemoteModules()`, from the same `catalog.ts`, filtered by the user's navigation roles |
| Trading data | Trading Vuu server | [`@heswell/trading-test-data`](../packages/trading-test-data/README.md)'s demo data, with both permission modes `strict` |
| Features | One module-federation remote each | Lazy chunks of one build |

`RemoteModule` still loads the features. `rsbuild.config.ts` aliases the federation runtime it imports to
`src/federationRuntime.ts`, which looks a feature up in `src/featureModules.generated.ts`. `bun run features:sync`
generates that file from the catalog, and CI checks it, so a feature added to the catalog needs nothing more here.

## The public demo

CI publishes the site from `main` to GitHub Pages, once every check has passed (`.github/workflows/ci.yml`). It needs
one repository setting: Settings › Pages › Source: **GitHub Actions**.

| Address | Serves |
| --- | --- |
| `/trader/` | Standalone mode |
| `/trader/?user=sam` | The same, signed in as Sam. Add it to any page's address |
| `/trader/showcase/` | The [showcase](../apps/showcase/README.md), on in-browser data |

```sh
bun run build:pages             # both apps, into dist/pages
bun run e2e:standalone          # test that build in Chrome, as CI does
bun ./scripts/pages/serve-site.ts   # look at it: http://localhost:5121/trader/
```

`e2e:standalone` signs in as each user and checks their pages, sends an order as Alice and finds it as Sam, reloads a
deep link and opens the showcase. Any page error or failed request fails it.

- **Sub-path.** `rsbuild build --base /trader/` sets the asset paths, and `src/basePath.ts` reads the same value.
  vuu-ui's `PortalShell` cannot be given a router `basename`, so the build aliases `react-router-dom` to
  `src/router.ts`, which adds it ([upstream issue 124](upstream-issues.md)). For another path, use
  `build:pages --base=/path/`.
- **Deep links.** Pages has no file for `/trader/trading/orders`, so it answers with `404.html`, a copy of the app,
  which then opens that page. The response's status is still 404: search engines will not index those pages.

## Limits

- A reload starts a new market and loses your orders. Layouts and settings are kept, in the browser, until you reset the demo.
- Each tab is its own market. Browsers slow the timers of hidden tabs, and the market with them.
- It does not exercise the WebSocket, token exchange, reconnecting or module federation. Use `start:all` for those.
