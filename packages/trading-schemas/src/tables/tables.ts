import { LIMIT_TREE_METRICS } from "../domain/limitTree";
import {
  type ColumnDefinition,
  defineJoin,
  defineTable,
  type RowOf,
} from "./tableDefinition";

/** Vuu module (namespace) of the exchange simulator: reference + market data. */
export const EXCHANGE_MODULE = "EXCHANGE";
/** Vuu module of the order management system: orders, fills, positions. */
export const OMS_MODULE = "OMS";

export type TradingModule = typeof EXCHANGE_MODULE | typeof OMS_MODULE;

// ---------------------------------------------------------------- EXCHANGE

export const instruments = defineTable({
  module: EXCHANGE_MODULE,
  name: "instruments",
  keyField: "ric",
  description: "Instrument static / reference data.",
  joinFields: ["ric"],
  columns: [
    { name: "ric", dataType: "string" },
    { name: "description", dataType: "string" },
    { name: "isin", dataType: "string", optional: true },
    { name: "currency", dataType: "string" },
    { name: "exchange", dataType: "string", description: "MIC, e.g. XLON" },
    {
      name: "sector",
      dataType: "string",
      optional: true,
      description: "GICS sector, e.g. Financials.",
    },
    {
      name: "sharesOutstanding",
      dataType: "long",
      optional: true,
      description: "Equities: shares in issue (simulated). Null otherwise.",
    },
    {
      name: "eps",
      dataType: "double",
      optional: true,
      description:
        "Equities: trailing 12-month earnings per share in the price currency (pence for GBX); negative for a loss (simulated).",
    },
    {
      name: "bookValuePerShare",
      dataType: "double",
      optional: true,
      description:
        "Equities: book value per share in the price currency (simulated).",
    },
    {
      name: "dividendPerShare",
      dataType: "double",
      optional: true,
      description:
        "Equities: trailing 12-month dividend per share in the price currency (simulated).",
    },
    {
      name: "roe",
      dataType: "double",
      optional: true,
      description:
        "Equities: return on equity, % (eps / bookValuePerShare; simulated).",
    },
    {
      name: "instrumentType",
      dataType: "string",
      description:
        "InstrumentType: EQUITY | FUTURE | INDEX | CONTINUATION | OPTION.",
    },
    {
      name: "underlying",
      dataType: "string",
      optional: true,
      description:
        "Futures, continuations and options: ric of the underlying instrument (an equity or an index).",
    },
    {
      name: "contract",
      dataType: "string",
      optional: true,
      description:
        "Continuation (AZNc1): ric of the contract it points at, repointed at each roll.",
    },
    {
      name: "putCall",
      dataType: "string",
      optional: true,
      description: "Options: PutCall, CALL | PUT.",
    },
    {
      name: "strike",
      dataType: "double",
      optional: true,
      description: "Options: strike, in the price currency.",
    },
    {
      name: "liquid",
      dataType: "boolean",
      optional: true,
      description:
        "Options: true if the strike has an order book; false = quote-only (model prices, no orders).",
    },
    {
      name: "expiry",
      dataType: "epochtimestamp",
      optional: true,
      description: "Futures and options: last trading time.",
    },
    {
      name: "settlementPrice",
      dataType: "double",
      optional: true,
      description:
        "Futures: final settlement price once expired (0 while trading).",
    },
    {
      name: "contractMultiplier",
      dataType: "double",
      description:
        "Value of one unit of quantity per unit of price (1 for equities). Notional = quantity x price x contractMultiplier.",
    },
    { name: "tickSize", dataType: "double" },
    {
      name: "tickBands",
      dataType: "string",
      optional: true,
      description:
        "Optional price-banded ticks 'from:tick;...' (see parseTickBands). Overrides tickSize.",
    },
    { name: "lotSize", dataType: "int" },
    { name: "priceDecimals", dataType: "int" },
    {
      name: "refPrice",
      dataType: "double",
      description: "Reference price used to seed the simulator / price bands.",
    },
    {
      name: "simulated",
      dataType: "boolean",
      description: "True if backed by a live order book in exchange-sim.",
    },
  ],
});

export const prices = defineTable({
  module: EXCHANGE_MODULE,
  name: "prices",
  keyField: "ric",
  description: "Top of book + session statistics, one row per instrument.",
  joinFields: ["ric"],
  columns: [
    { name: "ric", dataType: "string" },
    { name: "bid", dataType: "double" },
    { name: "ask", dataType: "double" },
    { name: "bidSize", dataType: "long" },
    { name: "askSize", dataType: "long" },
    { name: "last", dataType: "double" },
    { name: "lastSize", dataType: "long" },
    { name: "open", dataType: "double" },
    { name: "high", dataType: "double" },
    { name: "low", dataType: "double" },
    { name: "close", dataType: "double", description: "Previous close." },
    { name: "volume", dataType: "long" },
    { name: "turnover", dataType: "double" },
    { name: "vwap", dataType: "double" },
    { name: "change", dataType: "double", description: "last - close" },
    { name: "changePct", dataType: "double", description: "100*change/close" },
    {
      name: "marketCapUsd",
      dataType: "double",
      optional: true,
      description:
        "Equities: sharesOutstanding x px in USD, px = last once traded, else close. Null otherwise.",
    },
    {
      name: "pe",
      dataType: "double",
      optional: true,
      description: "Equities: px / eps. Null for a loss (eps <= 0).",
    },
    {
      name: "pb",
      dataType: "double",
      optional: true,
      description: "Equities: px / bookValuePerShare.",
    },
    {
      name: "dividendYield",
      dataType: "double",
      optional: true,
      description: "Equities: 100 x dividendPerShare / px, %.",
    },
    { name: "phase", dataType: "string", description: "TradingPhase" },
    { name: "seq", dataType: "long", description: "Book sequence number." },
    { name: "timestamp", dataType: "epochtimestamp" },
  ],
});

export const depth = defineTable({
  module: EXCHANGE_MODULE,
  name: "depth",
  keyField: "id",
  description:
    "Aggregated order book levels; key 'ric|side|level' (see depthKey). Level 0 is best.",
  columns: [
    { name: "id", dataType: "string" },
    { name: "ric", dataType: "string" },
    { name: "side", dataType: "string", description: "Side" },
    { name: "level", dataType: "int" },
    { name: "price", dataType: "double" },
    { name: "size", dataType: "long" },
    {
      name: "cumSize",
      dataType: "long",
      description: "Cumulative size to this level.",
    },
    { name: "orderCount", dataType: "int" },
    {
      name: "ownSize",
      dataType: "long",
      optional: true,
      description: "Size of the viewing user's working orders at this price.",
    },
    { name: "seq", dataType: "long" },
  ],
  links: [
    { fromColumn: "ric", toTable: "prices", toColumn: "ric" },
    { fromColumn: "ric", toTable: "instrumentPrices", toColumn: "ric" },
  ],
});

export const trades = defineTable({
  module: EXCHANGE_MODULE,
  name: "trades",
  keyField: "tradeId",
  description: "Public time & sales tape (ring buffered).",
  columns: [
    { name: "tradeId", dataType: "string" },
    { name: "ric", dataType: "string" },
    { name: "price", dataType: "double" },
    { name: "size", dataType: "long" },
    { name: "aggressorSide", dataType: "string", description: "Side" },
    { name: "timestamp", dataType: "epochtimestamp" },
    { name: "seq", dataType: "long" },
  ],
  links: [
    { fromColumn: "ric", toTable: "prices", toColumn: "ric" },
    { fromColumn: "ric", toTable: "instrumentPrices", toColumn: "ric" },
  ],
});

export const bookOrders = defineTable({
  module: EXCHANGE_MODULE,
  name: "bookOrders",
  keyField: "orderId",
  description:
    "Order-by-order (L3) book: one row per resting order, anonymous. Sort by side, price, then priority, for queue order.",
  columns: [
    {
      name: "orderId",
      dataType: "string",
      description:
        "Exchange order id (matches childOrders.exchangeOrderId for OMS orders).",
    },
    { name: "ric", dataType: "string" },
    { name: "side", dataType: "string", description: "Side" },
    { name: "price", dataType: "double" },
    { name: "size", dataType: "long", description: "Open (resting) size." },
    {
      name: "entryTime",
      dataType: "epochtimestamp",
      description:
        "Time the order took its place in the queue (reset when an amend loses priority).",
    },
    {
      name: "seq",
      dataType: "long",
      description: "bookEvents seq of the order's last change.",
    },
    {
      name: "priority",
      dataType: "long",
      description:
        "Queue order at its price: lower is nearer the front. Assigned when the order joins the back of the queue (new, or an amend that lost priority).",
    },
  ],
  links: [
    { fromColumn: "ric", toTable: "prices", toColumn: "ric" },
    { fromColumn: "ric", toTable: "instrumentPrices", toColumn: "ric" },
  ],
});

export const bookEvents = defineTable({
  module: EXCHANGE_MODULE,
  name: "bookEvents",
  keyField: "id",
  description:
    "Order-by-order (L3) event tape, ring buffered; key 'ric|seq' (see bookEventKey). Empty unless exchangeSim.bookEvents is on.",
  columns: [
    { name: "id", dataType: "string" },
    { name: "ric", dataType: "string" },
    {
      name: "seq",
      dataType: "long",
      description: "Per-instrument event sequence: gap-free, starts at 1.",
    },
    { name: "type", dataType: "string", description: "BookEventType" },
    { name: "orderId", dataType: "string" },
    {
      name: "side",
      dataType: "string",
      description: "Side of the resting order; empty for RESET.",
    },
    { name: "price", dataType: "double" },
    {
      name: "size",
      dataType: "long",
      description:
        "ADD: shown size. EXECUTE: traded size. REDUCE / DELETE: size removed. RESET: 0.",
    },
    {
      name: "leaves",
      dataType: "long",
      description: "Open size left after the event (0 = gone from the book).",
    },
    {
      name: "tradeId",
      dataType: "string",
      optional: true,
      description: "EXECUTE only: the trades table row.",
    },
    { name: "timestamp", dataType: "epochtimestamp" },
  ],
  links: [
    { fromColumn: "ric", toTable: "prices", toColumn: "ric" },
    { fromColumn: "ric", toTable: "instrumentPrices", toColumn: "ric" },
  ],
});

export const bookStatus = defineTable({
  module: EXCHANGE_MODULE,
  name: "bookStatus",
  keyField: "ric",
  description:
    "Order-by-order (L3) book state per instrument, written in the same flush as bookOrders: the snapshot marker for bookEvents consumers. Empty when exchangeSim.bookOrders is off.",
  columns: [
    { name: "ric", dataType: "string" },
    {
      name: "seq",
      dataType: "long",
      description:
        "The book's last bookEvents seq when its bookOrders rows were written: replay events after it.",
    },
    {
      name: "orders",
      dataType: "long",
      description: "Resting orders (bookOrders rows) for the instrument.",
    },
    {
      name: "resetSeq",
      dataType: "long",
      description:
        "Seq of the last RESET event (the book was replaced); 0 = none.",
    },
  ],
  links: [
    { fromColumn: "ric", toTable: "prices", toColumn: "ric" },
    { fromColumn: "ric", toTable: "instrumentPrices", toColumn: "ric" },
  ],
});

/** Levels per side carried by a `bookSamples` row (bidPx0..4, askSz0..4, ...). */
export const BOOK_SAMPLE_LEVELS = 5;

const levelColumns = <const P extends string>(prefix: P, what: string) =>
  [0, 1, 2, 3, 4].map((level) => ({
    name: `${prefix}${level}` as `${P}${0 | 1 | 2 | 3 | 4}`,
    dataType: "double" as const,
    description: `${what} at level ${level} (0 = best; empty when the book is thinner).`,
  }));

export const bars = defineTable({
  module: EXCHANGE_MODULE,
  name: "bars",
  keyField: "id",
  description:
    "OHLCV bars built from exchange trades; key 'ric|interval|start' (see barKey). The current bar updates in place; closed bars are kept in a rolling window per ric / interval. Intervals are exchange-clock (wall) time.",
  columns: [
    { name: "id", dataType: "string" },
    { name: "ric", dataType: "string" },
    {
      name: "interval",
      dataType: "string",
      description: "Bar interval, e.g. 1s, 10s, 1m (exchangeSim.barIntervals).",
    },
    {
      name: "start",
      dataType: "epochtimestamp",
      description: "Bar open time (inclusive), aligned to the interval.",
    },
    {
      name: "end",
      dataType: "epochtimestamp",
      description: "Bar close time (exclusive): start + interval.",
    },
    { name: "open", dataType: "double" },
    { name: "high", dataType: "double" },
    { name: "low", dataType: "double" },
    { name: "close", dataType: "double" },
    { name: "volume", dataType: "long" },
    { name: "turnover", dataType: "double" },
    { name: "vwap", dataType: "double" },
    { name: "trades", dataType: "int", description: "Number of trades." },
    {
      name: "closed",
      dataType: "boolean",
      description: "False for the bar still being built (updated in place).",
    },
    {
      name: "backfilled",
      dataType: "boolean",
      description:
        "True for synthetic history generated at startup (exchangeSim.barBackfill).",
    },
  ],
  links: [
    { fromColumn: "ric", toTable: "prices", toColumn: "ric" },
    { fromColumn: "ric", toTable: "instrumentPrices", toColumn: "ric" },
  ],
});

export const timeSeriesBuckets = defineTable({
  module: EXCHANGE_MODULE,
  name: "timeSeriesBuckets",
  keyField: "id",
  description:
    "Downsampled time-series windows, one row per subscription, field and M4 bucket; key 'subId|field|bucket' (see timeSeriesBucketKey). A client opens a viewport filtered on its subId and moves its window with the setTimeSeriesWindow RPC (docs/timeseries-downsampling.md).",
  columns: [
    { name: "id", dataType: "string" },
    {
      name: "subId",
      dataType: "string",
      description: "Subscription id chosen by the client.",
    },
    { name: "ric", dataType: "string" },
    { name: "field", dataType: "string", description: "mid or spreadBps." },
    {
      name: "bucket",
      dataType: "epochtimestamp",
      description: "Bucket start, a multiple of width since the epoch.",
    },
    {
      name: "width",
      dataType: "long",
      description: "Bucket width (ms): base interval × 2^k.",
    },
    { name: "count", dataType: "int", description: "Points in the bucket." },
    { name: "firstT", dataType: "epochtimestamp" },
    { name: "first", dataType: "double" },
    { name: "minT", dataType: "epochtimestamp" },
    { name: "min", dataType: "double" },
    { name: "maxT", dataType: "epochtimestamp" },
    { name: "max", dataType: "double" },
    { name: "lastT", dataType: "epochtimestamp" },
    { name: "last", dataType: "double" },
  ],
});

/**
 * Basket definitions: indices a basket can be built from. Reference data,
 * written once at start-up (exchangeSim.basketFile adds or replaces them).
 */
export const basketDefinitions = defineTable({
  module: EXCHANGE_MODULE,
  name: "basketDefinitions",
  keyField: "basketId",
  description:
    "Indices a basket can be built from: the built-in UK 100, US 100 and HK 80 (every equity on the venue, weighted by simulated market value) and any from exchangeSim.basketFile.",
  columns: [
    { name: "basketId", dataType: "string", description: "e.g. UK100." },
    { name: "name", dataType: "string", description: "e.g. UK 100." },
    {
      name: "currency",
      dataType: "string",
      description: "Currency of every constituent.",
    },
    {
      name: "exchange",
      dataType: "string",
      description: "MIC of the constituents.",
    },
    { name: "constituentCount", dataType: "int" },
    {
      name: "weightSource",
      dataType: "string",
      description: "Simulated market value | File.",
    },
    {
      name: "liveBooks",
      dataType: "boolean",
      description:
        "Every constituent always has a live book (named in exchangeSim.basketBooks).",
    },
  ],
});

/** Constituents of each basket definition and their weights. */
export const basketConstituents = defineTable({
  module: EXCHANGE_MODULE,
  name: "basketConstituents",
  keyField: "key",
  description:
    "Constituents of each basket definition, largest weight first; key 'basketId|ric' (see basketConstituentKey).",
  joinFields: ["ric"],
  columns: [
    { name: "key", dataType: "string" },
    { name: "basketId", dataType: "string" },
    { name: "ric", dataType: "string" },
    {
      name: "weight",
      dataType: "double",
      description:
        "Share of the basket's value, 0..1; a definition's weights sum to 1.",
    },
    {
      name: "rank",
      dataType: "int",
      description: "1 for the largest weight.",
    },
  ],
});

export const optionAnalytics = defineTable({
  module: EXCHANGE_MODULE,
  name: "optionAnalytics",
  keyField: "ric",
  description:
    "Model value and Greeks of every listed option (Black-76 on the vol surface), published every exchangeSim.optionAnalyticsIntervalMs. Vols are as priced on the sim's clock: the underlying's volatility scaled by the square root of timeScale.",
  columns: [
    { name: "ric", dataType: "string" },
    { name: "underlying", dataType: "string" },
    {
      name: "forward",
      dataType: "double",
      description:
        "The underlying's fair value (or index level) carried to expiry.",
    },
    {
      name: "theo",
      dataType: "double",
      description: "Model premium at the surface vol.",
    },
    {
      name: "modelVol",
      dataType: "double",
      description: "Surface vol at the strike, as priced (0.25 = 25%).",
    },
    {
      name: "impliedVol",
      dataType: "double",
      description:
        "Vol implied by the mid: the book's for a liquid strike, the theoretical quote's otherwise (null when there is no two-sided price).",
    },
    {
      name: "baseVol",
      dataType: "double",
      description:
        "impliedVol divided by the square root of timeScale: comparable with the underlying's annual volatility.",
    },
    { name: "delta", dataType: "double", description: "dPremium / dForward." },
    { name: "gamma", dataType: "double", description: "dDelta / dForward." },
    {
      name: "vega",
      dataType: "double",
      description: "Premium change per vol point (0.01 of vol).",
    },
    {
      name: "theta",
      dataType: "double",
      description: "Premium change per calendar day (negative as time passes).",
    },
    { name: "timestamp", dataType: "epochtimestamp" },
  ],
  links: [
    { fromColumn: "ric", toTable: "instruments", toColumn: "ric" },
    { fromColumn: "ric", toTable: "prices", toColumn: "ric" },
  ],
});

export const bookSamples = defineTable({
  module: EXCHANGE_MODULE,
  name: "bookSamples",
  keyField: "id",
  description:
    "Periodic order book samples per instrument (rolling window); key 'ric|time' (see bookSampleKey). For depth heatmaps and spread / imbalance charts.",
  columns: [
    { name: "id", dataType: "string" },
    { name: "ric", dataType: "string" },
    {
      name: "time",
      dataType: "epochtimestamp",
      description: "Sample time, aligned to exchangeSim.bookSampleIntervalMs.",
    },
    { name: "bid", dataType: "double" },
    { name: "ask", dataType: "double" },
    { name: "mid", dataType: "double" },
    {
      name: "spreadBps",
      dataType: "double",
      description: "10000 * (ask - bid) / mid.",
    },
    { name: "bidSize", dataType: "long", description: "Size at the best bid." },
    { name: "askSize", dataType: "long", description: "Size at the best ask." },
    {
      name: "bidDepth",
      dataType: "long",
      description: "Cumulative bid size of the top 5 levels.",
    },
    {
      name: "askDepth",
      dataType: "long",
      description: "Cumulative ask size of the top 5 levels.",
    },
    {
      name: "imbalance",
      dataType: "double",
      description:
        "(bidDepth - askDepth) / (bidDepth + askDepth), in [-1, 1]; > 0 = bid heavy.",
    },
    ...levelColumns("bidPx", "Bid price"),
    ...levelColumns("bidSz", "Bid size"),
    ...levelColumns("askPx", "Ask price"),
    ...levelColumns("askSz", "Ask size"),
  ],
  links: [
    { fromColumn: "ric", toTable: "prices", toColumn: "ric" },
    { fromColumn: "ric", toTable: "instrumentPrices", toColumn: "ric" },
  ],
});

// ---------------------------------------------------------------- EXCHANGE: simulator admin
// Visible only with the sim-admin role (see docs/simulator-bots.md).

const ricLinks = [
  { fromColumn: "ric", toTable: "prices", toColumn: "ric" },
  { fromColumn: "ric", toTable: "instrumentPrices", toColumn: "ric" },
] as const;

export const simBooks = defineTable({
  module: EXCHANGE_MODULE,
  name: "simBooks",
  keyField: "ric",
  description:
    "Simulator state per simulated instrument: hidden fair value, model settings, bot rates and maker inventory (sim-admin only).",
  columns: [
    { name: "ric", dataType: "string" },
    { name: "phase", dataType: "string", description: "TradingPhase" },
    { name: "haltReason", dataType: "string" },
    {
      name: "fair",
      dataType: "double",
      description: "Hidden fair value of the price model.",
    },
    {
      name: "walk",
      dataType: "double",
      description: "Fair value without transient impact (the random walk).",
    },
    {
      name: "impactOffsetBps",
      dataType: "double",
      description:
        "Transient impact: fair over walk, bps. Fades with impactHalfLifeSec.",
    },
    {
      name: "impactTodayBps",
      dataType: "double",
      description:
        "Permanent move from aggressive flow since the session close, bps.",
    },
    {
      name: "impactK",
      dataType: "double",
      description:
        "Impact per $100k of aggressive notional at 30% volatility, bps (0 = off).",
    },
    {
      name: "driftBpsPerHour",
      dataType: "double",
      description: "Trend of the walk, bps per hour of model time (0 = none).",
    },
    { name: "bandLow", dataType: "double", description: "Lower price band." },
    { name: "bandHigh", dataType: "double", description: "Upper price band." },
    { name: "mid", dataType: "double", optional: true },
    {
      name: "gapBps",
      dataType: "double",
      optional: true,
      description: "10000 * (mid - fair) / fair.",
    },
    { name: "spreadBps", dataType: "double", optional: true },
    {
      name: "volatility",
      dataType: "double",
      description: "Annualised volatility of the price model.",
    },
    {
      name: "realisedVolatility",
      dataType: "double",
      description:
        "Annualised volatility of mid over the last ~30s (comparable with volatility).",
    },
    {
      name: "mmRate",
      dataType: "double",
      description: "Market maker churn, events/s for the instrument.",
    },
    {
      name: "takerRate",
      dataType: "double",
      description: "Taker orders/s for the instrument, before activity.",
    },
    {
      name: "activity",
      dataType: "double",
      description: "Intraday activity multiplier applied to takerRate.",
    },
    {
      name: "imbalance",
      dataType: "double",
      description: "Signed aggressor volume share over ~10s, -1 .. +1.",
    },
    {
      name: "mmInventory",
      dataType: "long",
      description: "Net position of the instrument's market makers.",
    },
    { name: "bots", dataType: "int", description: "Bots on the instrument." },
    { name: "tradeCount", dataType: "long" },
    { name: "volume", dataType: "long" },
    { name: "updated", dataType: "epochtimestamp" },
  ],
  links: ricLinks,
});

export const bots = defineTable({
  module: EXCHANGE_MODULE,
  name: "bots",
  keyField: "botId",
  description:
    "One row per simulator bot: ledger, P&L, resting orders and rates (sim-admin only).",
  columns: [
    { name: "botId", dataType: "string", description: "<ric>/<localId>" },
    { name: "ric", dataType: "string" },
    { name: "kind", dataType: "string", description: "BotKind" },
    { name: "localId", dataType: "string" },
    { name: "account", dataType: "string" },
    { name: "position", dataType: "long" },
    { name: "avgPrice", dataType: "double", optional: true },
    { name: "positionUsd", dataType: "double" },
    { name: "realisedPnlUsd", dataType: "double" },
    { name: "unrealisedPnlUsd", dataType: "double" },
    { name: "totalPnlUsd", dataType: "double" },
    { name: "orders", dataType: "long" },
    { name: "modifies", dataType: "long" },
    { name: "cancels", dataType: "long" },
    { name: "fills", dataType: "long" },
    { name: "makerFills", dataType: "long" },
    { name: "volume", dataType: "long", description: "Bought + sold." },
    { name: "notionalUsd", dataType: "double" },
    { name: "restingOrders", dataType: "int" },
    { name: "restingBidQty", dataType: "long" },
    { name: "restingAskQty", dataType: "long" },
    {
      name: "rate",
      dataType: "double",
      description:
        "The bot's current rate: its share of the instrument's rate for its group (takers include activity).",
    },
    {
      name: "effectiveRate",
      dataType: "double",
      description: "Orders sent per second, smoothed.",
    },
    {
      name: "skewTicks",
      dataType: "int",
      optional: true,
      description: "Market makers: inventory skew of the quote centre.",
    },
    {
      name: "quotes",
      dataType: "int",
      optional: true,
      description: "Market makers: resting quotes.",
    },
    {
      name: "paused",
      dataType: "boolean",
      description: "Not stepped (pauseBots); its quotes are pulled.",
    },
    { name: "updated", dataType: "epochtimestamp" },
  ],
  links: ricLinks,
});

export const botParams = defineTable({
  module: EXCHANGE_MODULE,
  name: "botParams",
  keyField: "id",
  description:
    "One row per bot parameter, with its spec (sim-admin only); key 'botId|name' (see botParamKey).",
  columns: [
    { name: "id", dataType: "string" },
    { name: "botId", dataType: "string" },
    { name: "ric", dataType: "string" },
    { name: "kind", dataType: "string" },
    { name: "name", dataType: "string" },
    {
      name: "type",
      dataType: "string",
      description: "number | integer | string | boolean",
    },
    {
      name: "value",
      dataType: "string",
      description: "Current value as text (numbers in plain decimal).",
    },
    { name: "min", dataType: "double", optional: true },
    { name: "max", dataType: "double", optional: true },
    { name: "unit", dataType: "string" },
    { name: "description", dataType: "string" },
    { name: "readOnly", dataType: "boolean" },
    {
      name: "baseline",
      dataType: "string",
      description: "Value when the bot was created.",
    },
    {
      name: "changed",
      dataType: "boolean",
      description: "value differs from baseline (setBotParams or a scenario).",
    },
  ],
  links: [
    { fromColumn: "botId", toTable: "bots", toColumn: "botId" },
    ...ricLinks,
  ],
});

const ownerVolume = (side: "Buy" | "Sell", verb: string) =>
  (["mm", "taker", "oms", "bot"] as const).map((group) => ({
    name: `${group}${side}`,
    dataType: "long" as const,
    description: `Quantity ${verb} aggressively by ${OWNER_GROUP_LABEL[group]} in the interval.`,
  }));

const OWNER_GROUP_LABEL = {
  mm: "market makers",
  taker: "noise takers",
  oms: "OMS (gateway) orders",
  bot: "other bots",
} as const;

export const simSamples = defineTable({
  module: EXCHANGE_MODULE,
  name: "simSamples",
  keyField: "id",
  description:
    "Simulator history per instrument (rolling window, sim-admin only); key 'ric|time' (see simSampleKey). Fair value, walk and quotes with aggressive volume by owner group.",
  columns: [
    { name: "id", dataType: "string" },
    { name: "ric", dataType: "string" },
    {
      name: "time",
      dataType: "epochtimestamp",
      description: "Sample time, aligned to exchangeSim.simSampleIntervalMs.",
    },
    { name: "fair", dataType: "double" },
    { name: "walk", dataType: "double" },
    { name: "mid", dataType: "double", optional: true },
    { name: "bid", dataType: "double", optional: true },
    { name: "ask", dataType: "double", optional: true },
    { name: "impactOffsetBps", dataType: "double" },
    ...ownerVolume("Buy", "bought"),
    ...ownerVolume("Sell", "sold"),
    ...(["mm", "taker", "oms", "bot"] as const).map((group) => ({
      name: `${group}Net`,
      dataType: "long" as const,
      description: `${group}Buy - ${group}Sell: signed aggressive volume of ${OWNER_GROUP_LABEL[group]}.`,
    })),
    {
      name: "netFlow",
      dataType: "long",
      description: "All aggressive buys minus sells in the interval.",
    },
    { name: "mmInventory", dataType: "long" },
  ],
  links: ricLinks,
});

export const botHistory = defineTable({
  module: EXCHANGE_MODULE,
  name: "botHistory",
  keyField: "id",
  description:
    "Bot stats sampled every exchangeSim.botHistoryIntervalMs (rolling window, sim-admin only); key 'botId|time' (see botHistoryKey).",
  columns: [
    { name: "id", dataType: "string" },
    { name: "botId", dataType: "string" },
    { name: "ric", dataType: "string" },
    { name: "kind", dataType: "string" },
    { name: "time", dataType: "epochtimestamp" },
    { name: "position", dataType: "long" },
    { name: "totalPnlUsd", dataType: "double" },
    { name: "realisedPnlUsd", dataType: "double" },
    { name: "volume", dataType: "long" },
    { name: "orders", dataType: "long" },
  ],
  links: [
    { fromColumn: "botId", toTable: "bots", toColumn: "botId" },
    ...ricLinks,
  ],
});

export const botFills = defineTable({
  module: EXCHANGE_MODULE,
  name: "botFills",
  keyField: "id",
  description:
    "Attributed fills: one row per side of every trade (ring buffer, sim-admin only); key 'tradeId|M' or 'tradeId|T' (see botFillKey).",
  columns: [
    { name: "id", dataType: "string" },
    { name: "tradeId", dataType: "string" },
    { name: "ric", dataType: "string" },
    {
      name: "party",
      dataType: "string",
      description: "Bot id, or 'OMS:<account>' for gateway orders.",
    },
    {
      name: "group",
      dataType: "string",
      description: "mm | taker | oms | bot",
    },
    { name: "kind", dataType: "string", description: "Bot kind ('' for OMS)." },
    { name: "account", dataType: "string" },
    { name: "side", dataType: "string", description: "BUY | SELL" },
    { name: "price", dataType: "double" },
    { name: "quantity", dataType: "long" },
    { name: "notionalUsd", dataType: "double" },
    {
      name: "liquidity",
      dataType: "string",
      description: "ADDED (maker) | REMOVED (taker).",
    },
    { name: "timestamp", dataType: "epochtimestamp" },
    {
      name: "markoutBps",
      dataType: "double",
      optional: true,
      description:
        "Mid exchangeSim.markoutMs after the fill against the fill price, bps, signed so > 0 is a gain for this side. Empty until then.",
    },
  ],
  links: ricLinks,
});

export const simEvents = defineTable({
  module: EXCHANGE_MODULE,
  name: "simEvents",
  keyField: "id",
  description:
    "Audit log of simulator control actions (ring buffer, sim-admin only): admin RPCs and scenario steps.",
  columns: [
    { name: "id", dataType: "string", description: "The seq, as text." },
    { name: "seq", dataType: "long" },
    { name: "time", dataType: "epochtimestamp" },
    {
      name: "user",
      dataType: "string",
      description: "Who made the change ('scenario' for a run's steps).",
    },
    { name: "action", dataType: "string" },
    {
      name: "target",
      dataType: "string",
      description: "Instruments or bots changed; '' = every instrument.",
    },
    {
      name: "details",
      dataType: "string",
      description: "Parameters, as JSON.",
    },
    { name: "runId", dataType: "string", description: "Scenario run, or ''." },
  ],
});

export const scenarios = defineTable({
  module: EXCHANGE_MODULE,
  name: "scenarios",
  keyField: "name",
  description: "Scenarios the simulator can run (sim-admin only).",
  columns: [
    { name: "name", dataType: "string" },
    { name: "description", dataType: "string" },
    { name: "steps", dataType: "int" },
    {
      name: "targets",
      dataType: "string",
      description:
        "Default instruments: rics, 'sector X', 'random N' or 'all'.",
    },
    { name: "args", dataType: "string", description: "Default args, as JSON." },
  ],
});

export const scenarioRuns = defineTable({
  module: EXCHANGE_MODULE,
  name: "scenarioRuns",
  keyField: "runId",
  description: "Scenario runs since the server started (sim-admin only).",
  columns: [
    { name: "runId", dataType: "string" },
    { name: "name", dataType: "string" },
    {
      name: "status",
      dataType: "string",
      description: "RUNNING | DONE | STOPPED | ABORTED | FAILED",
    },
    { name: "user", dataType: "string" },
    { name: "targets", dataType: "string" },
    { name: "args", dataType: "string", description: "As JSON." },
    { name: "startedAt", dataType: "epochtimestamp" },
    { name: "step", dataType: "int", description: "Steps done." },
    { name: "steps", dataType: "int" },
    { name: "nextAt", dataType: "epochtimestamp", optional: true },
    {
      name: "reverted",
      dataType: "boolean",
      description: "Targets were put back to their settings before the run.",
    },
    { name: "error", dataType: "string" },
  ],
});

export const simSession = defineTable({
  module: EXCHANGE_MODULE,
  name: "simSession",
  keyField: "id",
  description:
    "The simulated market session: one row, key 'session' (sim-admin only).",
  columns: [
    { name: "id", dataType: "string" },
    { name: "phase", dataType: "string" },
    { name: "nextPhase", dataType: "string", optional: true },
    { name: "nextChangeAt", dataType: "epochtimestamp", optional: true },
    {
      name: "forced",
      dataType: "boolean",
      description: "setMarketPhase override in force.",
    },
    {
      name: "forcedUntil",
      dataType: "epochtimestamp",
      optional: true,
      description: "When the override ends; empty = until changed.",
    },
    {
      name: "scheduled",
      dataType: "boolean",
      description: "A session schedule is configured (else always open).",
    },
    {
      name: "timeOfDay",
      dataType: "string",
      description: "Session clock, HH:MM in the session time zone.",
    },
    { name: "timeScale", dataType: "double" },
    { name: "pausedBots", dataType: "int" },
    { name: "runningScenarios", dataType: "int" },
  ],
});

// ---------------------------------------------------------------- OMS

export const accounts = defineTable({
  module: OMS_MODULE,
  name: "accounts",
  keyField: "account",
  description: "Trading accounts and their pre-trade risk limits.",
  columns: [
    { name: "account", dataType: "string" },
    { name: "name", dataType: "string" },
    { name: "desk", dataType: "string" },
    { name: "owner", dataType: "string", description: "Owning user / trader." },
    { name: "currency", dataType: "string" },
    { name: "maxOrderQty", dataType: "long" },
    { name: "maxOrderNotional", dataType: "double" },
    { name: "maxPositionNotional", dataType: "double" },
    {
      name: "maxDeltaUsd",
      dataType: "double",
      description:
        "Largest net delta (USD) per underlying: a stock, its futures and its options together.",
    },
    { name: "enabled", dataType: "boolean" },
  ],
});

const orderColumns = [
  { name: "ric", dataType: "string" },
  { name: "side", dataType: "string", description: "Side" },
  { name: "ordType", dataType: "string", description: "OrdType" },
  { name: "timeInForce", dataType: "string", description: "TimeInForce" },
  { name: "quantity", dataType: "long" },
  {
    name: "price",
    dataType: "double",
    description: "Limit price (0 for MARKET).",
  },
  {
    name: "stopPrice",
    dataType: "double",
    optional: true,
    description: "STOP / STOP_LIMIT trigger price (0 otherwise).",
  },
  { name: "status", dataType: "string", description: "OrdStatus" },
  { name: "cumQty", dataType: "long" },
  { name: "leavesQty", dataType: "long" },
  { name: "avgPx", dataType: "double" },
  { name: "lastQty", dataType: "long" },
  { name: "lastPx", dataType: "double" },
  { name: "account", dataType: "string" },
  { name: "currency", dataType: "string" },
  {
    name: "rejectReason",
    dataType: "string",
    optional: true,
    description: "RejectReason",
  },
  { name: "text", dataType: "string", optional: true },
  { name: "created", dataType: "epochtimestamp" },
  { name: "lastUpdate", dataType: "epochtimestamp" },
] as const;

export const parentOrders = defineTable({
  module: OMS_MODULE,
  name: "parentOrders",
  keyField: "orderId",
  description: "Client orders as entered via createOrder.",
  joinFields: ["orderId"],
  columns: [
    { name: "orderId", dataType: "string" },
    { name: "clOrdId", dataType: "string", optional: true },
    { name: "trader", dataType: "string" },
    ...orderColumns,
    { name: "version", dataType: "int", description: "Incremented per amend." },
    { name: "notional", dataType: "double", description: "cumQty * avgPx" },
    {
      name: "arrivalPrice",
      dataType: "double",
      description:
        "Mid at order creation (last, else refPrice, when the book is one-sided).",
    },
    {
      name: "slippageBps",
      dataType: "double",
      description:
        "avgPx vs arrivalPrice in bps, signed so positive = worse (paid more / sold lower); 0 until filled.",
    },
    {
      name: "timeToFirstFill",
      dataType: "long",
      description:
        "ms from created to the first fill; 0 until filled (check cumQty).",
    },
    {
      name: "timeToComplete",
      dataType: "long",
      description: "ms from created to FILLED; 0 unless FILLED.",
    },
    {
      name: "strategy",
      dataType: "string",
      description: "AlgoStrategy: DMA, TWAP, VWAP or POV.",
    },
    {
      name: "algoStart",
      dataType: "epochtimestamp",
      description: "Clock time the algo starts working; 0 for DMA.",
    },
    {
      name: "algoEnd",
      dataType: "epochtimestamp",
      description:
        "Clock time the algo must finish by; 0 = none (DMA, open-ended POV).",
    },
    {
      name: "participationPct",
      dataType: "double",
      description: "POV target share of market volume (%); 0 otherwise.",
    },
    {
      name: "targetQty",
      dataType: "long",
      description:
        "Quantity the algo schedule says should be filled by now (compare cumQty); equals quantity for DMA.",
    },
    {
      name: "triggeredAt",
      dataType: "epochtimestamp",
      description:
        "STOP / STOP_LIMIT: clock time the stop triggered and the order went to the exchange; 0 while waiting (and for other types).",
    },
    {
      name: "basketId",
      dataType: "string",
      description: "The basket that sent the order; empty for any other order.",
    },
  ],
  links: [{ fromColumn: "account", toTable: "accounts", toColumn: "account" }],
});

/**
 * parentOrders columns that tick with algo progress (on the algo timer) rather
 * than on order events: an edit-session amend is not stale because of them.
 */
export const PARENT_ORDER_PROGRESS_COLUMNS: readonly string[] = Object.freeze([
  "targetQty",
]);

export const childOrders = defineTable({
  module: OMS_MODULE,
  name: "childOrders",
  keyField: "childOrderId",
  description: "Exchange-facing slices of parent orders.",
  columns: [
    { name: "childOrderId", dataType: "string" },
    { name: "parentOrderId", dataType: "string" },
    { name: "exchangeOrderId", dataType: "string", optional: true },
    ...orderColumns,
  ],
  links: [
    {
      fromColumn: "parentOrderId",
      toTable: "parentOrders",
      toColumn: "orderId",
    },
  ],
});

export const fills = defineTable({
  module: OMS_MODULE,
  name: "fills",
  keyField: "execId",
  description: "Executions (ExecType TRADE) against child orders.",
  columns: [
    { name: "execId", dataType: "string" },
    { name: "orderId", dataType: "string", description: "Parent order id." },
    { name: "childOrderId", dataType: "string" },
    {
      name: "tradeId",
      dataType: "string",
      description: "Exchange trade id (trades.tradeId).",
    },
    { name: "account", dataType: "string" },
    { name: "trader", dataType: "string" },
    { name: "ric", dataType: "string" },
    { name: "side", dataType: "string", description: "Side" },
    { name: "quantity", dataType: "long" },
    { name: "price", dataType: "double" },
    { name: "notional", dataType: "double" },
    { name: "currency", dataType: "string" },
    { name: "liquidity", dataType: "string", description: "Liquidity" },
    { name: "timestamp", dataType: "epochtimestamp" },
  ],
  links: [
    { fromColumn: "orderId", toTable: "parentOrders", toColumn: "orderId" },
    {
      fromColumn: "childOrderId",
      toTable: "childOrders",
      toColumn: "childOrderId",
    },
  ],
});

export const positions = defineTable({
  module: OMS_MODULE,
  name: "positions",
  keyField: "id",
  description:
    "Net position per account/instrument; key 'account|ric' (see positionKey). P&L marked to prices.last.",
  joinFields: ["ric"],
  columns: [
    { name: "id", dataType: "string" },
    { name: "account", dataType: "string" },
    { name: "ric", dataType: "string" },
    {
      name: "quantity",
      dataType: "long",
      description: "Net quantity (+long / -short).",
    },
    { name: "boughtQty", dataType: "long" },
    { name: "soldQty", dataType: "long" },
    { name: "avgCost", dataType: "double" },
    { name: "markPx", dataType: "double" },
    { name: "marketValue", dataType: "double" },
    { name: "realizedPnl", dataType: "double" },
    { name: "unrealizedPnl", dataType: "double" },
    { name: "totalPnl", dataType: "double" },
    { name: "currency", dataType: "string" },
    {
      name: "exchange",
      dataType: "string",
      description: "Instrument MIC (from instruments).",
    },
    {
      name: "sector",
      dataType: "string",
      description: "Instrument GICS sector (from instruments).",
    },
    {
      name: "instrumentType",
      dataType: "string",
      description: "InstrumentType (from instruments).",
    },
    {
      name: "underlying",
      dataType: "string",
      description:
        "Underlying ric: a future's underlying (from instruments), a stock's own ric. Groups a stock with its futures.",
    },
    {
      name: "marketValueUsd",
      dataType: "double",
      description:
        "marketValue in USD (instrument usdPerPriceUnit; marketValue already includes the contract multiplier).",
    },
    {
      name: "totalPnlUsd",
      dataType: "double",
      description: "totalPnl in USD (instrument usdPerPriceUnit).",
    },
    {
      name: "delta",
      dataType: "double",
      description:
        "Shares (or index units) equivalent: quantity x multiplier, times the option's delta for an option. Sums by underlying.",
    },
    {
      name: "deltaUsd",
      dataType: "double",
      description:
        "delta x the underlying's price, in USD: a stock's or future's marketValueUsd.",
    },
    {
      name: "gamma",
      dataType: "double",
      description:
        "Change in delta per one point of the underlying (options; 0 otherwise).",
    },
    {
      name: "vegaUsd",
      dataType: "double",
      description:
        "Change in market value (USD) per vol point (options; 0 otherwise).",
    },
    { name: "lastUpdate", dataType: "epochtimestamp" },
  ],
  links: [{ fromColumn: "account", toTable: "accounts", toColumn: "account" }],
});

/**
 * Order ticket drafts: one row per user and ticket. The ticket is a form
 * over its row, edited through the orderEntryPrices join (editCell writes
 * the draft columns of this table). The OMS copies the instrument static
 * when ric is set, and keeps the draft's errors and warnings in vuuMsg
 * (encodeEntryMessages). Numeric draft fields are 0 when empty.
 */
/** The entities limits attach to: the Firm, desks, accounts (a tree by parentId). */
export const limitEntities = defineTable({
  module: OMS_MODULE,
  name: "limitEntities",
  keyField: "entityId",
  description: "The tree of entities limits attach to: Firm, desks, accounts.",
  columns: [
    { name: "entityId", dataType: "string" },
    { name: "entityType", dataType: "string", description: "LimitEntityType" },
    { name: "name", dataType: "string" },
    {
      name: "parentId",
      dataType: "string",
      description: "The entity above this one, blank for the Firm.",
    },
  ],
});

const limitColumns = [
  { name: "limitKey", dataType: "string" },
  { name: "entityId", dataType: "string" },
  { name: "entityType", dataType: "string", description: "LimitEntityType" },
  { name: "metric", dataType: "string", description: "LimitMetric" },
  { name: "scope", dataType: "string", description: "LimitScope" },
  {
    name: "ric",
    dataType: "string",
    description: "PER_RIC / UNDERLYING: one RIC or underlying, blank for each.",
  },
  { name: "period", dataType: "string", description: "LimitPeriod" },
  { name: "warning", dataType: "double" },
  {
    name: "soft",
    dataType: "double",
    description: "The limit; above it is a breach.",
  },
  {
    name: "hard",
    dataType: "double",
    description: "Nothing can be overridden at or above it.",
  },
  { name: "currency", dataType: "string" },
  {
    name: "temporaryUntil",
    dataType: "epochtimestamp",
    description:
      "An approved temporary increase is in force until then; 0 = none.",
  },
] as const;

/** Every limit, as set on its entity. */
export const limits = defineTable({
  module: OMS_MODULE,
  name: "limits",
  keyField: "limitKey",
  description:
    "Trading limits, each set on an entity; the nearest one up the tree applies.",
  columns: [
    ...limitColumns,
    { name: "effectiveFrom", dataType: "epochtimestamp" },
    { name: "effectiveTo", dataType: "epochtimestamp" },
    { name: "owner", dataType: "string" },
    { name: "active", dataType: "boolean" },
  ],
});

/** Live usage of each limit (one row per limit). */
export const limitUtilisation = defineTable({
  module: OMS_MODULE,
  name: "limitUtilisation",
  keyField: "limitKey",
  description:
    "How much of each limit is used: per order the largest order today, per RIC or underlying the worst one, otherwise the entity's total.",
  columns: [
    ...limitColumns,
    {
      name: "parentId",
      dataType: "string",
      description: "The entity above, for a tree by entity.",
    },
    {
      name: "desk",
      dataType: "string",
      description:
        "The desk of a desk or account limit, FIRM for the Firm's: to group by desk, then entityId.",
    },
    {
      name: "worst",
      dataType: "string",
      description: "PER_RIC / UNDERLYING: the RIC or underlying used most.",
    },
    { name: "used", dataType: "double" },
    { name: "headroom", dataType: "double", description: "soft - used" },
    {
      name: "utilisation",
      dataType: "double",
      description: "used / soft, 1 = at the limit.",
    },
    { name: "state", dataType: "string", description: "LimitState" },
    { name: "lastUpdate", dataType: "epochtimestamp" },
  ],
});

/**
 * Breaches: a limit's usage reaching its warning level or more. One row per
 * breach, from crossing until it is acknowledged and back under the level it
 * opened at; a later crossing opens a new one.
 */
export const limitBreaches = defineTable({
  module: OMS_MODULE,
  name: "limitBreaches",
  keyField: "breachId",
  description:
    "Limit breaches today: opened on reaching warning or more, closed once acknowledged and back under that level.",
  columns: [
    { name: "breachId", dataType: "string" },
    { name: "limitKey", dataType: "string" },
    { name: "entityId", dataType: "string" },
    { name: "entityType", dataType: "string", description: "LimitEntityType" },
    { name: "parentId", dataType: "string" },
    { name: "metric", dataType: "string", description: "LimitMetric" },
    {
      name: "ric",
      dataType: "string",
      description: "The limit's RIC, if any.",
    },
    {
      name: "worst",
      dataType: "string",
      description: "The RIC, underlying or account used most at the peak.",
    },
    {
      name: "severity",
      dataType: "string",
      description: "The highest LimitState reached.",
    },
    {
      name: "state",
      dataType: "string",
      description: "LimitState now.",
    },
    { name: "status", dataType: "string", description: "BreachStatus" },
    { name: "openedAt", dataType: "epochtimestamp" },
    { name: "atBreach", dataType: "double", description: "used when opened" },
    { name: "peak", dataType: "double" },
    { name: "peakAt", dataType: "epochtimestamp" },
    { name: "used", dataType: "double", description: "used now" },
    { name: "warning", dataType: "double" },
    { name: "soft", dataType: "double" },
    { name: "hard", dataType: "double" },
    { name: "utilisation", dataType: "double", description: "used / soft now" },
    {
      name: "peakUtilisation",
      dataType: "double",
      description: "peak / soft",
    },
    { name: "owner", dataType: "string", description: "Owner of the limit." },
    { name: "acknowledgedBy", dataType: "string" },
    { name: "acknowledgedAt", dataType: "epochtimestamp" },
    { name: "escalatedTo", dataType: "string" },
    { name: "escalatedAt", dataType: "epochtimestamp" },
    { name: "closedAt", dataType: "epochtimestamp" },
    { name: "lastUpdate", dataType: "epochtimestamp" },
  ],
});

/** What happened to each breach, in order: the detail pane's timeline. */
export const limitBreachEvents = defineTable({
  module: OMS_MODULE,
  name: "limitBreachEvents",
  keyField: "eventId",
  description:
    "A breach's timeline: levels crossed, acknowledgement, escalation, comments, kill switch, increases.",
  columns: [
    { name: "eventId", dataType: "string" },
    { name: "breachId", dataType: "string" },
    { name: "entityId", dataType: "string" },
    { name: "time", dataType: "epochtimestamp" },
    { name: "kind", dataType: "string", description: "BreachEventKind" },
    { name: "user", dataType: "string" },
    { name: "value", dataType: "double", description: "used, when crossed" },
    { name: "text", dataType: "string" },
  ],
});

/** Requests for a temporary limit increase, pending and decided. */
export const limitRequests = defineTable({
  module: OMS_MODULE,
  name: "limitRequests",
  keyField: "requestId",
  description:
    "Requests for a temporary increase of one limit, approved by a supervisor; an approved increase reverts at expiresAt.",
  columns: [
    { name: "requestId", dataType: "string" },
    { name: "limitKey", dataType: "string" },
    { name: "entityId", dataType: "string" },
    { name: "metric", dataType: "string", description: "LimitMetric" },
    { name: "ric", dataType: "string" },
    { name: "breachId", dataType: "string", description: "blank if none" },
    { name: "currentSoft", dataType: "double" },
    { name: "currentHard", dataType: "double" },
    { name: "soft", dataType: "double", description: "The new limit." },
    { name: "hard", dataType: "double", description: "The new hard limit." },
    { name: "expiresAt", dataType: "epochtimestamp" },
    { name: "reason", dataType: "string" },
    { name: "detail", dataType: "string" },
    { name: "requestedBy", dataType: "string" },
    { name: "requestedAt", dataType: "epochtimestamp" },
    {
      name: "approver",
      dataType: "string",
      description: "Who is asked; blank = any supervisor.",
    },
    { name: "status", dataType: "string", description: "LimitRequestStatus" },
    { name: "decidedBy", dataType: "string" },
    { name: "decidedAt", dataType: "epochtimestamp" },
    { name: "comment", dataType: "string" },
  ],
});

/** Kill switches: trading stopped for the firm, a desk or an account. */
export const killSwitches = defineTable({
  module: OMS_MODULE,
  name: "killSwitches",
  keyField: "entityId",
  description:
    "Kill switches, one per entity: while active the OMS rejects new orders and amends below it, and algos stop slicing.",
  columns: [
    { name: "entityId", dataType: "string" },
    { name: "entityType", dataType: "string", description: "LimitEntityType" },
    { name: "active", dataType: "boolean" },
    { name: "reason", dataType: "string" },
    { name: "activatedBy", dataType: "string" },
    { name: "activatedAt", dataType: "epochtimestamp" },
    {
      name: "cancelled",
      dataType: "int",
      description: "Working orders cancelled when it was turned on.",
    },
    { name: "breachId", dataType: "string", description: "blank if none" },
    { name: "releasedBy", dataType: "string" },
    { name: "releasedAt", dataType: "epochtimestamp" },
  ],
});

/**
 * The limit setup grid, and the source of its edit sessions: one row per
 * limit (as set on its entity), plus limits a change set adds. A row in a
 * pending change set shows the values it proposes, with the ones in force in
 * the was* columns; a temporary increase shows the raised limit. Pending and
 * temporary rows are locked. Saving an edit session makes a change set; the
 * limits in force only change when it is approved.
 */
export const limitSetup = defineTable({
  module: OMS_MODULE,
  name: "limitSetup",
  keyField: "limitKey",
  description:
    "Limit setup: each limit with Warn % and Hard %, its status, and the change set it is pending in.",
  columns: [
    { name: "limitKey", dataType: "string" },
    { name: "entityId", dataType: "string" },
    { name: "entityType", dataType: "string", description: "LimitEntityType" },
    {
      name: "parentId",
      dataType: "string",
      description: "The entity above, for the setup's entity path.",
    },
    { name: "metric", dataType: "string", description: "LimitMetric" },
    { name: "scope", dataType: "string", description: "LimitScope" },
    {
      name: "ric",
      dataType: "string",
      description:
        "PER_RIC / UNDERLYING: one RIC or underlying, blank for each.",
    },
    { name: "period", dataType: "string", description: "LimitPeriod" },
    {
      name: "warnPct",
      dataType: "double",
      description: "Warning as a % of the limit.",
    },
    { name: "soft", dataType: "double", description: "The limit." },
    {
      name: "hardPct",
      dataType: "double",
      description: "Hard as a % of the limit.",
    },
    { name: "warning", dataType: "double" },
    { name: "hard", dataType: "double", description: "Hard at." },
    { name: "currency", dataType: "string" },
    { name: "effectiveFrom", dataType: "epochtimestamp" },
    { name: "effectiveTo", dataType: "epochtimestamp" },
    { name: "owner", dataType: "string" },
    { name: "status", dataType: "string", description: "LimitSetupStatus" },
    {
      name: "changeSetId",
      dataType: "string",
      description:
        "The pending change set the row is locked in; blank if none.",
    },
    {
      name: "pendingAction",
      dataType: "string",
      description: "LimitChangeAction of the pending change; blank if none.",
    },
    {
      name: "wasWarnPct",
      dataType: "double",
      description: "Warn % in force, when a pending change alters it; else 0.",
    },
    {
      name: "wasSoft",
      dataType: "double",
      description:
        "The limit in force, when a pending change or a temporary increase alters it; else 0.",
    },
    {
      name: "wasHardPct",
      dataType: "double",
      description: "Hard % in force, when a pending change alters it; else 0.",
    },
    {
      name: "temporaryUntil",
      dataType: "epochtimestamp",
      description: "A temporary increase is in force until then; 0 = none.",
    },
    {
      name: "note",
      dataType: "string",
      description:
        "Why the row is locked: its change set, or who approved the increase.",
    },
  ],
});

/** Limit change sets: one saved edit session, for maker-checker approval. */
export const limitChangeSets = defineTable({
  module: OMS_MODULE,
  name: "limitChangeSets",
  keyField: "changeSetId",
  description:
    "Limit change sets: the changes of one saved setup session, applied together once a supervisor other than the maker approves them.",
  columns: [
    {
      name: "changeSetId",
      dataType: "string",
      description: 'Its number, as text (set #12 is "12").',
    },
    { name: "maker", dataType: "string" },
    { name: "createdAt", dataType: "epochtimestamp" },
    { name: "reason", dataType: "string" },
    { name: "status", dataType: "string", description: "ChangeSetStatus" },
    { name: "changes", dataType: "int", description: "Limits it changes." },
    {
      name: "entities",
      dataType: "string",
      description: "The entities it changes, comma separated.",
    },
    { name: "checker", dataType: "string" },
    { name: "decidedAt", dataType: "epochtimestamp" },
    { name: "comment", dataType: "string" },
  ],
});

/** What each change set changes: one row per limit and field. */
export const limitChanges = defineTable({
  module: OMS_MODULE,
  name: "limitChanges",
  keyField: "changeId",
  description:
    "The changes in each limit change set: one row per limit and field, with its value before and after.",
  columns: [
    {
      name: "changeId",
      dataType: "string",
      description: "<changeSetId>:<limitKey>:<field>",
    },
    { name: "changeSetId", dataType: "string" },
    { name: "limitKey", dataType: "string" },
    { name: "entityId", dataType: "string" },
    { name: "metric", dataType: "string", description: "LimitMetric" },
    { name: "scope", dataType: "string", description: "LimitScope" },
    { name: "ric", dataType: "string" },
    { name: "action", dataType: "string", description: "LimitChangeAction" },
    {
      name: "field",
      dataType: "string",
      description:
        "The limitSetup column changed (LIMIT_SETUP_EDITABLE_COLUMNS).",
    },
    {
      name: "was",
      dataType: "string",
      description: "The value before (numbers as text); blank for a new limit.",
    },
    {
      name: "now",
      dataType: "string",
      description: "The value after (numbers as text); blank for a removal.",
    },
    { name: "effectiveFrom", dataType: "epochtimestamp" },
  ],
});

/** Limit templates: named sets of limits to copy to accounts. */
export const limitTemplates = defineTable({
  module: OMS_MODULE,
  name: "limitTemplates",
  keyField: "templateId",
  description:
    "Limit templates: named sets of limits. Saving one changes no account; applying it is a one-off copy through a limit setup session.",
  columns: [
    {
      name: "templateId",
      dataType: "string",
      description: "From its name (limitTemplateIdOf).",
    },
    { name: "name", dataType: "string" },
    { name: "limits", dataType: "int", description: "Limits it has." },
    {
      name: "accounts",
      dataType: "int",
      description: "Entities it has been applied to.",
    },
    { name: "updatedBy", dataType: "string" },
    { name: "updatedAt", dataType: "epochtimestamp" },
  ],
});

/** The limits of each template, edited in their own edit session. */
export const limitTemplateLimits = defineTable({
  module: OMS_MODULE,
  name: "limitTemplateLimits",
  keyField: "templateLimitKey",
  description:
    "The limits of each template, at most one per metric. An edit session on it saves directly (no approval).",
  columns: [
    {
      name: "templateLimitKey",
      dataType: "string",
      description: "<templateId>:<metric>",
    },
    { name: "templateId", dataType: "string" },
    {
      name: "template",
      dataType: "string",
      description:
        "The template's name. Added rows for a new name make a new template.",
    },
    { name: "metric", dataType: "string", description: "LimitMetric" },
    { name: "scope", dataType: "string", description: "LimitScope" },
    { name: "period", dataType: "string", description: "LimitPeriod" },
    { name: "warnPct", dataType: "double" },
    { name: "soft", dataType: "double", description: "The limit." },
    { name: "hardPct", dataType: "double" },
    { name: "currency", dataType: "string" },
  ],
});

/** Where each template was applied, and how its limits compare now. */
export const limitTemplateUses = defineTable({
  module: OMS_MODULE,
  name: "limitTemplateUses",
  keyField: "useId",
  description:
    "The entities each template was applied to (once the change set was approved), and how their limits compare with it now.",
  columns: [
    {
      name: "useId",
      dataType: "string",
      description: "<templateId>:<entityId>",
    },
    { name: "templateId", dataType: "string" },
    { name: "entityId", dataType: "string" },
    { name: "name", dataType: "string", description: "The entity's name." },
    {
      name: "parentId",
      dataType: "string",
      description: "The entity above: an account's desk.",
    },
    {
      name: "appliedBy",
      dataType: "string",
      description: "Who made the change set.",
    },
    {
      name: "appliedAt",
      dataType: "epochtimestamp",
      description: "When it was approved.",
    },
    { name: "changeSetId", dataType: "string" },
    { name: "missing", dataType: "int" },
    { name: "differ", dataType: "int" },
    { name: "locked", dataType: "int", description: "Pending or temporary." },
    {
      name: "differences",
      dataType: "string",
      description: "The metrics missing, different or locked, comma separated.",
    },
  ],
});

/** Orders sent over a limit (a soft breach) with a reason: one row per limit. */
export const limitOverrides = defineTable({
  module: OMS_MODULE,
  name: "limitOverrides",
  keyField: "overrideId",
  description:
    "Limits overridden by an order sent over its limit (soft breach) with a reason; one row per order and limit.",
  columns: [
    {
      name: "overrideId",
      dataType: "string",
      description: "<orderId>:<limitKey>",
    },
    { name: "time", dataType: "epochtimestamp" },
    { name: "user", dataType: "string" },
    { name: "account", dataType: "string" },
    { name: "ric", dataType: "string" },
    { name: "side", dataType: "string", description: "Side" },
    { name: "quantity", dataType: "long" },
    { name: "orderId", dataType: "string" },
    { name: "clOrdId", dataType: "string" },
    { name: "limitKey", dataType: "string" },
    {
      name: "entityId",
      dataType: "string",
      description: "The entity whose limit: the account, its desk or the Firm.",
    },
    { name: "metric", dataType: "string", description: "LimitMetric" },
    {
      name: "before",
      dataType: "double",
      description: "Usage before the order.",
    },
    {
      name: "after",
      dataType: "double",
      description: "Usage after the order.",
    },
    { name: "soft", dataType: "double" },
    { name: "hard", dataType: "double" },
    {
      name: "utilisation",
      dataType: "double",
      description: "after / soft, as a percentage.",
    },
    { name: "reason", dataType: "string", description: "LimitOverrideReason" },
    { name: "note", dataType: "string" },
  ],
});

export const orderEntry = defineTable({
  module: OMS_MODULE,
  name: "orderEntry",
  keyField: "entryId",
  description: "Order ticket drafts (one row per user and ticket).",
  columns: [
    { name: "entryId", dataType: "string", description: "<user>:<ticketId>" },
    { name: "user", dataType: "string" },
    { name: "ticketId", dataType: "string" },
    // draft fields (editable)
    { name: "ric", dataType: "string" },
    { name: "side", dataType: "string", description: "Side" },
    { name: "ordType", dataType: "string", description: "OrdType" },
    { name: "timeInForce", dataType: "string", description: "TimeInForce" },
    { name: "quantity", dataType: "long", description: "0 when empty." },
    {
      name: "price",
      dataType: "double",
      description: "Limit price, 0 when empty.",
    },
    { name: "stopPrice", dataType: "double", description: "0 when empty." },
    { name: "account", dataType: "string" },
    { name: "strategy", dataType: "string", description: "AlgoStrategy" },
    {
      name: "durationMins",
      dataType: "double",
      description: "Algo param, 0 when empty.",
    },
    { name: "endTime", dataType: "string", description: "Algo param HH:MM." },
    {
      name: "participationPct",
      dataType: "double",
      description: "Algo param, 0 when empty.",
    },
    // instrument static, copied by the OMS when ric is set
    { name: "description", dataType: "string" },
    { name: "exchange", dataType: "string" },
    { name: "currency", dataType: "string" },
    { name: "instrumentType", dataType: "string" },
    { name: "contract", dataType: "string" },
    { name: "tickSize", dataType: "double" },
    { name: "tickBands", dataType: "string" },
    { name: "lotSize", dataType: "int" },
    { name: "priceDecimals", dataType: "int" },
    { name: "contractMultiplier", dataType: "double" },
    { name: "refPrice", dataType: "double" },
    { name: "underlying", dataType: "string" },
    { name: "putCall", dataType: "string", description: "PutCall (options)." },
    {
      name: "strike",
      dataType: "double",
      description: "Options, 0 otherwise.",
    },
    { name: "expiry", dataType: "epochtimestamp" },
    {
      name: "liquid",
      dataType: "boolean",
      description: "Options: false for a quote-only strike.",
    },
    // the last order sent from this row
    { name: "clOrdId", dataType: "string" },
    { name: "orderId", dataType: "string" },
    { name: "lastUpdate", dataType: "epochtimestamp" },
    {
      name: "vuuMsg",
      dataType: "string",
      description: "Errors and warnings (encodeEntryMessages), '' when none.",
    },
    {
      name: "limitCheck",
      dataType: "string",
      description:
        "The limits the order is checked against, before and after (encodeLimitCheck), '' when none.",
    },
  ],
  links: [{ fromColumn: "account", toTable: "accounts", toColumn: "account" }],
});

/** Draft columns of orderEntry that editCell / updateOrderEntry may set. */
/**
 * Baskets: an index definition sized by USD notional, one row per basket.
 * A draft is seen only by its owner; every row carries owner, account and
 * status so the permission filter can tell (see the OMS README "Baskets").
 */
export const baskets = defineTable({
  module: OMS_MODULE,
  name: "baskets",
  keyField: "basketId",
  description:
    "Baskets: an index definition sized by USD notional, its side, account and strategy, and totals over its lines.",
  columns: [
    { name: "basketId", dataType: "string" },
    { name: "name", dataType: "string" },
    {
      name: "definitionId",
      dataType: "string",
      description: "The basketDefinitions row it was built from.",
    },
    { name: "owner", dataType: "string", description: "User who created it." },
    { name: "account", dataType: "string" },
    { name: "side", dataType: "string", description: "Side" },
    {
      name: "notional",
      dataType: "double",
      description: "Amount to trade, USD. Quantities never add up to more.",
    },
    {
      name: "strategy",
      dataType: "string",
      description: "AlgoStrategy for every line without its own.",
    },
    {
      name: "endTime",
      dataType: "string",
      description: "Session time HH:MM to finish by; empty = the close.",
    },
    { name: "status", dataType: "string", description: "BasketStatus" },
    { name: "currency", dataType: "string" },
    {
      name: "lineCount",
      dataType: "int",
      description: "Lines included (not left out).",
    },
    { name: "leftOutCount", dataType: "int" },
    {
      name: "changedCount",
      dataType: "int",
      description: "Lines left out, added, or with a weight set by hand.",
    },
    {
      name: "weightPct",
      dataType: "double",
      description: "Weights of the included lines added up, %.",
    },
    {
      name: "valueUsd",
      dataType: "double",
      description: "Quantity x price of every included line, USD.",
    },
    {
      name: "cashUsd",
      dataType: "double",
      description:
        "Notional not used: rounding to the lot, and weights under 100%.",
    },
    {
      name: "checkState",
      dataType: "string",
      description:
        "BasketCheckState of the last checkBasket: empty, OK, WARNING or BLOCKED.",
    },
    {
      name: "checkText",
      dataType: "string",
      description: "Why the basket is blocked or needs confirming.",
    },
    {
      name: "sentBy",
      dataType: "string",
      description: "User who sent it; empty for a draft.",
    },
    { name: "sentAt", dataType: "epochtimestamp" },
    {
      name: "sentValueUsd",
      dataType: "double",
      description: "Value of the lines sent, at their sizing prices.",
    },
    {
      name: "filledValueUsd",
      dataType: "double",
      description: "Filled quantity x average price of every line, USD.",
    },
    {
      name: "filledPct",
      dataType: "double",
      description: "filledValueUsd / sentValueUsd, %.",
    },
    {
      name: "targetPct",
      dataType: "double",
      description:
        "Where the algo schedules say the basket should be by now, % of sentValueUsd.",
    },
    {
      name: "slippageBps",
      dataType: "double",
      description:
        "Value-weighted slippage of the fills against each order's arrival price, bps (positive = worse).",
    },
    {
      name: "pendingCount",
      dataType: "int",
      description: "Lines waiting to be sent.",
    },
    { name: "workingCount", dataType: "int" },
    { name: "filledCount", dataType: "int" },
    { name: "rejectedCount", dataType: "int" },
    {
      name: "finishedCount",
      dataType: "int",
      description: "Lines whose order is finished, or that were not sent.",
    },
    { name: "created", dataType: "epochtimestamp" },
    { name: "lastUpdate", dataType: "epochtimestamp" },
  ],
});

/** A basket's lines: one per name, with its weight and quantity. */
export const basketLines = defineTable({
  module: OMS_MODULE,
  name: "basketLines",
  keyField: "key",
  description:
    "Each basket's names: index weight, weight, quantity at the sizing price; key 'basketId|ric' (see basketLineKey).",
  joinFields: ["ric"],
  columns: [
    { name: "key", dataType: "string" },
    { name: "basketId", dataType: "string" },
    { name: "ric", dataType: "string" },
    {
      name: "owner",
      dataType: "string",
      description: "The basket's (for the permission filter).",
    },
    { name: "account", dataType: "string", description: "The basket's." },
    { name: "status", dataType: "string", description: "The basket's." },
    { name: "side", dataType: "string", description: "The basket's." },
    {
      name: "indexWeightPct",
      dataType: "double",
      description: "Weight in the index definition, %; 0 for an added name.",
    },
    { name: "weightPct", dataType: "double", description: "Weight, %." },
    {
      name: "leftOut",
      dataType: "boolean",
      description: "Not traded; its weight is kept for Put back.",
    },
    {
      name: "added",
      dataType: "boolean",
      description: "Not in the index definition.",
    },
    {
      name: "edited",
      dataType: "boolean",
      description: "Weight set by hand: Scale the rest to 100% leaves it.",
    },
    {
      name: "quantity",
      dataType: "long",
      description:
        "Weight x notional / (price x USD rate), rounded down to the lot; 0 when left out.",
    },
    {
      name: "price",
      dataType: "double",
      description:
        "Price the quantity was sized at: last, else mid, else reference.",
    },
    { name: "valueUsd", dataType: "double" },
    { name: "lotSize", dataType: "int" },
    {
      name: "strategy",
      dataType: "string",
      description: "AlgoStrategy for this line; empty = the basket's.",
    },
    {
      name: "checkState",
      dataType: "string",
      description: "BasketCheckState of this line in the last checkBasket.",
    },
    {
      name: "checkText",
      dataType: "string",
      description:
        "The limit it breaks or is near, or why it will not be sent.",
    },
    {
      name: "maxQty",
      dataType: "long",
      description:
        "Largest quantity that stays within the line's own limits (cut to it); 0 = no limit applies.",
    },
    {
      name: "capQty",
      dataType: "long",
      description:
        "The owner's cut: the line is never sized above it (rounded down to the lot); 0 = no cut.",
    },
    {
      name: "lineStatus",
      dataType: "string",
      description:
        "Once sent: PENDING, NOT_SENT or the order's OrdStatus; empty for a draft.",
    },
    {
      name: "orderId",
      dataType: "string",
      description: "The line's parent order.",
    },
    {
      name: "attempt",
      dataType: "int",
      description: "1 for the first send, then +1 per retry (in the clOrdId).",
    },
    { name: "filledQty", dataType: "long" },
    { name: "avgPx", dataType: "double" },
    { name: "arrivalPrice", dataType: "double" },
    {
      name: "targetQty",
      dataType: "long",
      description: "What the algo schedule says should be filled by now.",
    },
    {
      name: "slippageBps",
      dataType: "double",
      description: "avgPx against arrivalPrice, bps (positive = worse).",
    },
    {
      name: "text",
      dataType: "string",
      description: "The reject reason and text of the last attempt.",
    },
    { name: "lastUpdate", dataType: "epochtimestamp" },
  ],
});

/** Basket columns the owner edits on a draft (editCell). */
export const BASKET_EDITABLE_COLUMNS = Object.freeze([
  "name",
  "side",
  "notional",
  "account",
  "strategy",
  "endTime",
] as const);
export type BasketEditableColumn = (typeof BASKET_EDITABLE_COLUMNS)[number];

/** Basket line columns the owner edits on a draft (editCell). */
export const BASKET_LINE_EDITABLE_COLUMNS = Object.freeze([
  "weightPct",
  "leftOut",
  "strategy",
  "capQty",
] as const);
export type BasketLineEditableColumn =
  (typeof BASKET_LINE_EDITABLE_COLUMNS)[number];

export const ORDER_ENTRY_EDITABLE_COLUMNS = Object.freeze([
  "ric",
  "side",
  "ordType",
  "timeInForce",
  "quantity",
  "price",
  "stopPrice",
  "account",
  "strategy",
  "durationMins",
  "endTime",
  "participationPct",
] as const);
export type OrderEntryEditableColumn =
  (typeof ORDER_ENTRY_EDITABLE_COLUMNS)[number];

const pnlColumns = [
  { name: "realizedPnl", dataType: "double" },
  { name: "unrealizedPnl", dataType: "double" },
  { name: "totalPnl", dataType: "double" },
  {
    name: "grossExposure",
    dataType: "double",
    description: "Sum of |market value|.",
  },
  {
    name: "netExposure",
    dataType: "double",
    description: "Sum of signed market value (+long / -short).",
  },
] as const;

export const pnlHistory = defineTable({
  module: OMS_MODULE,
  name: "pnlHistory",
  keyField: "id",
  description:
    "Periodic P&L snapshots per position (rolling window); key 'account|ric|time' (see pnlHistoryKey). A row is written only when the position changed since its previous sample; read as a step series. P&L in instrument currency, *Usd columns converted.",
  columns: [
    { name: "id", dataType: "string" },
    { name: "account", dataType: "string" },
    { name: "ric", dataType: "string" },
    {
      name: "time",
      dataType: "epochtimestamp",
      description: "Sample time, aligned to oms.pnlHistoryIntervalMs.",
    },
    { name: "quantity", dataType: "long" },
    { name: "avgCost", dataType: "double" },
    { name: "markPx", dataType: "double" },
    { name: "marketValue", dataType: "double" },
    ...pnlColumns,
    { name: "totalPnlUsd", dataType: "double" },
    { name: "marketValueUsd", dataType: "double" },
    { name: "currency", dataType: "string" },
  ],
  links: [{ fromColumn: "account", toTable: "accounts", toColumn: "account" }],
});

export const accountPnlHistory = defineTable({
  module: OMS_MODULE,
  name: "accountPnlHistory",
  keyField: "id",
  description:
    "Periodic account totals, in USD (rolling window); key 'account|time' (see accountPnlHistoryKey).",
  columns: [
    { name: "id", dataType: "string" },
    { name: "account", dataType: "string" },
    {
      name: "time",
      dataType: "epochtimestamp",
      description: "Sample time, aligned to oms.pnlHistoryIntervalMs.",
    },
    {
      name: "positions",
      dataType: "int",
      description: "Positions with a non-zero quantity.",
    },
    ...pnlColumns,
  ],
  links: [{ fromColumn: "account", toTable: "accounts", toColumn: "account" }],
});

// ---------------------------------------------------------------- joins

/** Instrument grid: static + live prices. */
export const clientBots = defineTable({
  module: OMS_MODULE,
  name: "clientBots",
  keyField: "botId",
  description:
    "Simulated clients sending TWAP / VWAP / POV parent orders through the OMS (sim-admin only).",
  columns: [
    { name: "botId", dataType: "string", description: "CB<n>" },
    { name: "persona", dataType: "string", description: "ClientPersona" },
    { name: "account", dataType: "string" },
    {
      name: "paused",
      dataType: "boolean",
      description: "Sends no new orders; live parents keep working.",
    },
    { name: "sideMode", dataType: "string", description: "ClientSideMode" },
    {
      name: "ordersPerMin",
      dataType: "double",
      description: "Parent orders per minute (wall clock) at average activity.",
    },
    { name: "live", dataType: "int", description: "Working parent orders." },
    { name: "submitted", dataType: "long" },
    { name: "rejected", dataType: "long" },
    {
      name: "completed",
      dataType: "long",
      description: "Parents that finished (filled, cancelled or expired).",
    },
    { name: "filledQty", dataType: "long" },
    { name: "filledUsd", dataType: "double" },
    {
      name: "slippageBps",
      dataType: "double",
      description:
        "Average slippage against arrival, weighted by filled notional (> 0 = worse).",
    },
    { name: "lastOrderId", dataType: "string" },
    {
      name: "lastReject",
      dataType: "string",
      description: "Reason and text of the most recent reject.",
    },
    { name: "updated", dataType: "epochtimestamp" },
  ],
});

export const clientBotParams = defineTable({
  module: OMS_MODULE,
  name: "clientBotParams",
  keyField: "id",
  description:
    "One row per client bot parameter, with its spec (sim-admin only); key 'botId|name'.",
  columns: [
    { name: "id", dataType: "string" },
    { name: "botId", dataType: "string" },
    { name: "persona", dataType: "string" },
    { name: "account", dataType: "string" },
    { name: "name", dataType: "string" },
    {
      name: "type",
      dataType: "string",
      description: "number | integer | string | boolean",
    },
    { name: "value", dataType: "string" },
    { name: "min", dataType: "double", optional: true },
    { name: "max", dataType: "double", optional: true },
    { name: "unit", dataType: "string" },
    { name: "description", dataType: "string" },
    { name: "readOnly", dataType: "boolean" },
    {
      name: "baseline",
      dataType: "string",
      description: "Value when the bot was added.",
    },
    { name: "changed", dataType: "boolean" },
  ],
  links: [{ fromColumn: "botId", toTable: "clientBots", toColumn: "botId" }],
});

export const instrumentPrices = defineJoin({
  module: EXCHANGE_MODULE,
  name: "instrumentPrices",
  baseTable: instruments,
  joinTable: prices,
  left: "ric",
  right: "ric",
  type: "LeftOuterJoin",
  description: "instruments x prices on ric (instrument grid).",
});

/**
 * Positions with live prices. Cross-module: requires EXCHANGE and OMS modules
 * in the same VuuServer, with EXCHANGE registered first. When the OMS runs
 * standalone it maintains positions.markPx itself.
 */
export const positionPrices = defineJoin({
  module: OMS_MODULE,
  name: "positionPrices",
  baseTable: positions,
  joinTable: prices,
  left: "ric",
  right: "ric",
  type: "LeftOuterJoin",
  joinColumns: ["bid", "ask", "last", "change", "changePct", "phase"],
  description: "positions x prices on ric (live P&L view).",
});

/**
 * Order ticket drafts with live prices: the ticket's one subscription.
 * Edits on this join write the orderEntry columns (OrderEntryService).
 */
export const orderEntryPrices = defineJoin({
  module: OMS_MODULE,
  name: "orderEntryPrices",
  baseTable: orderEntry,
  joinTable: prices,
  left: "ric",
  right: "ric",
  type: "LeftOuterJoin",
  joinColumns: [
    "bid",
    "ask",
    "bidSize",
    "askSize",
    "last",
    "close",
    "change",
    "changePct",
    "phase",
    "timestamp",
  ],
  description: "orderEntry x prices on ric (the order ticket).",
});

/**
 * basketLines x prices on ric: the weights grid. Edits on this join write
 * the basketLines columns (BasketService).
 */
export const basketLinePrices = defineJoin({
  module: OMS_MODULE,
  name: "basketLinePrices",
  baseTable: basketLines,
  joinTable: prices,
  left: "ric",
  right: "ric",
  type: "LeftOuterJoin",
  joinColumns: ["bid", "ask", "last", "close", "change", "changePct", "phase"],
  description: "basketLines x prices on ric (the basket weights grid).",
});

export const exchangeTables = {
  instruments,
  prices,
  depth,
  trades,
  bars,
  bookSamples,
  bookOrders,
  bookEvents,
  bookStatus,
  simBooks,
  bots,
  botParams,
  simSamples,
  botHistory,
  botFills,
  simEvents,
  scenarios,
  scenarioRuns,
  simSession,
  timeSeriesBuckets,
  optionAnalytics,
  basketDefinitions,
  basketConstituents,
} as const;
/**
 * Limits by entity, for the setup's Tree view: one row per entity, and one
 * per RIC with limits of its own, below its entity. Each metric has four
 * columns (see LIMIT_TREE_METRICS): the row's own value, null when it sets
 * none; the value it has, own or inherited; its state (LimitCellState); and
 * the value in force that a pending change or a temporary increase replaces.
 * Edit sessions here keep the inherited values up to date. They are never
 * saved: the setup makes their changes in its limitSetup session.
 */
export const limitTree = defineTable({
  module: OMS_MODULE,
  name: "limitTree",
  keyField: "nodeId",
  description:
    "Limits by entity, as a tree: Firm, desks, accounts and RIC carve-outs, with a column per limit.",
  columns: [
    {
      name: "nodeId",
      dataType: "string",
      description: "entityId, or entityId:ric for one RIC.",
    },
    {
      name: "parentId",
      dataType: "string",
      description: "The row above (nodeId); blank for the Firm.",
    },
    { name: "entityId", dataType: "string" },
    {
      name: "ric",
      dataType: "string",
      description: "One RIC or underlying; blank for an entity.",
    },
    { name: "label", dataType: "string", description: "Id and name." },
    {
      name: "entityType",
      dataType: "string",
      description: "LimitEntityType, or RIC.",
    },
    {
      name: "enabled",
      dataType: "boolean",
      description: "false for a disabled account.",
    },
    {
      name: "pending",
      dataType: "int",
      description: "Limits in a change set, on this row and those below it.",
    },
    {
      name: "temporary",
      dataType: "int",
      description:
        "Temporary increases in force, on this row and those below it.",
    },
    ...LIMIT_TREE_METRICS.flatMap((m): ColumnDefinition[] => [
      { name: m.column, dataType: "double", optional: true },
      { name: m.effectiveColumn, dataType: "double", optional: true },
      { name: m.stateColumn, dataType: "string" },
      { name: m.wasColumn, dataType: "double", optional: true },
    ]),
  ],
});

export const omsTables = {
  accounts,
  parentOrders,
  childOrders,
  fills,
  positions,
  pnlHistory,
  accountPnlHistory,
  clientBots,
  clientBotParams,
  orderEntry,
  baskets,
  basketLines,
  limitEntities,
  limits,
  limitUtilisation,
  limitBreaches,
  limitBreachEvents,
  limitRequests,
  killSwitches,
  limitOverrides,
  limitSetup,
  limitChangeSets,
  limitChanges,
  limitTemplates,
  limitTemplateLimits,
  limitTemplateUses,
  limitTree,
} as const;
export const tradingTables = { ...exchangeTables, ...omsTables } as const;
export const tradingJoins = {
  instrumentPrices,
  positionPrices,
  orderEntryPrices,
  basketLinePrices,
} as const;

export type TradingTableName = keyof typeof tradingTables;
export type TradingJoinName = keyof typeof tradingJoins;

export type InstrumentRow = RowOf<typeof instruments>;
export type BasketDefinitionRow = RowOf<typeof basketDefinitions>;
export type BasketConstituentRow = RowOf<typeof basketConstituents>;
export type PriceRow = RowOf<typeof prices>;
export type DepthRow = RowOf<typeof depth>;
export type TradeRow = RowOf<typeof trades>;
export type AccountRow = RowOf<typeof accounts>;
export type ParentOrderRow = RowOf<typeof parentOrders>;
export type ChildOrderRow = RowOf<typeof childOrders>;
export type FillRow = RowOf<typeof fills>;
export type PositionRow = RowOf<typeof positions>;
export type OrderEntryRow = RowOf<typeof orderEntry>;
export type BasketRow = RowOf<typeof baskets>;
export type BasketLineRow = RowOf<typeof basketLines>;
export type BarRow = RowOf<typeof bars>;
export type BookSampleRow = RowOf<typeof bookSamples>;
export type TimeSeriesBucketRow = RowOf<typeof timeSeriesBuckets>;
export type OptionAnalyticsRow = RowOf<typeof optionAnalytics>;
export type BookOrderRow = RowOf<typeof bookOrders>;
export type BookEventRow = RowOf<typeof bookEvents>;
export type BookStatusRow = RowOf<typeof bookStatus>;
export type SimBookRow = RowOf<typeof simBooks>;
export type BotRow = RowOf<typeof bots>;
export type BotParamRow = RowOf<typeof botParams>;
export type SimSampleRow = RowOf<typeof simSamples>;
export type BotHistoryRow = RowOf<typeof botHistory>;
export type BotFillRow = RowOf<typeof botFills>;
export type SimEventRow = RowOf<typeof simEvents>;
export type ScenarioRow = RowOf<typeof scenarios>;
export type ScenarioRunRow = RowOf<typeof scenarioRuns>;
export type SimSessionRow = RowOf<typeof simSession>;
export type PnlHistoryRow = RowOf<typeof pnlHistory>;
export type AccountPnlHistoryRow = RowOf<typeof accountPnlHistory>;
