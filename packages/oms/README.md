# @heswell/oms

Order management system as a Vuu server module (`OMS`). It runs in the same `VuuServer` as the exchange
simulator's `EXCHANGE` module and trades through `sim.gateway` (in-process, see
[exchange-sim](../exchange-sim/README.md)).

```ts
const sim = createExchangeSimulator({ config: loadExchangeSimConfig(config) });
const oms = createOms(sim.gateway, {
  config: loadOmsConfig(config),
  rics: () => sim.books.map((book) => book.ric), // instruments for the background flow
});
// VuuServerConfig(...).withModule(ExchangeModule(sim)).withModule(OmsModule(oms)).withModule(OmsNotificationModule(oms))
```

- `apps/portal-config/src/start-trading.ts` runs EXCHANGE + OMS as the portal stack's trading server (keycloak auth with token exchange, `application.trading.conf`).
- Stand-alone (permissive auth over plain HTTP, `vuu.ssl=false`): `bun run --filter @heswell/oms start` gives
  `ws://localhost:8095/websocket-trading`, `http://localhost:8447/api/authn`.

## Layout

| path | what |
| --- | --- |
| `src/domain/orderState.ts` | Pure order state machine (`reduceOrder`) over `ORDER_STATUS_TRANSITIONS`. Illegal transitions throw `OrderStateError`. |
| `src/domain/positionMath.ts` | Pure position / P&L math (`applyFill`, `markPosition`). |
| `src/risk/preTradeRisk.ts` | Pure pre-trade risk checks. |
| `src/permissions/access.ts` | Roles to visible / tradable accounts. |
| `src/engine/OmsEngine.ts` | Transport-independent core: risk, routing, execution reports, positions. |
| `src/engine/OmsService.ts` | Engine + background flow + mark timer + table sink. `createOms(gateway, options)`. |
| `src/flow/BackgroundFlow.ts` | Simulated "other traders". |
| `src/flow/ClientFlow.ts`, `clientPersonas.ts` | Client bots: simulated clients sending algo orders. |
| `src/flow/simScenarios.ts` | Connects the client bots to an in-process exchange: fair value, control log, scenario actions. |
| `src/baskets/*` | Basket drafts: built from an index definition, sized by USD notional (see [Baskets](#baskets)). |
| `src/modules/oms/*` | Vuu module: tables, RPC handler, edit session, permission filter. |
| `src/notifications/OmsNotifier.ts` | Turns engine events into notifications: rejects, and risk-limit warnings / breaches. |
| `src/modules/notifications/OmsNotificationModule.ts` | vuu-server's generic `NOTIFICATIONS` module fed by `OmsNotifier`. |

## Tables

These are the `trading-schemas` OMS tables: `accounts`, `parentOrders`, `childOrders`, `fills`, `positions`, `pnlHistory`,
`accountPnlHistory`, `clientBots`, `clientBotParams`, `limitEntities`, `limits`, `limitUtilisation`, `limitBreaches`,
`limitBreachEvents`, `limitRequests`, `killSwitches`, `limitOverrides`, `limitSetup`, `limitChangeSets`,
`limitChanges`, `limitTemplates`, `limitTemplateLimits`, `limitTemplateUses`, `limitTree`, `baskets`, `basketLines`,
plus the `positionPrices` join (positions ⟕ EXCHANGE prices) and the `basketLinePrices` join (basketLines ⟕ prices).
EXCHANGE must be registered first.

- `accounts` is seeded with 3 desks, 5 traders and 7 accounts, plus the Sim clients desk (`SIM-CLIENTS`, owner
  `simclient`): `clientAccounts` accounts `CLIENT-01…` with $2m order and $25m position limits, for the client bots.
  - Each account has `maxOrderQty`, `maxOrderNotional`, `maxPositionNotional` and `maxDeltaUsd` (seeded equal to
    `maxPositionNotional`; 0 = no delta limit).
- Positions carry Greeks: `delta` (quantity × multiplier, × the option's delta for an option), `deltaUsd`, `gamma`
  and `vegaUsd` (per vol point), from the gateway's `getOptionGreeks` (the sim's model Greeks) and recomputed on every
  mark to market. A stock or future is delta one: its `deltaUsd` is its market value.
  - `ACC-ASIA-03` is disabled.
  - Owners are `alice` (ACC-US-01), `bob` (ACC-US-02), `carol` (ACC-EU-01), `dave` (ACC-EU-02) and `erin` (ACC-ASIA-01..03).
  - `sam` is a supervisor with no accounts.
  - See `src/reference/accounts.ts`.
- `parentOrders` holds one row per client order, keyed by `orderId` (`O-<n>`).
  - Risk rejects are recorded here too: status `REJECTED` with `rejectReason` and `text`.
  - `version` increments on every applied amend.
  - Execution quality: `arrivalPrice` (mid at creation, else the reference price), `slippageBps` (avgPx vs arrival,
    positive = worse: buys above / sells below arrival), `timeToFirstFill` and `timeToComplete` (ms from creation;
    0 until it happens; `timeToComplete` only for `FILLED`).
  - Algo columns: `strategy` (`DMA` / `TWAP` / `VWAP` / `POV`), `algoStart` / `algoEnd` (clock times; 0 for DMA,
    `algoEnd` 0 = open-ended POV), `participationPct` (POV) and `targetQty` (what the schedule says should be
    filled by now; equals `quantity` for DMA). See [Algo orders](#algo-orders).
  - Stop columns: `stopPrice` (0 unless `STOP` / `STOP_LIMIT`) and `triggeredAt` (clock time the stop triggered;
    0 while waiting). See [Stop orders](#stop-orders).
  - `basketId`: the basket that sent the order; empty otherwise. See [Baskets](#baskets).
- `childOrders` holds the exchange-facing orders (`<orderId>-<n>`) with the exchange `exchangeOrderId`: one for a
  DMA order, many for an algo order.
- `fills` has one row per execution (`execId`), keyed by parent `orderId` and `childOrderId`.
- `positions` has one row per `account|ric`.
- `pnlHistory` (`account|ric|time`) and `accountPnlHistory` (`account|time`) are P&L / exposure snapshots taken by the
  mark timer every `pnlHistoryIntervalMs`, `pnlHistoryLength` per key (oldest deleted). A position row is written only
  when its quantity, mark or realised P&L changed; account totals are in USD. Not persisted. See
  [docs/charting-data.md](../../docs/charting-data.md).
- `clientBots` (`botId`) and `clientBotParams` (`botId|name`) are the client bots and their parameters (see
  [Client bots](#client-bots)). Rows are for sim-admin users only (the exchange-sim `sim-admin` role, or no roles in
  `auto` mode), whatever accounts they can see.

- `limitEntities` (`entityId`), `limits` (`limitKey`), `limitUtilisation` (`limitKey`), `limitBreaches` (`breachId`),
  `limitBreachEvents` (`eventId`), `limitRequests` (`requestId`) and `killSwitches` (`entityId`) are the trading limits. See
  [Limits](#limits). Rows are filtered by `entityId`: a user sees the entities of the accounts they can see and every
  entity above them (their desk and the Firm). `limitSetup` (`limitKey`) and `limitChanges` (`changeId`) are filtered
  the same way, and so are `limitTemplateUses` (`useId`) and `limitTree` (`nodeId`). `limitChangeSets` (`changeSetId`) is open to every user,
  since a set can span entities. So are `limitTemplates` (`templateId`) and `limitTemplateLimits`
  (`templateLimitKey`), since a template has no entity.

- `baskets` (`basketId`, `BSK-<n>`) and `basketLines` (`basketId|ric`) are basket drafts. See [Baskets](#baskets).
  A draft is seen only by its owner; a sent basket by everyone who can see its account.

## Baskets

A basket is an index definition (the EXCHANGE `basketDefinitions`: UK 100, US 100, HK 80, or one from
`exchangeSim.basketFile`) sized by a USD notional, checked as a whole, then sent as one ordinary parent order per
line.

- `createBasket` makes a draft with every constituent at its index weight (or, with `weights: "equal"`, the same
  weight for each; the Index % column stays the index's). The account defaults to the first enabled account the user
  may trade, the strategy to `VWAP`, the end time to the close.
- Each included line gets weight × notional ÷ (price × USD rate), rounded **down** to the lot (HK board lots). The
  price is last, else mid, else the reference price, taken whenever the basket changes. The quantities never add up
  to more than the notional: when the weights add up to more than 100%, each is sized as its share of the total.
  Whatever is not used is `cashUsd`.
- Changing one weight never moves the others. `scaleBasketWeights` (*Scale the rest to 100%*) rescales the lines
  whose weight was not set by hand (`edited` false), keeping their proportions. `resetBasketWeights` (*Reset to
  index*) puts every weight back and removes added names. Leaving the remainder as cash needs no call.
- Edited with `editCell`: on `baskets` the name, side, notional, account, strategy and endTime; on `basketLines` or
  the `basketLinePrices` join the weightPct, leftOut, strategy (empty = the basket's) and capQty. Other columns are
  refused.
- `capQty` (*Cut to*) caps a line's quantity, rounded down to the lot, whatever its weight; 0 is no cap. Reset to
  index clears it.
- `addBasketLine` adds an equity in the basket's currency, or puts back one left out at a new weight.
- Only the owner can change or delete a draft; to anyone else its id does not exist.
- Baskets are an OMS state extension (`baskets`): journaled on every change and kept in snapshots, so they survive a
  restart. Drafts are sized again at the prices after the restart; a sent basket's quantities are fixed.

### Check and send

- `checkBasket` checks every line as the order it would send: a `MARKET` parent, `DAY`, worked by the line's strategy
  (else the basket's). It runs the account, kill switch, instrument and order checks (`staticReject`), then every
  limit (`limitChecks`), and the algo settings as `createOrder` resolves them.
- Gross position limits are added up over all the lines: one order at a time could not see the lines still to come,
  so a basket over a gross limit is refused before its first order, even when every line fits on its own.
- The result is on the rows (`checkState`, `checkText`, and the line's `maxQty`) and in the RPC's data:
  - `BLOCKED`: the account cannot trade, the algo settings cannot work, or a line is over a limit. A basket never
    overrides a limit, soft or hard: cut the line (`capQty` to `maxQty`) or leave it out.
  - `WARNING`: near a limit, a halted name (rejected when sent unless it resumes), or a line under one lot (not sent).
  - The order rate is not checked: sending is paced below it.
- Any change to the draft clears the check. `sendBasket` checks again first; a `WARNING` needs `confirmed`.
- Sending is paced: `BASKET_SEND_RATE` (50) orders a second, `BASKET_SEND_BURST` (10) at once, and never past 80% of
  an order rate limit on the account. `BasketService.step` runs on the OMS timer every `BASKET_STEP_MS` (100 ms).
- Each line's order has `clOrdId` `basketId.ric.attempt` and `parentOrders.basketId`. After a restart a pending line
  whose order already exists is linked to it, never sent twice.
- A line rejected when sent (a halted name, a kill switch since the check) does not stop the others.
  `retryBasketLines` sends rejected lines again as a new attempt, as the caller. `leaveOutBasketLines` takes
  rejected lines out instead: they are not retried, and their value leaves `sentValueUsd`, so `filledPct` is over
  what is still meant to trade. `rejectedCount` counts only the rejected lines still in.
- `cancelBasket` drops the lines not yet sent and cancels the working orders.
- Status: `DRAFT`, then `SENDING` while lines wait their turn, `WORKING`, and `DONE` (or `CANCELLED`) once every
  order has finished. Lines follow their orders (`lineStatus`, `filledQty`, `avgPx`, `arrivalPrice`, `targetQty`).
  The basket adds them up: `filledValueUsd`, `filledPct` and `targetPct` of `sentValueUsd`, value-weighted
  `slippageBps`, and counts by status. A finished order dropped by retention keeps its last values on the line.
- Once sent, a basket is seen by everyone who can see its account; anyone who may trade the account can retry or
  cancel it. Only the owner deletes it: a draft, or a finished basket (its orders stay).
- Measured on an M2 with three UK 100 baskets working (291 VWAP orders): `stepAlgos` 1.2 ms p50, 4.1 ms p95 a slice;
  `BasketService.step` writes only baskets that changed.

## Limits

Limits attach to a tree of entities built from the accounts: the Firm (`FIRM`), a desk for each `desk`, then the
accounts (`src/limits/LimitBook.ts`). Metrics, scopes, periods and states are in `trading-schemas`
(`domain/limits.ts`).

- Each account's own limits are seeded from its `maxOrderQty`, `maxOrderNotional`, `maxPositionNotional` (per RIC) and
  `maxDeltaUsd` (per underlying). More limits come from `oms.limits`.
- A limit has `warning` (80% of the limit by default), `soft` (the limit) and `hard` (100% per order, 110% otherwise).
  Pre-trade risk rejects at `hard`. Above `soft` (a soft breach) it rejects unless the order carries an
  `overrideReason` (`LimitOverrideReason`; `OTHER` needs an `overrideNote`); each limit overridden is recorded in
  `limitOverrides` (one row per order and limit, filtered by account). The collar and the order rate have no margin.
- **The ticket's check.** `limitChecks` (`src/risk/preTradeRisk.ts`) lists every limit an order is checked against,
  before and after, with its state and the largest quantity that stays under hard. The orderEntry row carries it in
  `limitCheck` (`encodeLimitCheck`); a soft breach is a Review message (sendOrder needs `overrideReason`), a hard one
  an error. `checkLimits` returns the same for any order, without placing it.
- **Nearest applies** for order quantity, order notional, position notional and net delta: the nearest limit up the
  tree applies, and within an entity a limit for one RIC or underlying (a carve-out) comes before its limit for each.
- **Totals** for gross position notional, order rate and daily loss: each of the account, its desk and the Firm that
  sets one is checked against the total of the accounts below it.
- Gross position notional, net delta and daily loss are **cap** metrics: an entity's value should not be above its
  parent's (`LimitBook.capViolations`). Limit setup enforces this on save and on approval (see below).
- `limitUtilisation` is recomputed on every mark: per order the largest order today, per RIC or underlying the worst
  one (named in `worst`), otherwise the entity's total; with `headroom`, `utilisation` (1 = at the limit) and `state`
  (`OK`, `WARNING`, `SOFT_BREACH`, `HARD_BREACH`). Daily loss is minus the positions' total P&L since the OMS started:
  there is no daily reset yet. Daily loss is not checked pre-trade.
- Limits come from the accounts and `oms.limits` until a change set is approved. From then on every limit is
  persisted with the OMS state (see below) and restored from it, so later changes to `oms.limits` no longer apply.

**Limit setup** (`src/limits/LimitSetup.ts`) changes limits with maker-checker approval:

- `limitSetup` has one row per limit, with Warn % and Hard % (warning and hard as a % of the limit), its `status`
  (`ACTIVE`, `PENDING` in a change set, `TEMPORARY` while an increase is in force) and a `note`. A pending row shows
  the values its change set proposes, and the ones in force in `wasWarnPct` / `wasSoft` / `wasHardPct`.
- An edit session on `limitSetup` (`createSessionTable` with `sessionType: "edit"`) edits `warnPct`, `soft`, `hardPct`, `period`, `owner`,
  `effectiveFrom` and `effectiveTo`; `addRow` adds a limit (key `<entityId>:<metric>[:<ric>]`); `deleteRow` removes one.
  Pending and temporary rows refuse edits.
- Saving (`endEditSession` with `save`) needs a `trading-supervisor` and a reason, sent first with
  `setLimitChangeReason`. It does not change the limits: it makes a change set in `limitChangeSets` (its changes, one
  row per limit and field, in `limitChanges`) and locks its rows.
- A supervisor other than the maker approves it (`approveLimitChanges`, optionally only some `limitKeys`; the others
  are dropped) and it applies at once, or rejects it (`rejectLimitChanges`). The maker can withdraw it
  (`withdrawLimitChanges`). Either way its rows unlock.
- A value on a cap metric can't be above its parent's. Saving refuses a set that would put one there, counting the
  set's other changes but not other pending sets. Approving checks again, because other sets may have changed the
  caps since. A limit that was already over its cap doesn't stop other changes.
- Change sets and, once one has been approved, every limit are kept with the OMS state
  (`OmsEngine.registerState`): in snapshots and journal batches, restored on a restart.

**Limits as a tree** (`src/limits/LimitTree.ts`, rules in trading-schemas' `domain/limitTree.ts`):

- `limitTree` has a row for each entity, and one for each RIC with limits of its own, under its entity (`parentId`,
  for vuu's parent-key tree). Each metric has four columns (`LIMIT_TREE_METRICS`), e.g. `orderQty` (the row's own
  value, null if it sets none), `orderQtyEff` (its own or inherited value), `orderQtyState` (`LimitCellState`) and
  `orderQtyWas` (the value that a pending change or a temporary increase replaces).
- Inherited values come from limits in force. A pending change, or a limit outside its effective dates, doesn't
  count. `pending` and `temporary` include the rows below, so a filter on them keeps the path down to each one.
- An edit session on `limitTree` updates its inherited values after each change. Null clears a value. vuu's
  `getOwnValuesBelow` (sessions only) lists the rows below that set their own value, leaving out locked ones.
  **These sessions can't be saved**: the setup UI makes the same changes in a `limitSetup` session and saves that.

**Limit templates** (`src/limits/LimitTemplates.ts`) are named sets of limits with no entity, at most one per metric:

- `limitTemplates` has one row per template and `limitTemplateLimits` one per limit. `createLimitTemplate` makes an
  empty template, or a copy of another (`copyOf`). The id comes from the name (`limitTemplateIdOf`).
- An edit session on `limitTemplateLimits` edits `period`, `warnPct`, `soft` and `hardPct`, adds limits and removes
  them. Saving it needs a supervisor but no approval, because it changes no entity's limits. All of it is saved, or
  none. Rows added for a new `template` name make that template, which is how a CSV import works: an `Empty` session
  also has the `vuuRowNum` column that vuu's CSV upload fills in. It can't replace a limit a template already has.
- Applying a template is a one-off copy made in a `limitSetup` session, and goes for approval like any change. The
  client lists the templates applied in `setLimitChangeReason` (`templates`, as `templateId:entityId` pairs). Once
  the set is approved, each one with an approved change to one of the template's limits gets a `limitTemplateUses`
  row. Changing a template later changes no entity.
- `limitTemplateUses` compares the entity's own limits with the template (`compareWithLimitTemplate`): how many are
  missing, differ, or are locked (pending or temporary). It follows changes to either. Limits for one RIC are left out.
- Uses are kept with the OMS state. So is every template once one has been changed; after that, `oms.limitTemplates`
  no longer applies.

`LimitMonitor` (`src/limits/LimitMonitor.ts`) follows each utilisation update:

- **Breaches.** A breach opens in `limitBreaches` when a limit reaches its warning level, and records its severity (the
  highest state), the value at breach, the peak and the value now. It closes once acknowledged and back under the
  level it opened at; a later crossing opens a new one. A breach not acknowledged within 5 minutes escalates to
  `oms.limitsEscalateTo`. `limitBreachEvents` is each breach's timeline.
- **Temporary increases.** `requestLimitIncrease` asks for a higher limit until `expiresAt` (by default keeping the
  limit's hard margin). A supervisor other than the requester approves it; the limit is raised at once
  (`limits.temporaryUntil`) and reverts at expiry.
- **Kill switch.** `killSwitch` stops trading for the Firm, a desk or an account: pre-trade risk rejects new orders and
  amends below it with `KILL_SWITCH`, algos stop slicing, and waiting stops do not trigger. Cancels still work, and
  `cancelWorking` cancels the working orders. Positions stay open. Daily loss reaching its hard level turns it on for
  that entity, as `system`. Only a supervisor turns trading back on (`releaseKillSwitch`).

| RPC | Who |
| --- | --- |
| `acknowledgeBreach`, `escalateBreach`, `commentBreach` | Anyone who can see the entity |
| `requestLimitIncrease`, `withdrawLimitRequest` | Anyone who can see the limit; withdraw is the requester's |
| `approveLimitRequest`, `rejectLimitRequest` | A `trading-supervisor`, not the requester |
| `killSwitch` | An account: `trading-execute` on it or a supervisor. A desk or the Firm: a supervisor |
| `releaseKillSwitch` | A `trading-supervisor` |
| `checkLimits` | Anyone who can see the account |
| `setLimitChangeReason` | A `trading-supervisor` (the maker) |
| `approveLimitChanges`, `rejectLimitChanges` | A `trading-supervisor`, not the maker, who can see every entity in the set |
| `withdrawLimitChanges` | The maker |
| `createLimitTemplate`, and saving a `limitTemplateLimits` session | A `trading-supervisor` |

In `auto` mode the unrestricted dev user (no roles, owns no accounts) counts as a supervisor.

## Notifications

`OmsNotificationModule(oms)` registers vuu-server's generic `NOTIFICATIONS` module with a `notifications` table
plus `account`, `ric` and `orderId` columns. Rows are filtered per user by `account`, as the OMS tables are, and
each row's audience is the account owner. `OmsEngine.observe()` feeds `OmsNotifier`:

| Event | topic | level | type | expires |
| --- | --- | --- | --- | --- |
| Parent order rejected | `orders` | ERROR | silent | 15 min |
| Stop triggered (order sent to the exchange) | `orders` | INFO | toast | 15 min |
| Position notional ≥ 80% of `maxPositionNotional` | `risk` | WARNING | toast | 30 min |
| Position notional ≥ `maxPositionNotional` | `risk` | ERROR | toast | 30 min |

The risk alert fires once per crossing (0.05 hysteresis before it can fire again). Fills are not published: the
background flow fills continuously. The provider sweeps expired rows every 15 s (`sweepIntervalMs`). The portal maps
`topic` to the modules whose `notificationTopics` claim it.

## RPCs

`createOrder`, `amendOrder`, `cancelOrder` and `cancelAll` are registered on every OMS viewport (`accounts`,
`parentOrders`, `childOrders`, `fills`, `positions`, `positionPrices`). The order ticket can call them from whatever OMS
viewport it has open.

- They are plain `RPC_REQUEST`s with a `VIEWPORT_CONTEXT`. Menu RPCs are not supported (see `docs/protocol-parity.md`).
- Params are validated with `validateRpcParams`, then `validateOrder` / `validateAmend` and pre-trade risk.
- Success is `{type: "SUCCESS_RESULT", data}` (the `RpcResponse` contract).
- Failure is `rpcError(reason, text)`, i.e. `{type: "ERROR_RESULT", errorMessage: "<RejectReason>: <text>"}`. Use
  `parseRpcError` to get `{reason, text}`.

| RPC | params | success `data` | notes |
| --- | --- | --- | --- |
| `createOrder` | `account, ric, side, ordType, quantity, price?, timeInForce?, clOrdId?, stopPrice?, strategy?, …` | `{orderId, clOrdId, status}` | A `STOP` / `STOP_LIMIT` returns `NEW` and waits in the OMS (see [Stop orders](#stop-orders)). Otherwise status is the state after the synchronous exchange response: `NEW`, `PARTIALLY_FILLED`, `FILLED`, `EXPIRED` (unfilled IOC/FOK/market) or `PENDING_NEW` with gateway latency. A risk / exchange reject returns `ERROR_RESULT` **and** leaves a `REJECTED` row. A duplicate `clOrdId` or permission failure creates no row. |
| `amendOrder` | `orderId, quantity?, price?, stopPrice?` | `{orderId, status}` | `stopPrice` only for a stop that has not triggered (`INVALID_STOP_PRICE` after). A waiting stop is amended at once (`REPLACED`). Otherwise status is `REPLACED`, or `PARTIALLY_FILLED` if the order already has fills, or `PENDING_REPLACE` with latency. Quantity must be at least `cumQty`. Risk is re-checked on the remaining quantity. |
| `cancelOrder` | `orderId` | `{orderId, status}` | Status is `CANCELLED`, or `PENDING_CANCEL` with latency. |
| `cancelAll` | `account?, ric?, side?` | `{orderIds}` | With no `account`, cancels the caller's own working orders. With `account`, cancels all working orders of that visible account (supervisor use). Orders with a request in flight are skipped. |
| `createBasket` | `definitionId, side, notional, name?, account?, strategy?, endTime?, weights?` | `{basketId}` | A draft at the index weights (see [Baskets](#baskets)). `account` must be visible to the user. |
| `addBasketLine` | `basketId, ric, weightPct` | `{basketId}` | An equity in the basket's currency not yet in it, or one left out. |
| `scaleBasketWeights` | `basketId` | `{basketId}` | Scale the lines not set by hand so the weights add up to 100%. Refused when the hand-set weights reach 100%. |
| `resetBasketWeights` | `basketId` | `{basketId}` | Back to the index weights; added names removed. |
| `deleteBasket` | `basketId` | `{basketId}` | Owner only: a draft, or a finished basket (its orders stay). |
| `checkBasket` | `basketId` | `{basketId, state, messages, lines}` | The whole-basket check of a draft (see [Check and send](#check-and-send)). `lines` lists those not OK. |
| `sendBasket` | `basketId, confirmed?` | as `checkBasket` | Checks again, then sends. Refused while `BLOCKED`; a `WARNING` needs `confirmed`. |
| `retryBasketLines` | `basketId, rics?` | `{basketId}` | Send rejected lines again (all, or the comma-separated `rics`). |
| `leaveOutBasketLines` | `basketId, rics?` | `{basketId}` | Leave out rejected lines (all, or the comma-separated `rics`). |
| `cancelBasket` | `basketId` | `{basketId}` | Drop unsent lines, cancel working orders. |

Errors to handle in the UI:

| reason | when |
| --- | --- |
| `INVALID_REQUEST` | Bad params, or an amend that changes nothing. |
| `PERMISSION_DENIED` | No `trading-execute` role, or the account is not visible to the user. |
| `UNKNOWN_ORDER` | The order id doesn't exist. |
| `TOO_LATE_TO_AMEND` / `TOO_LATE_TO_CANCEL` | The order is terminal. |
| `ORDER_PENDING` | A `PENDING_NEW` / `PENDING_CANCEL` / `PENDING_REPLACE` request is in flight. Retry when the row changes. |
| `DUPLICATE_CLORDID` | The `clOrdId` was already used. |
| `MISSING_STOP_PRICE` / `INVALID_STOP_PRICE` | A stop without `stopPrice`, off tick, already reached by the market, or amended after it triggered. |
| Exchange rejects | Price band, halted instrument and so on are passed through with the exchange's reason. |

### Blotter inline edit (edit session)

`parentOrders` supports the vuu edit-session RPCs (`beginEditSession` → `editCell` → `endEditSession`).
vuu-server 4.0.0 supplies the secure defaults: direct `editCell` on the live viewport, key / system / unknown
columns, rows hidden by the permission filter, other users' session viewports and sessions of sessions are all
refused, and values are type-checked. `OmsRpcHandler` only adds the trading rules through the protected hooks:

- `isEditableColumn`: only `quantity`, `price` and `stopPrice`, only on a `parentOrders` session table. `deleteRow` /
  `deleteSelectedRows` mean cancel. `addRow` is refused (use `createOrder`), and sessions can only be begun on
  `parentOrders`.
- `validateCellEdit`: `validateAmend` against the order and instrument, so `editCell` rejects a bad price or
  quantity immediately (`INVALID_PRICE: ...`).
- `canSaveSession`: the user must have trading-execute (`PERMISSION_DENIED: <user> may not trade`).
- `applySessionSave`: each changed row becomes `amendOrder` and each deleted row `cancelOrder`, as the saving user.
  - It returns `{results: [{orderId, action, status}]}`, or one `ERROR_RESULT` that lists the per-order failures.
    On failure vuu-server rolls back and keeps the session open; discard it with `endEditSession` (no save).
  - The live rows change only through execution reports.
- Stale rows (the order changed since the session began) fail with `stale update` unless `force: true`, and each
  stale row's `vuuMsg` is `stale:<orderId>:<columns>`. vuu-server compares every column of the snapshot taken at
  session start, except the algo progress column `targetQty` (`PARENT_ORDER_PROGRESS_COLUMNS`), which ticks on the
  algo timer. The other columns only change on order events (ack, fill, replace, cancel, reject, expire, all
  material to an amend).

## Algo orders

`createOrder` takes an optional `strategy` (default `DMA`). DMA sends one child straight to the exchange, as
before. `TWAP`, `VWAP` and `POV` are worked by the `AlgoContainer` (`src/algo/`), which re-slices every running
algo order on the algo timer (`algoSliceMs`).

- **Parameters.** `durationMins` (TWAP default 30; POV runs to the close when omitted), `endTime` (`HH:MM`; VWAP
  default the close) and `participationPct` (POV, required, 0–50). Times are *session* times: with a compressed
  exchange day (`sessionDayMs`) they are scaled to clock time. Created while the market is closed, an algo starts at
  the next open. A DAY order, and any VWAP, never runs past the close. Algo orders take DAY or GTC only.
- **Schedules** (`src/algo/strategies.ts`). TWAP: linear from start to end. VWAP: the share of the session's
  forecast volume between start and end, from the exchange's intraday volume curve (flat, so TWAP, when the market
  has no session schedule). POV: `participation / (1 − participation)` of the volume other traders do since the
  start (the exchange tape, less the order's own fills).
- **Slicing** (`src/algo/planSlice.ts`). Each slice keeps a passive LIMIT child at the near touch sized to the next
  slice of the schedule; crosses the spread with an IOC when more than 5% behind (and for any remainder in the last
  two slices); cancels children when ahead of schedule or when the touch moves away. Filled + working never exceeds
  the parent quantity, and children never trade through the parent limit. Children are not risk-checked again: the
  parent passed pre-trade risk at entry.
- **Parent state.** The parent's quantities are the sum of its children's fills; its status is set by the container,
  not copied from a child. Cancel: `PENDING_CANCEL` until the live children are out, then `CANCELLED`. Amend:
  `PENDING_REPLACE` until the live children are out, then `REPLACED` (or a replace reject if fills went past the new
  quantity meanwhile), and slicing resumes on the new figures. At the end time any remainder is cancelled and the
  parent is `EXPIRED` (`text` says how much was left); `endOfDay()` does the same for DAY algos.
- **Restart.** All algo state is on the parent row (`ParentOrder.algo`), so it is journaled and restored with it;
  `restoreState` re-registers running algos, and reconcile fixes up their children as for DMA.

## Stop orders

`STOP` and `STOP_LIMIT` are held by the OMS, as a broker does: the exchange (like most equity venues) only takes
`MARKET` and `LIMIT`, and rejects stop types with `UNSUPPORTED_ORD_TYPE`.

- **Entry.** `stopPrice` is required and must be on tick. A buy stop must be above the market price and a sell stop
  below it (last, else mid, else refPrice): `INVALID_STOP_PRICE`. A `STOP_LIMIT` also needs `price`, at or above the
  stop for a buy, at or below for a sell. Stops are DMA only (`UNSUPPORTED_ORD_TYPE` with a strategy) and DAY or GTC
  (`UNSUPPORTED_TIF` for IOC / FOK). Risk prices a `STOP` at its stop price. The limit collar does not apply:
  stops legitimately sit far from the market.
- **Waiting.** The parent is `NEW` with no child and `triggeredAt` 0. Amend (quantity, `price`, `stopPrice`) and
  cancel apply at once, with no exchange round trip.
- **Trigger.** Every tape trade is checked against the waiting stops: a buy triggers on a trade at or above its
  stop, a sell at or below. The check runs in a microtask, because the exchange reports a trade before it has
  finished the order that made it. The OMS then sets `triggeredAt`, publishes an INFO toast and sends the only child:
  `MARKET` DAY for a `STOP`, `LIMIT` at `price` with the parent's TIF for a `STOP_LIMIT`. From here it is a DMA order
  (`stopPrice` can no longer be amended). A child the exchange rejects (for example halted) expires the parent,
  since it cannot go back to waiting. A stop's fill can trigger the next stop (cascades).
- **Expiry.** A waiting DAY stop expires when a session close falls after it was entered (`sessionClosedSince`) or
  its market is `CLOSED`, checked on the algo timer, which also catches up after a restart. `endOfDay()` expires
  them too. GTC stops wait across days.
- **Restart.** `stopPrice` / `triggeredAt` are on the parent row, so they are journaled. `restoreState` re-registers
  the waiting stops.
- **Latency.** With gateway latency the trade reaches the OMS late, and the child reaches the exchange later
  still. A stop fills after the move that triggered it, as stops held by a broker do.

## Order state machine

`reduceOrder(state, event)` is pure and checks every transition against `ORDER_STATUS_TRANSITIONS`.

- Lifecycle: `PENDING_NEW → NEW → PARTIALLY_FILLED → FILLED`.
- Cancel: `→ PENDING_CANCEL → CANCELLED`.
- Amend: `→ PENDING_REPLACE → REPLACED`. On ack the order returns to `workingStatusFor(cumQty)`, so an amended order
  with fills reports `PARTIALLY_FILLED`.
- `REJECTED` and `EXPIRED` are terminal.

Races (all in the engine tests):

- A fill during `PENDING_CANCEL` / `PENDING_REPLACE` updates `cumQty` / `avgPx` and keeps the pending status.
- A fill that completes the order wins: the order goes to `FILLED`, and the late cancel/replace reject is ignored.
- A cancel/replace reject (`TOO_LATE_TO_CANCEL` and so on) restores the working status. It is returned synchronously
  when the gateway answers synchronously.
- Amends never reduce `quantity` below `cumQty`.
- An event that is illegal for the current state (for example a stale report after a terminal state) is logged and
  ignored, not applied.

## Pre-trade risk

Risk checks run in this order, and the first failure wins. Each returns a `RejectReason`.

| check | reason |
| --- | --- |
| Unknown account | `UNKNOWN_ACCOUNT` |
| Account disabled | `ACCOUNT_DISABLED` |
| Kill switch on for the account, its desk or the Firm | `KILL_SWITCH` |
| Unknown instrument | `UNKNOWN_INSTRUMENT` |
| Restricted list (`oms.restrictedRics`) | `RESTRICTED_INSTRUMENT` |
| `validateOrder`: phase `HALTED` / `CLOSED`, tick, lot, price/stop/TIF rules | `INSTRUMENT_HALTED` / `MARKET_CLOSED` / `INVALID_*` / `MISSING_*` / ... |
| Stop already reached by the market (STOP / STOP_LIMIT) | `INVALID_STOP_PRICE` |
| `quantity > maxOrderQty` | `EXCEEDS_MAX_QUANTITY` |
| Order notional (USD) > `maxOrderNotional` | `EXCEEDS_MAX_NOTIONAL` |
| LIMIT price outside ±`collarPct` of reference (last, else mid, else refPrice); for options at least 50% and 10 ticks (`collarWidth`) | `PRICE_OUTSIDE_COLLAR` |
| Projected position notional > `maxPositionNotional` (only when the order increases exposure) | `EXCEEDS_MAX_NOTIONAL`. The text says "projected position". There is no dedicated code. |
| Gross position notional (USD) of the account, its desk or the Firm > its limit (each that sets one; only when the order increases exposure) | `EXCEEDS_MAX_GROSS_NOTIONAL` |
| Net delta (USD) on the underlying > `maxDeltaUsd` (only when the order adds to it): the `deltaUsd` of the account's positions in the stock or index, its futures and its options, plus the order's (an option's model delta × forward × multiplier) | `EXCEEDS_MAX_DELTA` |

| Orders created in the last second by the account, its desk or the Firm ≥ its limit (new orders only, not amends) | `EXCEEDS_ORDER_RATE` |

The order limits are the [limits](#limits) that apply to the account and RIC.

A quote-only option (`liquid` false) is rejected by `validateOrder` (`RESTRICTED_INSTRUMENT`); the text names the
nearest liquid strike of the same expiry and right (gateway `nearestLiquidOption`).

- Account limits are in **USD**. Notional is converted with the instrument's `usdPerPriceUnit` (for example GBX
  prices are in pence). Table `notional` columns stay in instrument currency.
- Market orders are valued at the far touch, falling back to the reference price. A `STOP` is valued at its stop
  price.
- The projected position counts the current position plus the remaining quantity of working orders on the same side
  plus this order.
- The OMS collar (default 10%) is tighter than the exchange band (20%).

## Positions and mark-to-market

- **Fills.** Each fill updates `qty`, `boughtQty`, `soldQty`, `avgCost` and `realizedPnl`, using average cost:
  - A reducing fill realises `(px - avgCost) × closedQty × sign × contractMultiplier`.
  - A flip resets `avgCost` to the fill price.
- **Mark.** Every `oms.markIntervalMs` (default 500 ms), each position gets `markPx` from last, else mid, else
  refPrice. The OMS then recomputes `marketValue = qty × markPx × contractMultiplier`,
  `unrealizedPnl = (markPx - avgCost) × qty × contractMultiplier` and `totalPnl`. This keeps the `positions` table
  self-contained (risk and P&L use it). The multiplier is 1 for equities.
- **Futures expiry.** When the exchange expires a future (an `EXPIRED` instrument event, after its resting orders'
  EXPIRED reports), the OMS ends every working order in it (algos, waiting stops, DMA) and closes each open position
  with a `SETTLEMENT` fill at the settlement price. The fill has no order (`orderId` is empty).
- **Live prices.** The `positionPrices` join (positions ⟕ EXCHANGE prices) gives the UI tick-by-tick bid/ask/last
  next to each position.
- P&L is in instrument currency.

Simulator control (sim-admin only, see [Client bots](#client-bots)), on the same viewports:

| RPC | params | success `data` |
| --- | --- | --- |
| `addClientBot` | `persona, account?, params?` (JSON object of overrides) | `{botId, account}` |
| `removeClientBot` | `botId` | `{botIds}`; its working parents are cancelled |
| `setClientBotParams` | `botId?` or `persona?`, `name, value` (absolute, or `x2` / `+3` for numbers) | `{botIds}` |
| `pauseClientBots` / `resumeClientBots` | `botId?` or `persona?` (neither = all) | `{botIds}` |
| `submitClientAlgo` | `botId, ric, side?, notionalUsd? \| quantity?, strategy?, durationMins?, participationPct?, limitBps?` | as `createOrder` |
| `setFlowParams` | `rate?, notionalUsd?, maxWorking?, cancelRate?` | the background flow's settings |

## Background flow

`BackgroundFlow` simulates other traders.

- Every `flowStepMs` it submits **through the OMS** (risk, routing and so on), at a total of about `flowRate` orders
  per second:
  - mostly passive limits near the touch, some marketable;
  - some IOC;
  - amends and cancels of its own working orders (`flowCancelRate`).
- Orders are placed for the owners of `flowAccounts` (default: all enabled accounts but the Sim clients desk), so they
  appear in those traders' blotters.
- `setFlowParams` changes `rate`, `notionalUsd`, `maxWorking` and `cancelRate` at run time.
- Working orders are capped at `flowMaxWorking`.
- It uses a seeded RNG (`oms.seed`).

## Client bots

`ClientFlow` simulates institutional clients. Each client bot is a persona trading one account; it sends TWAP / VWAP
/ POV parent orders **through `engine.createOrder`**, so risk, the algo container, positions, slippage and execution
quality apply as for any client order (there is no second algo engine).

- Arrivals are a Poisson stream at `ordersPerMin` (wall clock), scaled by the session's volume curve and stopped while
  the market is closed. An arrival adds a parent (up to `maxLive` working), or amends (`amendChance`, quantity ±30%) or
  cancels (`cancelChance`) a working one.
- Each parent: an instrument from `universe` (empty = all, a list of rics, or `sector:<name>`), a side from
  `sideMode`, a log-uniform notional in `minNotionalUsd…maxNotionalUsd` (capped by the account's limits), a strategy
  from `twapWeight` / `vwapWeight` / `povWeight`, a duration in `minDurationMins…maxDurationMins` (session minutes)
  and, for POV, a participation in `minPovPct…maxPovPct`. `limitBps` > 0 sets a limit that far through arrival
  (within the price collar); 0 sends a market parent.
- Side modes: `random`; `programme` (always `programmeSide`); `positionReverting` (leans against the account's
  position); `momentum` (with the day's move against the reference price, surer the bigger it is); `informed`
  (towards the exchange's fair value, only when the mid is `informedThresholdBps` away). A side that would take the
  position past 80% of the account's limit is skipped.

| persona | side mode | orders | size | strategy |
| --- | --- | --- | --- | --- |
| `pension` | programme (random side) | 1 / min, 6 live | $0.5m–2m | VWAP 30–120 min, limit 100 bps |
| `hedgeFund` | momentum | 2 / min, 5 live | $0.2m–1.5m | POV 10–20%, 10–60 min |
| `quant` | random | 8 / min, 10 live | $50k–300k | TWAP 2–10 min, limit 20 bps, 10% amend / cancel |
| `liquidation` | programme SELL | 0.5 / min, 2 live | $1m–2m | POV 25% market, 15–30 min |
| `informed` | informed (15 bps) | 6 / min, 3 live | $250k–1m | POV 20–30% market, 2–5 min |

- Bots start from `clientBots` (`persona:count`, e.g. `pension:1,quant:2`), or are added by `addClientBot` and
  scenarios. A new bot takes the least used `CLIENT-nn` account; `account` can name any enabled account instead (a
  trader's, for demos). Bot ids are `CB<n>`; the RNG is seeded from `oms.seed`.
- On the exchange its fills are attributed to `OMS:<account>` (`botFills`, Bot detail's fills tape).
- Client bots are not persisted: after a restart they come back from `clientBots`; their orders are restored as
  usual.
- `connectClientFlowToSim(oms, sim)` (Main and trading-test-data call it) gives informed bots the fair value and
  `sector:` universes the sectors, logs every client bot change in `simEvents`, and registers the scenario actions
  `addClientBot`, `setClientBotParams`, `pauseClientBots`, `resumeClientBots`, `submitClientAlgo` and
  `setFlowParams`. A run's revert removes the bots it added and puts back the settings it changed. It defines the
  scenarios `client-liquidation`, `pension-programme` and `informed-client-news` (see the
  [exchange-sim README](../exchange-sim/README.md#scenarios)).

## Permissions

Each OMS table and `positionPrices` has a Vuu permission function (`omsPermissionFunction`). `baskets`,
`basketLines` and `basketLinePrices` use `basketsPermissionFunction`: a draft only for its owner.

- It builds a `PermissionFilter("account", visibleAccounts)` per viewport from the logged-in user (`name` +
  `authorizations`).
- Users who can see everything get no row filter.
- Edit-session copies inherit the filter.
- RPCs re-check access per request.

| role (client roles of the trading server's keycloak client, `trader-trading-server` in this repo's stack) | effect |
| --- | --- |
| `trading-view` | See your own accounts (`accounts.owner == username`). |
| `trading-execute` | See your own accounts and create/amend/cancel orders for any visible account. Required to trade. |
| `trading-supervisor` | See every account on the desks where you own accounts, or all desks if you own none. Combine with `trading-execute` to act on them. |

No `trading-*` role:

- With `oms.permissionMode="auto"` (default; permissive dev auth grants no roles):
  - account owners see and trade their own accounts;
  - any other user sees and trades everything.
- With `strict`: the user sees nothing and cannot trade.

The portal stack (`bun run start:all`) runs the trading server with `strict`
(`apps/portal-config/application.trading.conf`); see docs/portal-integration.md "Users and roles".

## Config

Set in `application.conf` as `oms.<key>`, or with the env var `OMS_<UPPER_SNAKE>` (env wins). For example
`OMS_FLOW_RATE=0` turns the flow off.

| key | default | |
| --- | --- | --- |
| `seed` | 7 | Background flow RNG seed. |
| `flowRate` | 2 | Background orders/s, total. 0 disables the flow. |
| `flowAccounts` | `""` | Comma-separated accounts for the flow. Empty means all enabled accounts. |
| `flowNotionalUsd` | 25000 | Target notional of a flow order. |
| `flowMaxWorking` | 40 | Maximum working flow orders. |
| `flowCancelRate` | 0.25 | Chance a flow tick amends or cancels instead of adding. |
| `flowStepMs` | 100 | Flow timer interval. |
| `collarPct` | 0.1 | Limit price collar vs reference. |
| `markIntervalMs` | 500 | Position mark timer. 0 disables it. |
| `pnlHistoryIntervalMs` | 10000 | P&L history sample interval (aligned). 0 disables `pnlHistory` / `accountPnlHistory`. |
| `pnlHistoryLength` | 180 | Samples kept per position / account (30 min at the default interval). |
| `restrictedRics` | `""` | Comma-separated restricted list. |
| `permissionMode` | `auto` | `auto` or `strict` (see above). |
| `gatewayLatencyMs` | 0 | Simulated one-way OMS↔exchange latency. More than 0 makes `PENDING_*` states visible. |
| `algoSliceMs` | 250 | Algo timer: how often TWAP / VWAP / POV orders are re-sliced. |
| `clientAccounts` | 5 | Accounts of the Sim clients desk (`CLIENT-01…`). 0 = none. |
| `clientBots` | `""` | Client bots started with the OMS, `persona:count` comma separated. |
| `limits` | `""` | Limits on the Firm, desks or accounts, `ENTITY:METRIC[:RIC]=value` comma separated, e.g. `FIRM:DAILY_LOSS=3000000`. |
| `limitTemplates` | `""` | Limit templates to start with, `NAME:METRIC=value` comma separated, e.g. `Prop trader:ORDER_QTY=20000`. |
| `limitsEscalateTo` | `"sam"` | Who unacknowledged breaches escalate to, and the default approver of a temporary increase. |

### Persistence

`persistence.<key>` / `PERSISTENCE_<KEY>` / `TRADER_PERSISTENCE_<KEY>` (`store` = `memory` (default) | `file` |
`sqlite`, `dir`, `fsync`, `snapshotIntervalMs`, `snapshotEveryEntries`, `reset`, `cancelOrphans`). With a durable
store, `Main` recovers the exchange and OMS state before the tables attach, journals every change, and snapshots
periodically and on shutdown. `createTradingPersistence` (`@heswell/oms/persistence`) wires it for other servers
(the `start:all` trading server). See [docs/persistence.md](../../docs/persistence.md).

## Not done / deferred

- **DAY expiry at close.** With a configured exchange-sim trading session (`sessionOpen` / `sessionClose`, or
  `sessionDayMs` for a fast simulated day; see the exchange-sim README), the exchange expires working DAY orders at
  its close and the OMS records the `EXPIRED` reports. New orders are rejected with `MARKET_CLOSED` while closed.
  - By default no session is configured and the market is always open.
  - `oms.engine.endOfDay()` still expires working DAY orders on demand: it cancels them at the exchange and records
    them as `EXPIRED`.
  - IOC / FOK / unfilled market orders expire through exchange `EXPIRED` reports.
- **Account limit editing.** The `accounts` table is read-only seed data. There is no RPC for it.

## Notes for the UI

- **Ticket.**
  - Call `createOrder` from any OMS viewport, ideally with your own `clOrdId` for idempotency.
  - Show `parseRpcError(errorMessage)`.
  - A rejected order also appears in the blotter as `REJECTED` with `rejectReason` and `text`.
- **Blotter actions.**
  - Enable amend/cancel only for `NEW` / `PARTIALLY_FILLED` / `REPLACED` rows.
  - Disable them while `PENDING_*` (the server returns `ORDER_PENDING`).
  - Inline edit is possible through the edit session (quantity / price / stopPrice only), or simply call `amendOrder`.
- **Statuses.** With latency 0 a request completes inside the RPC, so `PENDING_*` is rarely seen. Test with
  `OMS_GATEWAY_LATENCY_MS=200`.
- **Rows.**
  - Fills link to orders by `orderId`.
  - Positions are keyed by `account|ric`; use `positionPrices` for a live price column.
- **Users.** The blotter is already filtered server-side. Supervisors see more accounts.

## Tests

`bun test` in this package runs 94 tests:

| file | tests | covers |
| --- | --- | --- |
| orderState | 13 | State machine |
| positionMath | 6 | Position and P&L math |
| risk | 8 | Pre-trade risk |
| access | 4 | Permissions |
| config | 3 | Config |
| engine | 22 | Lifecycle, partial fills, amend/cancel races, IOC/FOK/market, end of day, positions. Uses a real exchange-sim with a manual clock and scheduler. |
| flow | 3 | Deterministic background flow |
| notifications | 5 | `OmsNotifier`: one reject row, one stop-triggered toast, risk warn / breach / hysteresis, unknown accounts, `engine.observe`. |
| stops | 9 | Stop orders against a real exchange-sim: wait and trigger (STOP → MARKET, STOP_LIMIT → LIMIT), entry rejects, amend / cancel while waiting, a rejected child, DAY expiry at end of day / close, restart, cascades. |
| OmsModule | 23 | Over WebSocket against a real `VuuServer` with EXCHANGE + OMS: RPC → fill → rows, the join, amend/cancel, rejects, permission filtering, the edit session (amend / cancel, stale rows, edit validation, hidden rows and other sessions, strict mode), a limit setup session saved as a change set and approved, a limit template imported and edited, a reject reaching the owner's `notifications` with `topic=orders`. |
| limitTemplates | 11 | `oms.limitTemplates`, comparing a template with an entity's limits, creating, copying, editing and importing templates (supervisor only, all or nothing), where a template is used (recorded on approval, compared again as limits change), persisted with the OMS state. |
| limitSetup | 12 | Limit setup rows, saving a session as a change set (reason, supervisor, locks, validation), approval by another supervisor (edits, new and removed limits, some changes only), reject and withdraw, persisted with the OMS state. |
| session | 3 | Exchange trading session: DAY expiry at the close, `MARKET_CLOSED`, `endOfDay`. |
| persistence | 16 | Restart from memory / file stores (graceful and crash), fill replay from exec reports, idempotence, reconcile (lost requests, orphans), DAY expiry while down, session / admin state, compaction, `kill -9` of a child process, config, reset. See [docs/persistence.md](../../docs/persistence.md#tests). |
| persistenceServer | 1 | A real `VuuServer` on a file store: order and partial fill over WebSocket, stop, a new server recovers the rows, and the order then fills. |
