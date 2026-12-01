# Persistence: order state survives a trading-server restart

The trading Vuu server (EXCHANGE + OMS) can keep its order state in a durable store and rebuild it at startup.
This covers the exchange books (customer orders), trade ids, the trading-session phase, OMS parent / child orders,
fills, positions and order ids. A restart can be graceful (SIGTERM, Ctrl-C) or a crash (`kill -9`).

- Packages:
  - `@heswell/trading-persistence` ([packages/persistence](../packages/persistence)) holds the stores.
  - `TradingPersistence` ([packages/oms/src/persistence](../packages/oms/src/persistence)) is the coordinator.
  - The export / restore / journal hooks live in `ExchangeSimulator` and `OmsEngine`.
- Default: **memory** (nothing survives the process), so tests and the stand-alone servers are unchanged.
- `bun run start:all` persists to a **file** store in `.data/trading` under the repo root, which is gitignored.

## Design

```mermaid
flowchart LR
  subgraph trading server
    SIM[ExchangeSimulator] -- "report / tradeSeq / book / session" --> TP[TradingPersistence]
    OMS[OmsEngine] -- "row batches (orders, fills, positions, orderSeq)" --> TP
  end
  TP -- "append (WAL)" --> J[(journal)]
  TP -- "periodic / shutdown" --> S[(snapshot)]
  S -. "compacts" .-> J
```

- **One store, one journal, two streams.**
  - `exchange` entries:
    - every gateway execution report (`report`, written *before* the OMS sees it);
    - trade-id block reservations (`tradeSeq`);
    - admin book changes (`book`: halt / resume / volatility / bot rates);
    - market-phase changes (`session`).
  - `oms` entries are batches of the latest version of every changed row (parents, children, fills keyed by
    `execId`, positions) plus the order-id counter.
  - The OMS hands batches over at the end of the current tick. The coordinator also flushes them before every
    exchange entry, so the journal is in causal order.
- **Write-ahead.** Appends are synchronous. An entry reaches the OS before the change it records is visible to
  any client, so a process crash loses at most work that was never acknowledged.
- **Snapshots.** A snapshot holds:
  - `exchange`: books, trade seq, phase, gateway state;
  - `oms`: all rows and the order seq, plus registered state (`OmsEngine.registerState`): limit change sets and,
    once one has been approved, every limit (see the oms README, Limits). A journal batch carries the whole of
    each registered state that changed; the latest wins on recovery;
  - the last 2000 gateway `reports`.

  Both sides are snapshotted synchronously in one go, so they are mutually consistent. A snapshot covers every
  entry so far and compacts the journal. It is written and read a piece at a time, never as one string. A periodic
  snapshot that fails is logged and tried again later (by entry count, after at least a minute); the last snapshot
  and the journal stay as they were. Snapshots are written:
  - every `snapshotIntervalMs` (60 s);
  - after `snapshotEveryEntries` (50 000) journal entries;
  - right after a recovery;
  - on graceful shutdown (SIGINT / SIGTERM / `beforeExit`, once).
- **Exchange books.**
  - hft-limit-order-book's `snapshot()` exports each book. Only **customer (gateway) orders** are kept, in time
    priority per level.
  - On restore each book is rebuilt through the `OrderBook({ snapshot })` constructor, so queue priority and book
    seq are preserved.
  - Bot liquidity (market makers, takers) is ephemeral. It re-quotes around the restored fair value; restored
    customer orders keep priority ahead of it.
  - A journal replay of the book would also replay bot orders that no longer exist, so the snapshot is used
    instead.
- **Ids.**
  - Trade ids (`TR<n>`) are reserved in blocks of 1000: a `tradeSeq` entry is journaled before a block is used.
    After a crash the counter resumes at the end of the last reserved block, so trade ids may jump but are
    never reused. After a graceful shutdown they continue exactly.
  - Exchange order ids and OMS order / child / exec ids are restored from their counters.

### Retention

A retention policy stops the saved state growing with every order. It is off by default (everything is kept) and on
in `start:all`:

| what | kept for |
| --- | --- |
| Working orders and positions | Always. Positions are saved as they are, not rebuilt from fills, so they and their P&L don't change. |
| Users' finished orders | `keepUserOrdersDays` (30) after their last update, then archived and removed. |
| Simulated clients' finished orders | `keepSimOrdersMinutes` (60) after their last update, then deleted for good. |
| All finished orders | At most `keepFinishedOrders` (50,000). Simulated ones go first, then users' (archived), oldest first. |

- **When:** just before each snapshot, and while recovering. An order goes as a whole, with its child orders and
  fills, once it and all its children are finished. A settlement fill has no order, so it goes by its own age.
- **What else goes:** the rows in the `parentOrders`, `childOrders` and `fills` tables, so also in the blotters and
  the charts built on them, and the exchange's record of those orders. The order's `clOrdId` can then be used again.
- **Which orders are simulated:** only those whose trader is `simclient`. Every other order counts as a user's,
  including those of a client bot that trades a user's account, and flow from before the client bots (2026-11-07),
  which was entered under the account owners' names.
- **Archive:** `<dir>/archive/orders-<day>.ndjson`, by the UTC day the order finished. Each line is
  `{"type": "parentOrder" | "childOrder" | "fill", "row": …}`. Records are synced to disk before anything is
  removed; if that fails, everything stays. After a crash, a record can be there twice, and a line can be cut
  short: skip lines that don't parse, and drop repeats by `type` and id (`orderId`, or `execId` for fills). The
  server never reads or deletes archives. The memory store has none, so there users' orders are just removed.
- **Existing data:** the first start with a policy keeps a copy of the snapshot and journal in
  `<dir>/backups/before-retention-<seq>-<time>`, then trims. If the copy fails, the server doesn't start and
  nothing is trimmed. The file store uses hard links where it can, so the copy is instant, and takes up space only
  once the originals are replaced. Nothing deletes a backup automatically: delete it when you no longer need it.
- **Going back:** stop the server and point `TRADER_DATA_DIR` at a copy of the backup (the server would change the
  backup itself), with the three `keep…` settings at 0 to keep everything.

Measured on generated data in a 1.45 GB format 1 snapshot (884,613 parent orders, 1.1 million child orders and
1.35 million fills; 5% of orders users'), from starting the process to a second snapshot. These runs had no server
or Vuu tables, which also use memory for each order. Memory is macOS's peak footprint:

| | peak memory | recover | next snapshot | snapshot size |
| --- | --- | --- | --- | --- |
| before | 7.9 GB | 12.5 s | 4.9 s | 1,451 MB |
| in pieces, no retention | 7.3 GB | 13.4 s | 2.2 s | 1,451 MB |
| first start with the `start:all` policy | 3.6 GB | 11.2 s | 0.13 s | 44 MB |
| the start after that | 0.4 GB | 0.25 s | 0.07 s | 44 MB |

### Unreadable snapshots

If the latest snapshot can't be read (damaged, or not enough memory), the server stops with
`cannot read snapshot …` and leaves every snapshot and journal file as it was. Versions before 2026-12-01 carried on
with the journal alone, and their next snapshot then deleted the one they couldn't read. To recover:

1. Copy the data directory somewhere safe.
2. If it was a lack of memory, free some and start again.
3. If the file is damaged, restore it from a copy or a backup.
4. If there is no good copy, start with an empty `TRADER_DATA_DIR`, which leaves this data alone.

Versions before format 2 can't read data saved by this one, and stop before changing it. With the file store they
report `journal-000000000000.ndjson:1: corrupt journal entry`. That file is there to stop them: open it for the
reason, and don't delete it. Use this version or later, or a different `TRADER_DATA_DIR`.

### Recovery (`TradingPersistence.recover`, at startup before tables attach)

1. Load the latest snapshot and the journal after it. A torn last journal line (crash mid-write) is dropped with
   a warning. If the snapshot can't be read, the server doesn't start (see
   [Unreadable snapshots](#unreadable-snapshots)).
2. Rebuild the exchange. Restore the snapshot state, then apply the journaled `tradeSeq` / `book` / `session`
   entries and the `report` entries:
   - a fill reduces or removes the resting order;
   - a cancel / expire removes it;
   - an ack of a new order or replace adds or moves it.
3. Rebuild the OMS: snapshot rows plus the journaled row batches, last write wins. With a
   [retention](#retention) policy, the orders it no longer keeps are removed first, except those that reports
   about to be replayed refer to. The first time, the data is backed up before anything is removed.
4. **Replay gateway reports into the OMS.** `OmsEngine.applyExecutionReport` uses the snapshot's recent reports
   plus the journaled ones. Each child skips reports it has already applied (`exec seq <= lastExecSeq`). This
   repairs a crash *between the exchange fill and the OMS update*: the report is in the journal, the OMS change
   is not, so the fill, order status and position are applied now, exactly once.
5. **Reconcile** (`OmsEngine.reconcile`) the OMS against the exchange. Every problem is logged with a
   `[trader.persistence]` / `[oms]` prefix and counted in the recovery report:
   - a child still waiting on a request whose report was lost (`PENDING_NEW` → `REJECTED`, `PENDING_REPLACE` /
     `PENDING_CANCEL` → request rejected, order stays working);
   - a working child that the exchange no longer has → `EXPIRED`;
   - quantity / status differences → logged as discrepancies;
   - live exchange orders that no OMS child owns (orphans) → expired at the exchange (`cancelOrphans`, default
     on).
6. Expire live exchange orders on instruments that are no longer simulated (e.g. a smaller `activeInstruments`).
7. **Catch up the trading session.** If a configured session close passed while the server was down, the
   exchange expires the working DAY orders (the OMS records `EXPIRED`) and starts in the current phase. With no
   session configured (the default) the market is always open and nothing expires.
8. Snapshot. Then the Vuu tables (`orders`, `parentOrders`, `childOrders`, `fills`, `positions`, the exchange
   tables) are built from the restored engines as usual.

The server logs one line, e.g.:

```
[trader.persistence] restored from file:/…/.data/trading: snapshot seq 351, 5 journal entries, 1 working orders,
1 resting at the exchange, 1 fills, 1 positions, last trade id 348000, 0 discrepancies, 0 exchange orders expired
```

## Configuration

Set `persistence.<key>` in the server's `application.conf`, or use the env var `PERSISTENCE_<UPPER_SNAKE>` /
`TRADER_PERSISTENCE_<UPPER_SNAKE>` (env wins). `TRADER_DATA_DIR` is an alias for `PERSISTENCE_DIR`.

| key | default | |
| --- | --- | --- |
| `store` | `memory` | `memory`, `file` or `sqlite`. |
| `dir` | `.data/trading` | Directory of the file store / sqlite database. A relative path resolves against the process cwd (the repo root for `start:all`). |
| `fsync` | 0 | 1 = fsync every journal append and snapshot. This survives power loss; it is slower. |
| `snapshotIntervalMs` | 60000 | Snapshot / compaction interval. 0 = only on shutdown and by entry count. |
| `snapshotEveryEntries` | 50000 | Also snapshot after this many journal entries. 0 = off. |
| `reset` | 0 | 1 = delete all persisted state at startup. |
| `cancelOrphans` | 1 | Expire exchange orders no OMS order owns after a restore. |
| `keepUserOrdersDays` | 0 (`start:all`: 30) | Keep users' finished orders this many days, then archive them. 0 = no limit. See [Retention](#retention). |
| `keepSimOrdersMinutes` | 0 (`start:all`: 60) | Keep the simulated clients' finished orders this many minutes. 0 = no limit. |
| `keepFinishedOrders` | 0 (`start:all`: 50000) | Keep at most this many finished orders. 0 = no limit. |

- `apps/portal-config/application.trading.conf` (the `start:all` trading server) sets `store=file` and the
  retention policy.
- `packages/oms/application.conf` (the stand-alone OMS) keeps `memory`.
- Examples:
  - `TRADER_PERSISTENCE_STORE=sqlite bun run start:all`
  - `TRADER_DATA_DIR=/tmp/trader bun run start:all`
  - `TRADER_PERSISTENCE_STORE=memory bun run start:all` (no persistence)

Only one server may use a store at a time. A `LOCK` file (`trading.sqlite.lock` for sqlite) holds the owner's pid,
and a lock left behind by a dead process is taken over.

## Store formats

| store | layout |
| --- | --- |
| memory | In-process arrays, for tests. |
| file | `LOCK`, `snapshot-<seq>.ndjson` and `journal-<firstSeq>.ndjson` segments, plus `archive/` and `backups/` (see [Retention](#retention)). A snapshot (format 2) is a header line, records of a few hundred rows or one value each, and a last line with the number of records, so a short file is never taken for a whole one. It is written to a temp file, fsynced and renamed, so it is complete or absent. Temp files left by failed snapshots are removed. Each snapshot starts a new journal segment and deletes the older segments and snapshots. Format 1 snapshots (`snapshot-<seq>.json`, one JSON value) still load, also in pieces, and are replaced by the next snapshot. A journal line is `{"seq","ts","s":stream,"d":data}`. |
| sqlite | `trading.sqlite` via `bun:sqlite` in WAL mode. Tables: `journal(seq, ts, stream, data)`, the single-row `snapshot(id=1, seq, ts, data)` and its records in `snapshot_records(n, data)`; `data` in `snapshot` is empty, or the whole snapshot in older databases, which still load. Archives and backups are in folders next to the database. A snapshot replaces the records and deletes the entries it covers in one transaction. `fsync=1` → `PRAGMA synchronous=FULL` (else `NORMAL`). |

DuckDB was not used. It has no Bun-native driver, and an analytical column store is a poor fit for a small,
append-heavy WAL. `bun:sqlite` is built in. A DuckDB export for analytics (fills, orders) is a possible follow-up.

## Reset

- `bun run persistence:reset [dir]` deletes the snapshots and journal of the file and sqlite stores. The default
  dir is `TRADER_DATA_DIR` / `PERSISTENCE_DIR`, else `.data/trading`. It refuses while a live server holds the
  store's lock. It leaves `archive/` and `backups/` alone.
- Or start the server with `TRADER_PERSISTENCE_RESET=1` for a fresh start.
- Deleting `.data/trading` with the server stopped does the same, but also deletes its archives and backups.

## Guarantees

- **Graceful restart** (SIGTERM / Ctrl-C):
  - Exact. Books (customer orders, queue priority), working orders, fills, positions, order ids, trade ids and
    the session phase are as they were.
  - The final snapshot is written once; the journal after it is empty.
- **Crash** (`kill -9`, uncaught error), with the default `fsync=0`:
  - Every acknowledged change is recovered. Journal appends are synchronous and land in the OS page cache, which
    survives the process.
  - A fill the exchange made but the OMS never journaled is applied from the journaled report, exactly once.
  - Requests in flight are resolved by reconciliation (above).
  - Covered by tests that `kill -9` a child process mid-flow.
- **Power loss / kernel panic.** Only with `fsync=1`; otherwise the last unflushed writes may be lost.
- **After a close.** DAY orders that should have expired while the server was down are expired at startup (with a
  configured session).

## Limits

- Bot liquidity is not persisted. After a restart the book holds the restored customer orders plus fresh
  market-maker quotes.
- After a crash the following revert to the last snapshot (at most `snapshotIntervalMs` old): each instrument's
  session stats (open / high / low / volume / turnover), fair value and book seq. Orders, fills and positions do
  not revert.
- Trade ids may jump by up to 1000 after a crash; they are never reused.
- The OMS journals a tick's row changes at the end of the tick (or before the next exchange entry). A crash
  inside that window can lose OMS-only changes from the same tick. Examples: a parent order created by an RPC
  but not yet routed, or an amend of a parent with no exchange effect. Exchange-side effects are always repaired
  from the reports.
- With `oms.gatewayLatencyMs > 0`, requests still in flight in the simulated gateway are lost. Reconciliation
  rejects them (`PENDING_*` → rejected), so the user can retry.
- Mark-to-market (`positions` mark / unrealised P&L) is not journaled; the mark timer recomputes it.
- Chart data is not persisted ([charting-data.md](charting-data.md)). `bars` and `bookSamples` are rebuilt from
  live trading after a restart (`bars` re-backfilled with synthetic history when `exchangeSim.barBackfill=1`);
  `pnlHistory` / `accountPnlHistory` start empty. The parent order execution-quality fields (`arrivalPrice`,
  first-fill / completion times) are part of the order snapshot and survive; orders from snapshots taken before
  they existed show 0.
- Without a [retention](#retention) policy, snapshots grow with the history: every order and fill is kept. Saving in
  pieces doesn't change that, and the orders themselves still have to fit in memory.
- The first start on a large data set still loads all of it before trimming. Archives aren't shown in the app, and
  nothing limits their size.
- There is no RPC to reset; use the script or `TRADER_PERSISTENCE_RESET=1`. A reset RPC would have to rebuild
  every live viewport.
- One store per server (the lock). No replication or hot standby.

## Tests

- `packages/persistence/__tests__/stores.test.ts`: the same contract runs against memory, file and sqlite:
  - append / load / snapshot / compaction / clear;
  - snapshots in many records, and a failed snapshot that keeps the last one and the journal;
  - file store: a torn last line, a corrupt line, leftover temp files, format 1 snapshots, damaged snapshots that
    are refused with nothing changed, the file that stops older versions, and locking (live and stale lock);
  - file and sqlite: archives and backups; reading JSON and lines across several reads.
- `packages/oms/__tests__/retention.test.ts`: which orders are removed and archived; what must not change when they
  are, before and after a restart; a crash between removing and saving; failed archiving and snapshots; the first
  start (backup, then trim, or neither); and config.
- `packages/exchange-sim/__tests__/persistence.test.ts`: snapshot restore (time priority, quantities, counters),
  journal replay (amended orders, trade-id reservation), and DAY expiry after a close.
- `packages/oms/__tests__/persistence.test.ts`:
  - place / partially fill / amend / cancel, then restart from the same store (memory and file), gracefully
    and as a crash with no shutdown snapshot, checking books, working orders, fills, positions and id counters;
  - session phase and admin settings across a restart; periodic snapshot compaction;
  - the crash between an exchange fill and the OMS update;
  - reconciliation of lost requests and orphans;
  - DAY expiry across a close while down;
  - reset and config;
  - **`kill -9`** of a child process (`crashChild.ts`) mid-flow, then recovery in the test process.
- `packages/oms/__tests__/persistenceServer.test.ts`: a real `VuuServer` (EXCHANGE + OMS) on a file store. alice
  places an order over WebSocket and gets a partial fill; the server stops; a new server recovers. Checks the
  order, fill and position rows, and that the restored order then fills.
- `bun run e2e:persistence` (opt-in, needs Keycloak, not in CI). It starts its own stack (same ports / Keycloak
  rules as `e2e:resilience`, see [resilience.md](resilience.md)) with the trading server on a temp file store and
  `OMS_FLOW_RATE=0`. In headless Chromium, alice:
  1. buys 100 AAPL.OQ (filled) and rests a BUY 200 below the market;
  2. the trading server is killed with **SIGKILL** and started again on the same data dir.

  The script then checks:
  - the recovery log (file store, 1 working order, 0 discrepancies);
  - that the UI, which reconnects and resubscribes on its own (no reload), shows the same position (+100 Long at
    the same average cost) and the same working order;
  - the same after a page reload;
  - that a new order gets the next order id.

  Screenshots go to `.run/e2e-persistence-*.png`.

For a manual check with your own stack, run `bun run start:all --restart-trading`. When the trading server exits
on a signal, it is restarted. Its pid is in `.run/trading.pid`, so `kill -9 $(cat .run/trading.pid)` simulates a
crash.

### Verified

- `e2e:persistence`: 3 consecutive passes. Example recovery log: snapshot seq 0, 41 journal entries, 1 working
  order, 1 resting at the exchange, 1 fill, 1 position, 0 discrepancies.
  - After the reconnect the UI showed `O-2 New BUY AAPL.OQ LIMIT DAY 200 171.30` and `ACC-US-01 AAPL.OQ +100
    Long 174.75`.
  - The next order was `O-3`.
- Manually with `start:all --restart-trading`:
  - a graceful restart;
  - a `kill -9` with ~350 snapshot entries plus journal: the same working order and position after the reload,
    new orders `O-3` / `O-4`.
  - The stale `LOCK` of the killed process was taken over.
