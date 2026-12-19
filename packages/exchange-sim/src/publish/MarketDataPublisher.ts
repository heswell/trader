import type { DepthLevel } from "@heswell/hft-limit-order-book";
import {
  contractMultiplierOf,
  depth as depthDef,
  depthKey,
  InstrumentType,
  instruments as instrumentsDef,
  prices as pricesDef,
  Side,
  TradingPhase,
  trades as tradesDef,
} from "@heswell/trading-schemas";
import type { InstrumentBook } from "../engine/InstrumentBook";
import { ratiosAt } from "../reference/fundamentals";
import type { InstrumentDef } from "../reference/instruments";
import { BarAggregator, type BarOptions } from "./BarAggregator";
import { BookL3Publisher, type BookL3Options } from "./BookL3Publisher";
import { BookSampler, type BookSampleOptions } from "./BookSampler";
import { type PublishTable, RowLayout, type RowValue, round } from "./rows";
import { TradeRingBuffer } from "./TradeRingBuffer";

export type { PublishTable, RowValue } from "./rows";

export interface ExchangeTables {
  instruments: PublishTable;
  prices: PublishTable;
  depth: PublishTable;
  trades: PublishTable;
  /** OHLCV bars; omit (or disable in options) to skip bar aggregation. */
  bars?: PublishTable;
  /** Periodic book snapshots; omit (or disable in options) to skip sampling. */
  bookSamples?: PublishTable;
  /** L3 resting orders; omit (or disable in options) to skip. */
  bookOrders?: PublishTable;
  /** L3 event tape; omit (or disable in options) to skip. */
  bookEvents?: PublishTable;
  /** L3 snapshot marker per instrument; written with bookOrders. */
  bookStatus?: PublishTable;
  /** Sim-admin tables; all three or none (see SimAdminPublisher). */
  simBooks?: PublishTable;
  bots?: PublishTable;
  botParams?: PublishTable;
  simSamples?: PublishTable;
  botHistory?: PublishTable;
  botFills?: PublishTable;
  simEvents?: PublishTable;
  scenarios?: PublishTable;
  scenarioRuns?: PublishTable;
  simSession?: PublishTable;
  /** Time-series subscriptions' M4 buckets (see TimeSeriesBucketPublisher). */
  timeSeriesBuckets?: PublishTable;
  /** Option values and Greeks; omit to skip (see OptionAnalyticsPublisher). */
  optionAnalytics?: PublishTable;
  /** Basket reference data; both or neither (see publishBaskets). */
  basketDefinitions?: PublishTable;
  basketConstituents?: PublishTable;
}

export interface PublisherOptions {
  /** Bar aggregation (needs `tables.bars`); omit or no intervals = off. */
  bars?: BarOptions;
  /** Book sampling (needs `tables.bookSamples`); omit or intervalMs 0 = off. */
  bookSamples?: BookSampleOptions;
  /** L3 data (needs `tables.bookOrders` / `tables.bookEvents`); omit = off. */
  l3?: BookL3Options;
}

/** A trade as it appears on the public tape. */
export interface TapeTrade {
  tradeId: string;
  ric: string;
  price: number;
  size: number;
  aggressorSide: Side;
  timestamp: number;
  seq: number;
}

export interface PublisherStats {
  flushes: number;
  /** instruments + initial prices rows written at load. */
  staticRows: number;
  priceUpdates: number;
  depthUpdates: number;
  tradeInserts: number;
  tradeEvictions: number;
  barInserts: number;
  barUpdates: number;
  barEvictions: number;
  sampleInserts: number;
  sampleEvictions: number;
  bookOrderUpdates: number;
  bookStatusUpdates: number;
  bookEventInserts: number;
  bookEventEvictions: number;
}

interface PublishedLevel {
  price: number;
  size: number;
  count: number;
  cum: number;
}

interface PublishedPrice {
  bid: number | null;
  ask: number | null;
  bidSize: number | null;
  askSize: number | null;
  last: number | null;
  volume: number;
  phase: string;
}

interface BookState {
  bids: PublishedLevel[];
  asks: PublishedLevel[];
  bidKeys: string[];
  askKeys: string[];
  price?: PublishedPrice;
}

/**
 * Publishes simulator state to the EXCHANGE tables. Book changes are
 * coalesced: each flush publishes the current state of every dirty book
 * once (prices row + depth delta), then appends the trades since the last
 * flush to the ring-buffered tape.
 */
export class MarketDataPublisher {
  readonly stats: PublisherStats = {
    flushes: 0,
    staticRows: 0,
    priceUpdates: 0,
    depthUpdates: 0,
    tradeInserts: 0,
    tradeEvictions: 0,
    barInserts: 0,
    barUpdates: 0,
    barEvictions: 0,
    sampleInserts: 0,
    sampleEvictions: 0,
    bookOrderUpdates: 0,
    bookStatusUpdates: 0,
    bookEventInserts: 0,
    bookEventEvictions: 0,
  };
  /** Bar aggregation, when enabled. */
  readonly bars: BarAggregator | undefined;
  /** L3 orders / events, when enabled; the simulator attaches it to the books. */
  readonly l3: BookL3Publisher | undefined;
  /** Book sampling, when enabled. */
  readonly bookSamples: BookSampler | undefined;
  readonly #ring: TradeRingBuffer;
  readonly #pendingTrades: TapeTrade[] = [];
  readonly #books = new Map<InstrumentBook, BookState>();
  /** Continuation ric -> the contract it mirrors. */
  readonly #aliasOf = new Map<string, string>();
  /** Contract ric -> continuations mirroring it. */
  readonly #aliases = new Map<string, Set<string>>();
  /** Last prices row written per book, for mirroring onto continuations. */
  readonly #lastPriceRows = new Map<string, RowValue[]>();
  /** Last published level + phase per index ric. */
  readonly #indexLevels = new Map<string, { last: number; phase: string }>();
  /** Last theoretical quote + phase per quote-only option ric. */
  readonly #quotes = new Map<
    string,
    { bid: number | undefined; ask: number | undefined; phase: string }
  >();
  readonly #prices: RowLayout<typeof pricesDef>;
  readonly #depth: RowLayout<typeof depthDef>;
  readonly #trades: RowLayout<typeof tradesDef>;

  constructor(
    readonly tables: ExchangeTables,
    readonly depthLevels: number,
    tradesCapacity: number,
    options: PublisherOptions = {},
  ) {
    this.#ring = new TradeRingBuffer(tradesCapacity);
    if (tables.bars && options.bars && options.bars.intervals.length > 0) {
      this.bars = new BarAggregator(tables.bars, options.bars, this.stats);
    }
    if (
      tables.bookSamples &&
      options.bookSamples &&
      options.bookSamples.intervalMs > 0
    ) {
      this.bookSamples = new BookSampler(
        tables.bookSamples,
        options.bookSamples,
        this.stats,
      );
    }
    if (options.l3) {
      const l3 = new BookL3Publisher(tables, options.l3, this.stats);
      if (l3.enabled) this.l3 = l3;
    }
    this.#prices = new RowLayout(tables.prices, pricesDef, null);
    this.#depth = new RowLayout(tables.depth, depthDef);
    this.#trades = new RowLayout(tables.trades, tradesDef);
  }

  get tradesBuffered() {
    return this.#ring.size;
  }

  /** Static rows: every listed instrument plus an initial CLOSED prices row. */
  loadInstruments(
    all: readonly InstrumentDef[],
    isSimulated: (ric: string) => boolean,
  ) {
    for (const instrument of all)
      this.addInstrument(instrument, isSimulated(instrument.ric));
  }

  #instrumentRow(instrument: InstrumentDef, simulated: boolean) {
    const layout = new RowLayout(this.tables.instruments, instrumentsDef);
    const { idx } = layout;
    const row = layout.row();
    row[idx.ric] = instrument.ric;
    row[idx.description] = instrument.description;
    row[idx.currency] = instrument.currency;
    row[idx.exchange] = instrument.exchange;
    row[idx.sector] = instrument.sector;
    const f = instrument.fundamentals;
    row[idx.sharesOutstanding] = f?.sharesOutstanding ?? null;
    row[idx.eps] = f?.eps ?? null;
    row[idx.bookValuePerShare] = f?.bookValuePerShare ?? null;
    row[idx.dividendPerShare] = f?.dividendPerShare ?? null;
    row[idx.roe] = f?.roe ?? null;
    row[idx.instrumentType] =
      instrument.instrumentType ?? InstrumentType.Equity;
    row[idx.underlying] = instrument.underlying ?? "";
    row[idx.expiry] = instrument.expiry ?? 0;
    row[idx.settlementPrice] = instrument.settlementPrice ?? 0;
    row[idx.contract] = instrument.contract ?? "";
    row[idx.putCall] = instrument.putCall ?? "";
    row[idx.strike] = instrument.strike ?? null;
    row[idx.liquid] = instrument.liquid ?? null;
    row[idx.contractMultiplier] = contractMultiplierOf(instrument);
    row[idx.tickSize] = instrument.tickSize;
    row[idx.tickBands] = instrument.tickBands;
    row[idx.lotSize] = instrument.lotSize;
    row[idx.priceDecimals] = instrument.priceDecimals;
    row[idx.refPrice] = instrument.refPrice;
    row[idx.simulated] = simulated;
    return row;
  }

  /** One instrument's static row plus an initial CLOSED prices row. */
  addInstrument(instrument: InstrumentDef, simulated: boolean) {
    this.tables.instruments.insert(this.#instrumentRow(instrument, simulated));
    // Every instrument gets a prices row up front so both tables share the
    // universe order; simulated rows are overwritten by the first flush.
    const price = this.#prices.row();
    price[this.#prices.idx.ric] = instrument.ric;
    price[this.#prices.idx.close] = instrument.refPrice;
    price[this.#prices.idx.phase] = TradingPhase.Closed;
    this.#setRatios(price, instrument, instrument.refPrice);
    this.tables.prices.insert(price);
    this.stats.staticRows += 2;
  }

  /** Rewrite an instrument's static row (e.g. a future's settlement price). */
  updateInstrument(instrument: InstrumentDef, simulated: boolean) {
    const rowIdx = this.tables.instruments.rowIndexAtKey(instrument.ric);
    const row = this.#instrumentRow(instrument, simulated);
    if (rowIdx < 0) this.tables.instruments.insert(row);
    else this.tables.instruments.update(rowIdx, row);
  }

  /**
   * Historical trades straight into the trades table (oldest first), before
   * live trading: not into bars, which keep their own backfill.
   */
  seedTrades(trades: Iterable<TapeTrade>) {
    for (const trade of trades) this.#pendingTrades.push(trade);
    this.#publishTrades();
  }

  addTrade(trade: TapeTrade) {
    this.#pendingTrades.push(trade);
    this.bars?.addTrade(trade.ric, trade.price, trade.size, trade.timestamp);
  }

  flush(books: Iterable<InstrumentBook>, now: number) {
    this.stats.flushes++;
    for (const book of books) {
      if (book.dirty) this.publishBook(book, now);
    }
    this.#publishTrades();
    this.l3?.flush();
    this.bars?.flush(now);
    const sampler = this.bookSamples;
    if (sampler?.due(now)) {
      const time = sampler.sampleTime(now);
      for (const [book, state] of this.#books) {
        sampler.sample(book.ric, time, state.bids, state.asks);
      }
    }
  }

  publishBook(book: InstrumentBook, now: number) {
    book.dirty = false;
    let state = this.#books.get(book);
    if (!state) {
      state = this.#initBook(book);
      this.#books.set(book, state);
    }
    const [asks, bids] = book.book.depthDetailed(this.depthLevels);
    this.#publishSide(book, Side.Buy, bids, state.bids, state.bidKeys);
    this.#publishSide(book, Side.Sell, asks, state.asks, state.askKeys);
    this.#publishPrice(book, state, bids[0], asks[0], now);
  }

  #initBook(book: InstrumentBook): BookState {
    const keys = (side: Side) =>
      Array.from({ length: this.depthLevels }, (_, level) =>
        depthKey(book.ric, side, level),
      );
    return {
      bids: [],
      asks: [],
      bidKeys: keys(Side.Buy),
      askKeys: keys(Side.Sell),
    };
  }

  #publishSide(
    book: InstrumentBook,
    side: Side,
    levels: DepthLevel[],
    published: PublishedLevel[],
    keys: string[],
  ) {
    const table = this.tables.depth;
    const { idx } = this.#depth;
    const seq = book.seq;
    let cum = 0;
    const n = Math.max(levels.length, published.length);
    for (let level = 0; level < n; level++) {
      const next = levels[level];
      const prev = published[level];
      if (next === undefined) {
        table.delete(keys[level]);
        this.stats.depthUpdates++;
        continue;
      }
      cum += next.size;
      if (
        prev !== undefined &&
        prev.price === next.price &&
        prev.size === next.size &&
        prev.count === next.count &&
        prev.cum === cum
      ) {
        continue;
      }
      const row = this.#depth.row();
      row[idx.id] = keys[level];
      row[idx.ric] = book.ric;
      row[idx.side] = side;
      row[idx.level] = level;
      row[idx.price] = next.price;
      row[idx.size] = next.size;
      row[idx.cumSize] = cum;
      row[idx.orderCount] = next.count;
      row[idx.seq] = seq;
      if (prev === undefined) {
        table.insert(row);
      } else {
        table.update(table.rowIndexAtKey(keys[level]), row);
      }
      this.stats.depthUpdates++;
    }
    published.length = levels.length;
    cum = 0;
    for (let level = 0; level < levels.length; level++) {
      const { price, size, count } = levels[level];
      cum += size;
      published[level] = { price, size, count, cum };
    }
  }

  #publishPrice(
    book: InstrumentBook,
    state: BookState,
    bestBid: DepthLevel | undefined,
    bestAsk: DepthLevel | undefined,
    now: number,
  ) {
    const { stats, instrument } = book;
    const next: PublishedPrice = {
      bid: bestBid?.price ?? null,
      ask: bestAsk?.price ?? null,
      bidSize: bestBid?.size ?? null,
      askSize: bestAsk?.size ?? null,
      last: stats.tradeCount ? stats.last : null,
      volume: stats.volume,
      phase: book.phase,
    };
    const prev = state.price;
    if (
      prev &&
      prev.bid === next.bid &&
      prev.ask === next.ask &&
      prev.bidSize === next.bidSize &&
      prev.askSize === next.askSize &&
      prev.last === next.last &&
      prev.volume === next.volume &&
      prev.phase === next.phase
    ) {
      return;
    }
    state.price = next;
    const decimals = instrument.priceDecimals;
    const close = instrument.refPrice;
    const traded = stats.tradeCount > 0;
    const change = traded ? round(stats.last - close, decimals) : null;
    const { idx } = this.#prices;
    const row = this.#prices.row();
    row[idx.ric] = book.ric;
    row[idx.bid] = next.bid;
    row[idx.ask] = next.ask;
    row[idx.bidSize] = next.bidSize;
    row[idx.askSize] = next.askSize;
    if (traded) {
      row[idx.last] = stats.last;
      row[idx.lastSize] = stats.lastSize;
      row[idx.open] = stats.open;
      row[idx.high] = stats.high;
      row[idx.low] = stats.low;
      row[idx.vwap] = round(stats.turnover / stats.volume, decimals + 2);
      row[idx.changePct] = round((100 * (change as number)) / close, 4);
    }
    row[idx.close] = close;
    row[idx.volume] = stats.volume;
    row[idx.turnover] = round(stats.turnover, 2);
    row[idx.change] = change;
    row[idx.phase] = book.phase;
    row[idx.seq] = book.seq;
    row[idx.timestamp] = now;
    this.#setRatios(row, instrument, traded ? stats.last : close);
    this.#writePrices(row);
    this.#lastPriceRows.set(book.ric, row);
    for (const alias of this.#aliases.get(book.ric) ?? [])
      this.#writePrices(row, alias);
  }

  /** Screening ratios at `px` (equities only; others keep null). */
  #setRatios(row: RowValue[], instrument: InstrumentDef, px: number) {
    const ratios = ratiosAt(instrument, px);
    if (!ratios) return;
    const { idx } = this.#prices;
    row[idx.marketCapUsd] = ratios.marketCapUsd;
    row[idx.pe] = ratios.pe;
    row[idx.pb] = ratios.pb;
    row[idx.dividendYield] = ratios.dividendYield;
  }

  /** Upsert a prices row, under another ric when mirroring a continuation. */
  #writePrices(row: RowValue[], ric?: string) {
    const { idx } = this.#prices;
    const written = ric === undefined ? row : row.slice();
    if (ric !== undefined) written[idx.ric] = ric;
    const table = this.tables.prices;
    const rowIdx = table.rowIndexAtKey(written[idx.ric] as string);
    if (rowIdx === -1) table.insert(written);
    else table.update(rowIdx, written);
    this.stats.priceUpdates++;
  }

  /**
   * Point continuation `alias` (AZNc1) at `contract`: its prices row
   * mirrors the contract's from now on, starting with the last one written.
   */
  setAlias(alias: string, contract: string) {
    const prev = this.#aliasOf.get(alias);
    if (prev === contract) return;
    if (prev !== undefined) this.#aliases.get(prev)?.delete(alias);
    this.#aliasOf.set(alias, contract);
    let set = this.#aliases.get(contract);
    if (!set) {
      set = new Set();
      this.#aliases.set(contract, set);
    }
    set.add(alias);
    const last = this.#lastPriceRows.get(contract);
    if (last) this.#writePrices(last, alias);
  }

  /**
   * An index's prices row: its level as `last` (no bid / ask / volume),
   * change against the base level as `close`. Only written when the
   * rounded level or the phase changes.
   */
  publishIndex(
    instrument: InstrumentDef,
    level: number,
    phase: string,
    now: number,
  ) {
    const decimals = instrument.priceDecimals;
    const last = round(level, decimals);
    const prev = this.#indexLevels.get(instrument.ric);
    if (prev && prev.last === last && prev.phase === phase) return;
    this.#indexLevels.set(instrument.ric, { last, phase });
    const close = instrument.refPrice;
    const change = round(last - close, decimals);
    const { idx } = this.#prices;
    const row = this.#prices.row();
    row[idx.ric] = instrument.ric;
    row[idx.last] = last;
    row[idx.close] = close;
    row[idx.change] = change;
    row[idx.changePct] = round((100 * change) / close, 4);
    row[idx.phase] = phase;
    row[idx.timestamp] = now;
    const table = this.tables.prices;
    const rowIdx = table.rowIndexAtKey(instrument.ric);
    if (rowIdx === -1) table.insert(row);
    else table.update(rowIdx, row);
    this.stats.priceUpdates++;
  }

  /**
   * A quote-only option's prices row: a theoretical bid / ask (no sizes, no
   * trades; neither once it has expired), close at the listing price. Only
   * written when the quote or the phase changes.
   */
  publishQuote(
    instrument: InstrumentDef,
    bid: number | undefined,
    ask: number | undefined,
    phase: string,
    now: number,
  ) {
    const prev = this.#quotes.get(instrument.ric);
    if (prev && prev.bid === bid && prev.ask === ask && prev.phase === phase)
      return;
    this.#quotes.set(instrument.ric, { bid, ask, phase });
    const { idx } = this.#prices;
    const row = this.#prices.row();
    row[idx.ric] = instrument.ric;
    row[idx.bid] = bid ?? null;
    row[idx.ask] = ask ?? null;
    row[idx.close] = instrument.refPrice;
    row[idx.phase] = phase;
    row[idx.timestamp] = now;
    this.#writePrices(row);
  }

  /** Stop mirroring quotes for `ric` (it has a book now). */
  dropQuote(ric: string) {
    this.#quotes.delete(ric);
  }

  #publishTrades() {
    const pending = this.#pendingTrades;
    if (pending.length === 0) return;
    const table = this.tables.trades;
    const { idx } = this.#trades;
    for (let i = 0; i < pending.length; i++) {
      const trade = pending[i];
      const row = this.#trades.row();
      row[idx.tradeId] = trade.tradeId;
      row[idx.ric] = trade.ric;
      row[idx.price] = trade.price;
      row[idx.size] = trade.size;
      row[idx.aggressorSide] = trade.aggressorSide;
      row[idx.timestamp] = trade.timestamp;
      row[idx.seq] = trade.seq;
      const evicted = this.#ring.push(trade.tradeId);
      if (evicted !== undefined) {
        table.delete(evicted);
        this.stats.tradeEvictions++;
      }
      table.insert(row);
      this.stats.tradeInserts++;
    }
    pending.length = 0;
  }

  /** Total rows touched, derived from the per-table counters. */
  get totalUpdates() {
    const s = this.stats;
    return (
      s.staticRows +
      s.priceUpdates +
      s.depthUpdates +
      s.tradeInserts +
      s.tradeEvictions +
      s.barInserts +
      s.barUpdates +
      s.barEvictions +
      s.sampleInserts +
      s.sampleEvictions +
      s.bookOrderUpdates +
      s.bookStatusUpdates +
      s.bookEventInserts +
      s.bookEventEvictions
    );
  }
}
