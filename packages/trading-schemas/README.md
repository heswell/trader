# @heswell/trading-schemas

Single source of truth for the trading system's Vuu tables, domain enums, RPC
contracts and shared validation. Used by `exchange-sim`, `oms` (server),
`trading-ui` and `trading-test-data` (client/local).

```ts
// UI / local test data – no server dependency
import { prices, toTableSchema, RpcName, tradingRpcRequest } from "@heswell/trading-schemas";
// Server modules – builds @heswell/vuu-server TableDefs
import { createExchangeTableDefs, toServerJoinFactory } from "@heswell/trading-schemas/server";
```

## Defining tables once

Tables are plain data (`defineTable`), from which both shapes are derived:

| Consumer | Adapter | Output |
|---|---|---|
| vuu-ui / local data sources | `toTableSchema(def)`, `getTradingSchemas()` | `TableSchema` (as in `TABLE_META_RESP`) |
| vuu-server modules | `toServerTableDef(def)`, `createExchangeTableDefs()`, `createOmsTableDefs()` | `TableDef` (fresh instance per module) |
| vuu-server joins | `toServerJoinFactory(join, {permissionFunction?})` | factory for `ModuleFactory.addJoinTable` |

Row helpers: `RowOf<typeof prices>` (object row type), `toRowArray(def, partial)`
(positional row, missing columns default to `0`/`""`/`false`),
`fromRowArray`, `columnIndices`. Key helpers: `depthKey`, `positionKey`.

```ts
const ex = createExchangeTableDefs();
ModuleFactory.withNameSpace(EXCHANGE_MODULE)
  .addTable(ex.prices, (t) => new PricesProvider(t))
  .addJoinTable(toServerJoinFactory(instrumentPrices), serviceFactory)
  .asModule();
```

## Tables

### `EXCHANGE` module (exchange-sim)

| Table | Key | Columns |
|---|---|---|
| `instruments` | `ric` | description, isin?, currency, exchange (MIC), sector?, instrumentType (EQUITY \| FUTURE \| INDEX \| CONTINUATION \| OPTION), underlying? (a future's or option's stock or index), contract? (the contract a continuation such as AZNc1 points at), putCall?, strike?, liquid? (options: has a book), expiry?, settlementPrice? (expired futures), contractMultiplier, tickSize, tickBands?, lotSize, priceDecimals, refPrice, simulated |
| `prices` | `ric` | bid, ask, bidSize, askSize, last, lastSize, open, high, low, close (prev), volume, turnover, vwap, change, changePct, phase (`TradingPhase`), seq, timestamp |
| `depth` | `id` = `ric\|side\|level` | ric, side, level (0 = best), price, size, cumSize, orderCount, ownSize?, seq |
| `trades` | `tradeId` | ric, price, size, aggressorSide, timestamp, seq |
| `bars` | `id` = `ric\|interval\|start` (`barKey`) | ric, interval (`1s`, `1m`, ...; `parseBarInterval`), start, end, open, high, low, close, volume, turnover, vwap, trades, closed, backfilled |
| `optionAnalytics` | `ric` | underlying, forward, theo, modelVol, impliedVol (from the mid), baseVol (impliedVol / √timeScale), delta, gamma, vega (per vol point), theta (per day), timestamp |
| `basketDefinitions` | `basketId` | name, currency, exchange, constituentCount, weightSource, liveBooks |
| `basketConstituents` | `basketId\|ric` | basketId, ric, weight (0..1, a definition's weights sum to 1), rank |
| `bookSamples` | `id` = `ric\|time` (`bookSampleKey`) | ric, time, bid, ask, mid, spreadBps, bidSize, askSize, bidDepth, askDepth (top 5), imbalance, bidPx0..4, bidSz0..4, askPx0..4, askSz0..4 |

### `OMS` module

| Table | Key | Columns |
|---|---|---|
| `accounts` | `account` | name, desk, owner, currency, maxOrderQty, maxOrderNotional, maxPositionNotional, maxDeltaUsd (net delta per underlying), enabled |
| `parentOrders` | `orderId` | clOrdId?, trader, *order columns*, version, notional, arrivalPrice, slippageBps, timeToFirstFill, timeToComplete, strategy, algoStart, algoEnd, participationPct, targetQty, basketId |
| `childOrders` | `childOrderId` | parentOrderId, exchangeOrderId?, *order columns* |
| `fills` | `execId` | orderId (parent), childOrderId, tradeId, account, trader, ric, side, quantity, price, notional (includes contractMultiplier), currency, liquidity (ADDED \| REMOVED \| AUCTION \| SETTLEMENT), timestamp |
| `positions` | `id` = `account\|ric` | account, ric, quantity (net), boughtQty, soldQty, avgCost, markPx, marketValue, realizedPnl, unrealizedPnl, totalPnl (value and P&L include contractMultiplier), currency, exchange, sector, instrumentType, underlying, marketValueUsd, totalPnlUsd, delta (shares equivalent), deltaUsd, gamma, vegaUsd (per vol point), lastUpdate |
| `pnlHistory` | `id` = `account\|ric\|time` (`pnlHistoryKey`) | account, ric, time, quantity, avgCost, markPx, marketValue, realizedPnl, unrealizedPnl, totalPnl, grossExposure, netExposure, totalPnlUsd, marketValueUsd, currency |
| `accountPnlHistory` | `id` = `account\|time` (`accountPnlHistoryKey`) | account, time, positions, realizedPnl, unrealizedPnl, totalPnl, grossExposure, netExposure (USD) |
| `baskets` | `basketId` | name, definitionId, owner, account, side, notional (USD), strategy, endTime, status (`BasketStatus`), currency, lineCount, leftOutCount, changedCount, weightPct, valueUsd, cashUsd, checkState (`BasketCheckState`), checkText, sentBy, sentAt, sentValueUsd, filledValueUsd, filledPct, targetPct, slippageBps, pendingCount, workingCount, filledCount, rejectedCount, finishedCount, created, lastUpdate |
| `basketLines` | `key` = `basketId\|ric` (`basketLineKey`) | basketId, ric, owner, account, status, side (the basket's), indexWeightPct, weightPct, leftOut, added, edited, quantity, price (the sizing price), valueUsd, lotSize, strategy (empty = the basket's), checkState, checkText, maxQty, capQty (the line's cap, 0 = none), lineStatus (PENDING, NOT_SENT or the order's OrdStatus), orderId, attempt, filledQty, avgPx, arrivalPrice, targetQty, slippageBps, text, lastUpdate |

Chart data semantics: [docs/charting-data.md](../../docs/charting-data.md).

*Order columns*: ric, side, ordType, timeInForce, quantity, price, stopPrice?,
status, cumQty, leavesQty, avgPx, lastQty, lastPx, account, currency,
rejectReason?, text?, created, lastUpdate.

`?` = optional: providers may leave the type default.

### Joins

| Join | Module | Definition |
|---|---|---|
| `instrumentPrices` | EXCHANGE | instruments ⟕ prices on ric (instrument grid) |
| `positionPrices` | OMS | positions ⟕ prices on ric, adds bid/ask/last/change/changePct/phase (live P&L). Cross-module: EXCHANGE must be registered first in the same VuuServer. |
| `basketLinePrices` | OMS | basketLines ⟕ prices on ric, adds bid/ask/last/close/change/changePct/phase (the basket weights grid). Edits on it write `basketLines`. |

### Visual links (child → parent)

depth.ric, trades.ric, bars.ric, bookSamples.ric → prices / instrumentPrices; childOrders.parentOrderId →
parentOrders.orderId; fills.orderId → parentOrders, fills.childOrderId →
childOrders; parentOrders.account, positions.account, pnlHistory.account, accountPnlHistory.account →
accounts.

## Enums

Values are the strings stored in table columns and sent in RPC params.

| Enum | Values |
|---|---|
| `Side` | BUY, SELL |
| `OrdType` | MARKET, LIMIT, STOP, STOP_LIMIT (stops are held by the OMS; the exchange takes MARKET / LIMIT only) |
| `TimeInForce` | DAY, GTC, IOC, FOK |
| `OrdStatus` | PENDING_NEW, NEW, PARTIALLY_FILLED, FILLED, PENDING_CANCEL, CANCELLED, PENDING_REPLACE, REPLACED, REJECTED, EXPIRED |
| `ExecType` | PENDING_NEW, NEW, TRADE, PENDING_CANCEL, CANCELLED, PENDING_REPLACE, REPLACED, REJECTED, EXPIRED |
| `TradingPhase` | CLOSED, PRE_OPEN, OPENING_AUCTION, CONTINUOUS, CLOSING_AUCTION, POST_CLOSE, HALTED |
| `Liquidity` | ADDED, REMOVED, AUCTION, SETTLEMENT |
| `InstrumentType` | EQUITY, FUTURE, INDEX, CONTINUATION, OPTION |
| `PutCall` | CALL, PUT |
| `BotType` | MARKET_MAKER, TAKER, ALL |
| `RejectReason` | INVALID_REQUEST, UNKNOWN_INSTRUMENT, UNKNOWN_ACCOUNT, ACCOUNT_DISABLED, UNKNOWN_ORDER, DUPLICATE_CLORDID, UNSUPPORTED_ORD_TYPE, UNSUPPORTED_TIF, MISSING_PRICE, MISSING_STOP_PRICE, INVALID_STOP_PRICE, INVALID_PRICE, INVALID_TICK_SIZE, INVALID_QUANTITY, INVALID_LOT_SIZE, EXCEEDS_MAX_QUANTITY, EXCEEDS_MAX_NOTIONAL, PRICE_OUTSIDE_COLLAR, RESTRICTED_INSTRUMENT, INSTRUMENT_HALTED, MARKET_CLOSED, NO_LIQUIDITY, FOK_NOT_FILLABLE, TOO_LATE_TO_AMEND, TOO_LATE_TO_CANCEL, ORDER_PENDING, PERMISSION_DENIED, INTERNAL_ERROR |

## Option math

`black76(inputs)` prices a European option on a forward and returns price, delta, gamma, vega (per 1.00 of vol) and theta (per year); Greeks are with respect to the forward. `black76Price`, `impliedVol(price, inputs)` (Newton, falling back to bisection; undefined outside the no-arbitrage bounds), `intrinsicValue`, `normCdf` and `normPdf` complete it. The exchange simulator, the OMS and the UI share these functions. `collarWidth(instrument, ref, collarPct)` / `isOutsideCollar` give the limit price collar: `ref` × collarPct, and for an option at least `OPTION_COLLAR_PCT` (50%) of the reference and `OPTION_COLLAR_TICKS` (10) ticks.

## Order status transitions

`ORDER_STATUS_TRANSITIONS` (+ `canTransition`, `assertTransition`,
`isTerminalStatus`, `isWorkingStatus`, `canAmend`, `canCancel`):

```
PENDING_NEW      -> NEW | REJECTED
NEW              -> PARTIALLY_FILLED | FILLED | PENDING_CANCEL | PENDING_REPLACE | CANCELLED | EXPIRED
PARTIALLY_FILLED -> PARTIALLY_FILLED | FILLED | PENDING_CANCEL | PENDING_REPLACE | CANCELLED | EXPIRED
REPLACED         -> (same as PARTIALLY_FILLED)
PENDING_CANCEL   -> CANCELLED | NEW | PARTIALLY_FILLED | REPLACED | FILLED | EXPIRED
PENDING_REPLACE  -> REPLACED | NEW | PARTIALLY_FILLED | FILLED | CANCELLED | EXPIRED
FILLED, CANCELLED, REJECTED, EXPIRED: terminal
```

Orders are always acked (NEW) before fills; IOC/FOK remainders and DAY orders
at close are EXPIRED; a cancel/replace reject returns to the working status
(`workingStatusFor(cumQty, amended)`); REPLACED is a working status (amended,
no fills).

## RPCs

Sent as `RPC_REQUEST` with `VIEWPORT_CONTEXT` (any viewport on a table of the
target module); registered server-side via `DefaultRpcHandler.registerRpc`.
Params are flat. Success → `SUCCESS_RESULT { data }`; failure → `ERROR_RESULT`
with `errorMessage = "<RejectReason>: <text>"` (`rpcError` / `parseRpcError`).

| RPC | Module | Params | `data` |
|---|---|---|---|
| `createOrder` | OMS | `account, ric, side, ordType, quantity, price?, timeInForce? (=DAY), clOrdId?, stopPrice?` | `{ orderId, clOrdId?, status }` |
| `amendOrder` | OMS | `orderId, quantity?, price?, stopPrice?` (≥1 required; quantity is new total) | `{ orderId, status }` |
| `cancelOrder` | OMS | `orderId` | `{ orderId, status }` |
| `cancelAll` | OMS | `account?, ric?, side?` (ANDed) | `{ orderIds }` |
| `setVolatility` | EXCHANGE | `ric?, volatility` (annualised, 0–10) | `{ rics }` |
| `haltInstrument` | EXCHANGE | `ric, reason?` | `{ rics }` |
| `resumeInstrument` | EXCHANGE | `ric, auction?` | `{ rics }` |
| `setBotRate` | EXCHANGE | `ric?, bot? (=ALL), rate` (events/s, 0 pauses) | `{ rics }` |
| `setMarketPhase` | EXCHANGE | `phase` (`PRE_OPEN` \| `CONTINUOUS` \| `CLOSED`); forced until the next scheduled session change, `CLOSED` expires DAY orders | `{ rics }` |

```ts
// client
dataSource.rpcRequest?.(tradingRpcRequest(RpcName.CancelOrder, { orderId }, vpId));

// server
rpcHandler.registerRpc(RpcName.CreateOrder, ({ namedParams }) => {
  const parsed = validateRpcParams(RpcName.CreateOrder, namedParams);
  if (!parsed.ok) return rpcError(RejectReason.InvalidRequest, parsed.errors.join("; "));
  const reject = validateOrder(parsed.value, instrument, phase);
  if (reject) return rpcError(reject.reason, reject.text);
  return rpcSuccess(RpcName.CreateOrder, { orderId, status: OrdStatus.PendingNew });
});
```

### Validation

- `validateRpcParams(name, params)` – structural: types, enums, required fields,
  unknown keys rejected, numeric strings coerced. Built on a tiny combinator
  validator (`object`, `string`, `number`, `boolean`, `oneOf`, `optional`).
- `validateOrder(order, instrument, phase?)`, `validateAmend(...)`,
  `validateQuantity`, `validatePrice` – business rules shared by order ticket
  and OMS; return `{ reason, text }` or `undefined`.

### Tick / lot utilities

`TickSchedule = number | TickBand[]` (bands from `instruments.tickBands`,
e.g. `"0:0.001;1:0.005;10:0.01"`). `tickScheduleOf(instrument)`,
`tickSizeAt`, `isOnTick`, `roundToTick(price, schedule, "nearest"|"up"|"down")`,
`stepTicks(price, schedule, n)` (band-aware, for ladders and nudge buttons),
`ticksBetween`, `decimalsOf`, `isValidLot`, `roundToLot`.
