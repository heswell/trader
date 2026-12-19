import {
  AlgoStrategy,
  type AmendOrderRequest,
  canAmend,
  canCancel,
  type CancelAllRequest,
  contractMultiplierOf,
  type CreateOrderRequest,
  ExecType,
  type InstrumentStatic,
  InstrumentType,
  isStopOrdType,
  isStopTriggered,
  isTerminalStatus,
  isWorkingStatus,
  LimitMetric,
  Liquidity,
  type OrderReject,
  OrdStatus,
  OrdType,
  positionKey,
  RejectReason,
  sessionClosedSince,
  Side,
  TimeInForce,
  TradingPhase,
  UNSCHEDULED,
  usdPerUnit,
  validateAmend,
} from "@heswell/trading-schemas";
import type { ExecutionReport, MarketTrade } from "@heswell/exchange-sim";
import { type Timer, TimerRegistry } from "@heswell/trading-metrics";
import {
  AlgoContainer,
  type AlgoParent,
  isAlgoParent,
} from "../algo/AlgoContainer";
import { type AlgoState, resolveAlgoParams } from "../algo/params";
import type { SliceRequest } from "../algo/planSlice";
import {
  newOrderState,
  type OrderEvent,
  OrderStateError,
  type OrderState,
  reduceOrder,
} from "../domain/orderState";
import {
  applyFill,
  FLAT_POSITION,
  markPosition,
  type PositionGreeks,
  type PositionMarks,
  type PositionState,
  positionGreeks,
} from "../domain/positionMath";
import { type AccessScope, canSeeAccount } from "../permissions/access";
import {
  type LimitBook,
  limitBookFor,
  orderLimits,
  totalLimits,
} from "../limits/LimitBook";
import type { Account } from "../reference/accounts";
import type { OrderPeak } from "../limits/utilisation";
import {
  deltaUsdPerUnit,
  expectedPrice,
  type LimitCheck,
  preTradeRisk,
  referencePrice,
} from "../risk/preTradeRisk";
import type { OmsGateway } from "./gateway";

export interface OrderInfo {
  orderId: string;
  clOrdId?: string;
  trader: string;
  account: string;
  ric: string;
  side: Side;
  ordType: OrdType;
  timeInForce: TimeInForce;
  currency: string;
  created: number;
  lastUpdate: number;
  state: OrderState;
}

export interface ParentOrder extends OrderInfo {
  /** DMA child (the only child of a DMA order). */
  childOrderId?: string;
  /** How the order is worked; undefined (older state) = DMA. */
  strategy?: AlgoStrategy;
  /** Algo settings and progress (all strategies but DMA). */
  algo?: AlgoState;
  /** Children created so far (child ids are `${orderId}-${n}`). */
  childSeq?: number;
  /** Mid (else last / reference price) when the order was created; 0 = none. */
  arrivalPrice?: number;
  /** OMS clock time of the first fill. */
  firstFillAt?: number;
  /** OMS clock time the order became fully FILLED. */
  completedAt?: number;
  /** STOP / STOP_LIMIT trigger price. */
  stopPrice?: number;
  /** STOP / STOP_LIMIT: OMS clock time the stop triggered (child sent). */
  triggeredAt?: number;
  /** The basket that sent it. */
  basketId?: string;
}

/**
 * A STOP / STOP_LIMIT the OMS is still holding: not triggered, no child at
 * the exchange yet.
 */
export const isWaitingStop = (parent: ParentOrder) =>
  isStopOrdType(parent.ordType) &&
  parent.triggeredAt === undefined &&
  !isTerminalStatus(parent.state.status);

/** The exchange order type a triggered stop is sent as. */
const triggeredOrdType = (ordType: OrdType) =>
  ordType === OrdType.Stop
    ? OrdType.Market
    : ordType === OrdType.StopLimit
      ? OrdType.Limit
      : ordType;

/**
 * Execution quality of a parent order versus its arrival price. Slippage is
 * signed so positive = worse than arrival (bought above / sold below), in
 * basis points of arrivalPrice; 0 until filled or without an arrival price.
 * Times are ms from creation; 0 = not (yet) reached.
 */
export const executionQuality = (
  parent: Pick<
    ParentOrder,
    "side" | "created" | "arrivalPrice" | "firstFillAt" | "completedAt"
  > & { state: Pick<OrderState, "cumQty" | "avgPx"> },
) => {
  const arrival = parent.arrivalPrice ?? 0;
  const { cumQty, avgPx } = parent.state;
  let slippageBps = 0;
  if (arrival > 0 && cumQty > 0) {
    const diff = parent.side === Side.Buy ? avgPx - arrival : arrival - avgPx;
    slippageBps = Math.round((diff / arrival) * 1e6) / 100;
  }
  const since = (time?: number) =>
    time === undefined ? 0 : Math.max(0, time - parent.created);
  return {
    arrivalPrice: arrival,
    slippageBps,
    timeToFirstFill: since(parent.firstFillAt),
    timeToComplete: since(parent.completedAt),
  };
};

const orderInfo = (order: OrderInfo): OrderInfo => ({
  orderId: order.orderId,
  clOrdId: order.clOrdId,
  trader: order.trader,
  account: order.account,
  ric: order.ric,
  side: order.side,
  ordType: order.ordType,
  timeInForce: order.timeInForce,
  currency: order.currency,
  created: order.created,
  lastUpdate: order.lastUpdate,
  state: order.state,
});

export interface ChildOrder extends OrderInfo {
  parentOrderId: string;
  exchangeOrderId?: string;
  /** clOrdId currently live at the exchange (changes on amend / cancel). */
  exchangeClOrdId: string;
  requestSeq: number;
  /** Cancel sent by endOfDay: the CANCELLED report is recorded as EXPIRED. */
  expiring?: boolean;
  /** Reject of the last amend / cancel request, for the synchronous RPC result. */
  lastRequestReject?: OrderReject;
  /** Sequence of the last exchange exec id (`E<n>`) applied (replay is idempotent). */
  lastExecSeq?: number;
}

export interface Fill {
  execId: string;
  orderId: string;
  childOrderId: string;
  tradeId: string;
  account: string;
  trader: string;
  ric: string;
  side: Side;
  quantity: number;
  price: number;
  notional: number;
  currency: string;
  liquidity: string;
  timestamp: number;
}

export interface Position extends PositionState, PositionMarks, PositionGreeks {
  id: string;
  account: string;
  ric: string;
  currency: string;
  /** Instrument static, denormalised so positions can group by it. */
  exchange: string;
  sector: string;
  /** InstrumentType of the ric (EQUITY / FUTURE / OPTION). */
  instrumentType: string;
  /** Futures and options: ric of the underlying; a stock's own ric. */
  underlying: string;
  /** marketValue converted to USD with the instrument's usdPerPriceUnit. */
  marketValueUsd: number;
  /** totalPnl converted to USD with the instrument's usdPerPriceUnit. */
  totalPnlUsd: number;
  lastUpdate: number;
}

/** Receives every row change; OmsModule writes them to the Vuu tables. */
export interface OmsSink {
  account?(row: Account): void;
  parentOrder?(row: Record<string, unknown>): void;
  childOrder?(row: Record<string, unknown>): void;
  fill?(row: Fill): void;
  position?(row: Position): void;
  limitOverride?(row: LimitOverrideRow): void;
  /** Finished orders and fills are no longer kept (see removeFinished). */
  removed?(keys: RemovedKeys): void;
}

/** Keys of rows removed from the engine. */
export interface RemovedKeys {
  parentOrders: string[];
  childOrders: string[];
  fills: string[];
}

/** A row of the limitOverrides table: one limit an order was sent over. */
export interface LimitOverrideRow {
  overrideId: string;
  time: number;
  user: string;
  account: string;
  ric: string;
  side: string;
  quantity: number;
  orderId: string;
  clOrdId: string;
  limitKey: string;
  entityId: string;
  metric: string;
  before: number;
  after: number;
  soft: number;
  hard: number;
  utilisation: number;
  reason: string;
  note: string;
}

/** Who is making a request. access undefined = unrestricted (internal flow, tests). */
export interface RequestContext {
  user: string;
  access?: AccessScope;
  /** A basket line's order: tagged with the basket (parentOrders.basketId). */
  basketId?: string;
}

export type OmsResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: RejectReason; text: string; orderId?: string };

const fail = <T>(
  reason: RejectReason,
  text: string,
  orderId?: string,
): OmsResult<T> => ({ ok: false, reason, text, orderId });

/** Persisted OMS state (see docs/persistence.md). */
export interface OmsState {
  version: 1;
  orderSeq: number;
  parents: ParentOrder[];
  children: ChildOrder[];
  fills: Fill[];
  positions: Position[];
  /** Registered state (see `OmsEngine.registerState`), by name. */
  extensions?: Record<string, unknown>;
}

/** State kept beside the orders: exported, journaled and restored with them. */
export interface OmsStateExtension {
  exportState(): unknown;
  restoreState(state: unknown): void;
}

/**
 * One OMS journal entry: the latest version of every row changed since the
 * previous batch (rows are upserts; fills are appended, keyed by execId).
 */
export interface OmsJournalBatch {
  orderSeq: number;
  parents?: ParentOrder[];
  children?: ChildOrder[];
  fills?: Fill[];
  positions?: Position[];
  /** The whole of each registered state that changed (latest wins). */
  extensions?: Record<string, unknown>;
}

export type OmsJournal = (batch: OmsJournalBatch) => void;

/** Outcome of `reconcile` (all problems are also logged). */
export interface ReconcileResult {
  /** Children resolved because the request they were waiting on was lost. */
  resolved: string[];
  /** Working children with no live exchange order, expired. */
  expired: string[];
  /** Live exchange orders no OMS child owns (exchange order ids). */
  orphans: string[];
  /** Human-readable discrepancies. */
  discrepancies: string[];
}

/** What reconcile needs to know about the exchange. */
export interface ExchangeView {
  getOrder(exchangeOrderId: string): ExecutionReport | undefined;
  liveOrders(): Iterable<ExecutionReport>;
}

const execSeqOf = (execId: string) => {
  const n = Number(execId.slice(1));
  return Number.isFinite(n) ? n : undefined;
};

/** Days since the epoch, UTC: when per-day order peaks reset. */
const utcDay = (time: number) => Math.floor(time / 86_400_000);

const childRecord = ({ lastRequestReject: _, ...child }: ChildOrder) =>
  child as ChildOrder;

export interface OmsEngineOptions {
  gateway: OmsGateway;
  accounts: readonly Account[];
  clock?: () => number;
  sink?: OmsSink;
  collarPct?: number;
  restrictedRics?: Iterable<string>;
  log?: (message: string) => void;
  /** Algo timer interval: how often algo orders are re-sliced (ms). */
  algoSliceMs?: number;
  /**
   * The limits pre-trade risk checks orders against; default: the accounts'
   * entity tree with each account's own limits.
   */
  limits?: LimitBook;
}

/**
 * Transport-independent OMS core: pre-trade risk, parent -> child routing to
 * the exchange gateway (one child for DMA, many for algo orders run by the
 * AlgoContainer), execution report handling and positions.
 */
export class OmsEngine {
  readonly accounts = new Map<string, Account>();
  readonly parents = new Map<string, ParentOrder>();
  readonly children = new Map<string, ChildOrder>();
  readonly fills: Fill[] = [];
  readonly positions = new Map<string, Position>();
  readonly restricted: Set<string>;
  /** The limits pre-trade risk checks orders against. */
  readonly limits: LimitBook;
  collarPct: number;
  /**
   * Hot-path timers (requests, risk, execution reports, order lifecycle),
   * untimed until the server sets a mode (metrics.timers).
   */
  readonly timers = new TimerRegistry();
  /** Plain counters, read by the metrics source. */
  readonly stats = {
    /** Execution reports already applied (exec seq <= the child's last). */
    duplicateReports: 0,
    /** Execution reports for no known child order. */
    unknownReports: 0,
    /** Order events the state machine refused (OrderStateError), logged and ignored. */
    stateErrorsIgnored: 0,
  };
  /** Rejected createOrder / amendOrder / cancelOrder requests, by reason. */
  readonly rejects = new Map<string, number>();
  /** Child orders the exchange rejected, by reason. */
  readonly exchangeRejects = new Map<string, number>();
  readonly #timing: Record<
    | "createOrder"
    | "amendOrder"
    | "cancelOrder"
    | "risk"
    | "executionReport"
    | "childAck"
    | "firstFill",
    Timer
  >;
  /** Set while journaled reports are replayed (no lifecycle latencies). */
  #replaying = false;

  #gateway: OmsGateway;
  #clock: () => number;
  #sink: OmsSink;
  #log: (message: string) => void;
  #orderSeq = 0;
  #byClOrdId = new Map<string, ChildOrder>();
  #byExchangeId = new Map<string, ChildOrder>();
  #clOrdIdsByTrader = new Map<string, Set<string>>();
  #unsubscribe: () => void;
  #fillListeners = new Set<(fill: Fill) => void>();
  #observers = new Set<OmsSink>();
  #journal: OmsJournal | undefined;
  #extensions = new Map<string, OmsStateExtension>();
  #dirtyExtensions = new Set<string>();
  #dirtyParents = new Set<ParentOrder>();
  #dirtyChildren = new Set<ChildOrder>();
  #dirtyPositions = new Set<Position>();
  #newFills: Fill[] = [];
  #flushScheduled = false;
  #childrenByParent = new Map<string, ChildOrder[]>();
  #algos: AlgoContainer;
  #unsubscribeTrades: () => void;
  #unsubscribeInstruments: () => void;
  /** Waiting stops (see isWaitingStop) by orderId. */
  #stops = new Map<string, ParentOrder>();
  /** Tape trades not yet checked against the waiting stops. */
  #stopTrades: MarketTrade[] = [];
  /** Times of the orders created in the last second, by limit entity. */
  #orderTimes = new Map<string, number[]>();
  /** The largest order each account created today (UTC day number). */
  #orderPeaks = new Map<string, OrderPeak & { day: number }>();

  constructor({
    gateway,
    accounts,
    clock = Date.now,
    sink = {},
    collarPct = 0.1,
    restrictedRics = [],
    log = (message) => console.warn(`[OMS] ${message}`),
    algoSliceMs = 250,
    limits,
  }: OmsEngineOptions) {
    this.#gateway = gateway;
    this.#clock = clock;
    const t = this.timers;
    this.#timing = {
      createOrder: t.timer("oms", "createOrder"),
      amendOrder: t.timer("oms", "amendOrder"),
      cancelOrder: t.timer("oms", "cancelOrder"),
      risk: t.timer("oms", "risk"),
      executionReport: t.timer("oms", "executionReport"),
      childAck: t.timer("oms", "childAck"),
      firstFill: t.timer("oms", "firstFill"),
    };
    // Every row goes to the sink, then to observers (e.g. the notifier).
    const observers = this.#observers;
    this.#sink = {
      account: (row) => {
        sink.account?.(row);
        for (const o of observers) o.account?.(row);
      },
      parentOrder: (row) => {
        sink.parentOrder?.(row);
        for (const o of observers) o.parentOrder?.(row);
      },
      childOrder: (row) => {
        sink.childOrder?.(row);
        for (const o of observers) o.childOrder?.(row);
      },
      fill: (row) => {
        sink.fill?.(row);
        for (const o of observers) o.fill?.(row);
      },
      removed: (keys) => {
        sink.removed?.(keys);
        for (const o of observers) o.removed?.(keys);
      },
      limitOverride: (row) => sink.limitOverride?.(row),
      position: (row) => {
        sink.position?.(row);
        for (const o of observers) o.position?.(row);
      },
    };
    this.#log = log;
    this.collarPct = collarPct;
    this.restricted = new Set(restrictedRics);
    this.limits = limits ?? limitBookFor(accounts, [], () => this.#clock());
    for (const account of accounts) {
      this.accounts.set(account.account, account);
      sink.account?.(account);
    }
    this.#unsubscribe = gateway.onExecutionReport(this.#onExecutionReport);
    this.#algos = new AlgoContainer(
      {
        clock: () => this.#clock(),
        schedule: () => this.#schedule(),
        topOfBook: (ric) => gateway.getTopOfBook(ric),
        lotSize: (ric) => gateway.getInstrument(ric)?.lotSize,
        liveChildren: (parent) => this.#liveChildren(parent),
        sendChild: (parent, request) => this.#sendChild(parent, request),
        cancelChild: (child) => this.#cancelChild(child),
        applyParent: (parent, event) => this.#applyParent(parent, event),
        publishParent: (parent) => this.#publishParent(parent),
        log: (message) => this.#log(message),
      },
      algoSliceMs,
    );
    this.#unsubscribeTrades =
      gateway.onTrade?.((trade) => {
        this.#algos.onTrade(trade);
        this.#onStopTrade(trade);
      }) ?? (() => undefined);
    this.#unsubscribeInstruments =
      gateway.onInstrumentEvent?.((event) => {
        if (event.type === "EXPIRED")
          this.expireInstrument(
            event.ric,
            event.settlementPrice,
            event.timestamp,
          );
      }) ?? (() => undefined);
  }

  dispose() {
    this.#unsubscribe();
    this.#unsubscribeTrades();
    this.#unsubscribeInstruments();
  }

  // ---------------------------------------------------------------- expiry

  /**
   * A future expired at the exchange (which has already expired its resting
   * orders): end every working order in it (algos, waiting stops, and any
   * order whose EXPIRED report is still to come) and settle every open
   * position at `settlementPrice` with a SETTLEMENT fill. Returns the order
   * ids ended and the position ids settled.
   */
  expireInstrument(ric: string, settlementPrice: number, timestamp: number) {
    const text = `${ric} expired`;
    const orderIds: string[] = [];
    for (const parent of this.liveOrders(
      (o) => o.ric === ric && isWorkingStatus(o.state.status),
    )) {
      if (isAlgoParent(parent)) {
        if (parent.algo.phase !== "WORKING") continue;
        this.#algos.expire(parent, text);
      } else if (isWaitingStop(parent)) {
        this.#expireStop(parent, text);
      } else {
        const child = parent.childOrderId
          ? this.children.get(parent.childOrderId)
          : undefined;
        if (child?.exchangeOrderId && !child.expiring)
          this.#sendCancel(parent, child, true);
      }
      orderIds.push(parent.orderId);
    }
    const positionIds: string[] = [];
    for (const position of [...this.positions.values()]) {
      if (position.ric !== ric || position.quantity === 0) continue;
      this.#settle(position, settlementPrice, timestamp);
      positionIds.push(position.id);
    }
    return { orderIds, positionIds };
  }

  /** Close `position` at the settlement price: a fill with no order. */
  #settle(position: Position, price: number, timestamp: number) {
    const quantity = Math.abs(position.quantity);
    const fill: Fill = {
      execId: `SETTLE.${position.id}.${timestamp}`,
      orderId: "",
      childOrderId: "",
      tradeId: "",
      account: position.account,
      trader: "",
      ric: position.ric,
      side: position.quantity > 0 ? Side.Sell : Side.Buy,
      quantity,
      price,
      notional:
        quantity *
        price *
        contractMultiplierOf(this.#gateway.getInstrument(position.ric)),
      currency: position.currency,
      liquidity: Liquidity.Settlement,
      timestamp,
    };
    this.fills.push(fill);
    if (this.#journal) {
      this.#newFills.push(fill);
      this.#markDirty();
    }
    this.#sink.fill?.(fill);
    this.#applyFillToPosition(fill);
  }

  // ---------------------------------------------------------------- algos

  /**
   * Algo timer: re-slice running algo orders and expire waiting DAY stops
   * whose session has closed (OmsService calls this).
   */
  stepAlgos(now = this.#clock()) {
    this.#algos.step(now);
    this.#expireClosedStops(now);
  }

  // ---------------------------------------------------------------- stops

  /** STOP / STOP_LIMIT orders the OMS is holding until their stop is reached. */
  get waitingStops(): readonly ParentOrder[] {
    return [...this.#stops.values()];
  }

  /**
   * A tape trade. Stops are checked in a microtask, not here: the exchange
   * reports the trade before it has finished the order that made it, so a
   * child sent now would reach the book mid-operation.
   */
  #onStopTrade(trade: MarketTrade) {
    if (this.#stops.size === 0) return;
    this.#stopTrades.push(trade);
    if (this.#stopTrades.length === 1) {
      queueMicrotask(() => this.#checkStops());
    }
  }

  #checkStops() {
    const trades = this.#stopTrades;
    this.#stopTrades = [];
    for (const trade of trades) {
      for (const parent of this.#stops.values()) {
        if (
          parent.ric === trade.ric &&
          isWorkingStatus(parent.state.status) &&
          isStopTriggered(parent.side, parent.stopPrice ?? 0, trade.price) &&
          // a kill switch holds stops: they trigger on a later trade
          !this.limits.killedBy(parent.account)
        ) {
          this.#triggerStop(parent, trade.price);
        }
      }
    }
  }

  /**
   * Send a triggered stop to the exchange: a MARKET child (STOP) or a LIMIT
   * child at the order's limit (STOP_LIMIT). A STOP's child is DAY (an
   * unfilled market remainder expires anyway; GTC is not valid for MARKET).
   */
  #triggerStop(parent: ParentOrder, tradePrice: number) {
    this.#stops.delete(parent.orderId);
    parent.triggeredAt = this.#clock();
    parent.lastUpdate = parent.triggeredAt;
    this.#log(
      `${parent.orderId} ${parent.side} stop ${parent.stopPrice} triggered by a trade at ${tradePrice}`,
    );
    const ordType = triggeredOrdType(parent.ordType);
    this.#publishParent(parent);
    this.#sendDmaChild(
      parent,
      ordType,
      ordType === OrdType.Market ? TimeInForce.Day : parent.timeInForce,
    );
  }

  /** Waiting DAY stops whose session closed since they were entered, or whose market is CLOSED. */
  #expireClosedStops(now: number) {
    if (this.#stops.size === 0) return;
    const schedule = this.#schedule();
    for (const parent of [...this.#stops.values()]) {
      if (
        parent.timeInForce === TimeInForce.Day &&
        isWorkingStatus(parent.state.status) &&
        (sessionClosedSince(schedule, parent.created, now) ||
          this.#gateway.getPhase(parent.ric) === TradingPhase.Closed)
      ) {
        this.#expireStop(parent, "DAY stop expired at market close");
      }
    }
  }

  #expireStop(parent: ParentOrder, text: string) {
    this.#stops.delete(parent.orderId);
    this.#applyParent(parent, { type: "expired", text });
  }

  /** Algo orders still being worked. */
  get runningAlgos(): readonly ParentOrder[] {
    return this.#algos.running;
  }

  #schedule() {
    return this.#gateway.getSessionSchedule?.() ?? UNSCHEDULED;
  }

  #liveChildren(parent: ParentOrder) {
    return (this.#childrenByParent.get(parent.orderId) ?? []).filter(
      (c) => !isTerminalStatus(c.state.status),
    );
  }

  #addChild(child: ChildOrder) {
    this.children.set(child.orderId, child);
    this.#byClOrdId.set(child.orderId, child);
    const list = this.#childrenByParent.get(child.parentOrderId);
    if (list) list.push(child);
    else this.#childrenByParent.set(child.parentOrderId, [child]);
  }

  /**
   * New algo child (always LIMIT, at a price the slicer chose). Not sent
   * while a kill switch is on for the account: the algo stops slicing.
   */
  #sendChild(parent: ParentOrder, request: SliceRequest) {
    if (this.limits.killedBy(parent.account)) return;
    const childOrderId = `${parent.orderId}-${(parent.childSeq ?? 0) + 1}`;
    parent.childSeq = (parent.childSeq ?? 0) + 1;
    const now = this.#clock();
    const child: ChildOrder = {
      ...orderInfo(parent),
      orderId: childOrderId,
      parentOrderId: parent.orderId,
      clOrdId: childOrderId,
      exchangeClOrdId: childOrderId,
      ordType: OrdType.Limit,
      timeInForce: request.timeInForce,
      created: now,
      lastUpdate: now,
      state: newOrderState(request.quantity, request.price),
      requestSeq: 0,
    };
    this.#addChild(child);
    this.#publishChild(child);
    this.#publishParent(parent); // childSeq
    this.#gateway.submit({
      account: child.account,
      clOrdId: childOrderId,
      ric: child.ric,
      side: child.side,
      ordType: OrdType.Limit,
      quantity: request.quantity,
      price: request.price,
      timeInForce: request.timeInForce,
    });
  }

  #cancelChild(child: ChildOrder) {
    if (!child.exchangeOrderId || !isWorkingStatus(child.state.status)) return;
    this.#applyChild(child, { type: "pendingCancel" });
    child.expiring = false;
    const clOrdId = `${child.orderId}.c${++child.requestSeq}`;
    this.#publishChild(child);
    this.#byClOrdId.set(clOrdId, child);
    child.lastRequestReject = undefined;
    this.#gateway.cancel(child.exchangeOrderId, { clOrdId });
  }

  /**
   * Apply a child event to its parent: a DMA parent mirrors its child; an
   * algo parent only takes the fills (its status is set by the container),
   * and the container is told so it can advance.
   */
  #applyChildEventToParent(
    parent: ParentOrder,
    child: ChildOrder,
    event: OrderEvent,
  ) {
    if (!isAlgoParent(parent)) {
      if (parent.triggeredAt !== undefined) {
        // A triggered stop is already working: the child's ack is not news,
        // and a rejected child ends the order (it cannot go back to waiting).
        if (event.type === "ack") return;
        if (event.type === "reject") {
          this.#applyParent(parent, {
            type: "expired",
            reason: event.reason,
            text: `stop triggered but the order was rejected: ${event.text ?? event.reason}`,
          });
          return;
        }
      }
      if (event.type === "fill" && parent.firstFillAt === undefined) {
        parent.firstFillAt = this.#clock();
        if (!this.#replaying)
          this.#timing.firstFill.record(
            (parent.firstFillAt - parent.created) * 1_000,
          );
      }
      this.#applyParent(parent, event);
      return;
    }
    if (event.type === "fill") {
      parent.firstFillAt ??= this.#clock();
      try {
        this.#applyParent(parent, event);
      } catch (err) {
        if (!(err instanceof OrderStateError)) throw err;
        this.stats.stateErrorsIgnored++;
        this.#log(
          `${parent.orderId} fill ${event.qty}@${event.px} on ${child.orderId} not applied to the parent: ${err.message}`,
        );
      }
    }
  }

  // ---------------------------------------------------------------- persistence

  /**
   * Journal hook: changed rows are batched and handed over at the end of the
   * current tick, or earlier by `flushJournal()` (the persistence layer
   * flushes before every exchange journal entry, keeping causal order).
   */
  setJournal(journal: OmsJournal | undefined) {
    this.#journal = journal;
  }

  /**
   * Keep `extension`'s state with the orders: in every export, in a journal
   * batch after each `touchState(name)`, and restored by `restoreState`.
   */
  registerState(name: string, extension: OmsStateExtension) {
    this.#extensions.set(name, extension);
  }

  /** A registered state changed: journal it with the next batch. */
  touchState(name: string) {
    this.#dirtyExtensions.add(name);
    this.#markDirty();
  }

  #markDirty() {
    if (!this.#journal || this.#flushScheduled) return;
    this.#flushScheduled = true;
    queueMicrotask(() => this.flushJournal());
  }

  /** Hand pending row changes to the journal now. */
  flushJournal() {
    this.#flushScheduled = false;
    const journal = this.#journal;
    if (!journal) return;
    if (
      this.#dirtyParents.size === 0 &&
      this.#dirtyChildren.size === 0 &&
      this.#dirtyPositions.size === 0 &&
      this.#newFills.length === 0 &&
      this.#dirtyExtensions.size === 0
    ) {
      return;
    }
    const batch: OmsJournalBatch = { orderSeq: this.#orderSeq };
    if (this.#dirtyExtensions.size) {
      batch.extensions = Object.fromEntries(
        [...this.#dirtyExtensions].flatMap((name) => {
          const extension = this.#extensions.get(name);
          return extension ? [[name, extension.exportState()]] : [];
        }),
      );
      this.#dirtyExtensions = new Set();
    }
    if (this.#dirtyParents.size) batch.parents = [...this.#dirtyParents];
    if (this.#dirtyChildren.size)
      batch.children = [...this.#dirtyChildren].map(childRecord);
    if (this.#newFills.length) batch.fills = this.#newFills;
    if (this.#dirtyPositions.size) batch.positions = [...this.#dirtyPositions];
    this.#dirtyParents = new Set();
    this.#dirtyChildren = new Set();
    this.#dirtyPositions = new Set();
    this.#newFills = [];
    journal(batch);
  }

  exportState(): OmsState {
    return {
      version: 1,
      orderSeq: this.#orderSeq,
      parents: [...this.parents.values()],
      children: [...this.children.values()].map(childRecord),
      fills: this.fills,
      positions: [...this.positions.values()],
      extensions: Object.fromEntries(
        [...this.#extensions].map(([name, e]) => [name, e.exportState()]),
      ),
    };
  }

  /**
   * Drop finished orders (with all their children) and fills, chosen by
   * `selectExpired`. Positions stay as they are: they don't depend on fills.
   * A dropped order's clOrdId can be used again. Not journaled: until the
   * next snapshot a restart brings the rows back, to be removed again.
   */
  removeFinished(rows: {
    parents: readonly ParentOrder[];
    children: readonly ChildOrder[];
    fills: readonly Fill[];
  }) {
    for (const { orderId, trader, clOrdId, state } of rows.parents) {
      if (!isTerminalStatus(state.status))
        throw Error(`${orderId} is ${state.status}: not finished`);
      this.parents.delete(orderId);
      this.#childrenByParent.delete(orderId);
      if (clOrdId) {
        const used = this.#clOrdIdsByTrader.get(trader);
        used?.delete(clOrdId);
        if (used?.size === 0) this.#clOrdIdsByTrader.delete(trader);
      }
    }
    for (const child of rows.children) {
      this.children.delete(child.orderId);
      this.#byClOrdId.delete(child.orderId);
      for (let k = 1; k <= child.requestSeq; k++) {
        this.#byClOrdId.delete(`${child.orderId}.r${k}`);
        this.#byClOrdId.delete(`${child.orderId}.c${k}`);
      }
      if (child.exchangeOrderId)
        this.#byExchangeId.delete(child.exchangeOrderId);
    }
    const fills = new Set(rows.fills);
    if (fills.size) {
      let n = 0;
      for (const fill of this.fills) {
        if (!fills.has(fill)) this.fills[n++] = fill;
      }
      this.fills.length = n;
    }
    this.#sink.removed?.({
      parentOrders: rows.parents.map((p) => p.orderId),
      childOrders: rows.children.map((c) => c.orderId),
      fills: rows.fills.map((f) => f.execId),
    });
  }

  /**
   * Replace all orders, fills and positions with `state` (a snapshot with
   * journal batches applied, see `applyJournalBatch`), rebuild the indexes
   * and publish every row to the sink. Call before any order flow.
   */
  restoreState(state: OmsState) {
    if (state.version !== 1) {
      throw Error(`unsupported OMS state version ${state.version}`);
    }
    this.parents.clear();
    this.children.clear();
    this.positions.clear();
    this.fills.length = 0;
    this.#byClOrdId.clear();
    this.#byExchangeId.clear();
    this.#clOrdIdsByTrader.clear();
    this.#childrenByParent.clear();
    let orderSeq = state.orderSeq;
    for (const parent of state.parents) {
      this.parents.set(parent.orderId, parent);
      orderSeq = Math.max(orderSeq, Number(parent.orderId.slice(2)) || 0);
      if (parent.clOrdId) {
        const used = this.#clOrdIdsByTrader.get(parent.trader) ?? new Set();
        used.add(parent.clOrdId);
        this.#clOrdIdsByTrader.set(parent.trader, used);
      }
      this.#publishParent(parent);
    }
    this.#orderSeq = orderSeq;
    for (const child of state.children) {
      this.#addChild(child);
      for (let k = 1; k <= child.requestSeq; k++) {
        this.#byClOrdId.set(`${child.orderId}.r${k}`, child);
        this.#byClOrdId.set(`${child.orderId}.c${k}`, child);
      }
      if (child.exchangeOrderId)
        this.#byExchangeId.set(child.exchangeOrderId, child);
      this.#publishChild(child);
    }
    for (const fill of state.fills) {
      this.fills.push(fill);
      this.#sink.fill?.(fill);
    }
    for (const position of state.positions) {
      const instrument = this.#gateway.getInstrument(position.ric);
      const usd = this.#usdMarks(position);
      Object.assign(
        position,
        instrument ? this.#instrumentFields(instrument) : undefined,
        usd,
        this.#greeks(position, usd.marketValueUsd),
      );
      this.positions.set(position.id, position);
      this.#sink.position?.({ ...position });
    }
    this.#dirtyParents.clear();
    this.#dirtyChildren.clear();
    this.#dirtyPositions.clear();
    this.#newFills = [];
    this.#algos.restore(this.parents.values());
    this.#stops.clear();
    this.#stopTrades = [];
    for (const parent of this.parents.values()) {
      if (isWaitingStop(parent)) this.#stops.set(parent.orderId, parent);
    }
    for (const [name, value] of Object.entries(state.extensions ?? {})) {
      this.#extensions.get(name)?.restoreState(value);
    }
    this.#dirtyExtensions.clear();
  }

  /**
   * Apply an execution report outside the gateway subscription, e.g. one
   * replayed from the journal. Reports already applied to the child (exec
   * seq <= child.lastExecSeq) are ignored.
   */
  applyExecutionReport(report: ExecutionReport) {
    this.#replaying = true;
    try {
      this.#onExecutionReport(report);
    } finally {
      this.#replaying = false;
    }
  }

  /**
   * After a restore (and replay of journaled reports), make the OMS agree
   * with the exchange:
   * - a child still waiting on a request whose report never came (lost in
   *   the restart) is resolved: PENDING_NEW -> REJECTED, PENDING_REPLACE ->
   *   replace rejected, PENDING_CANCEL -> cancel rejected;
   * - a working child with no live exchange order is expired;
   * - quantity / status differences are logged;
   * - live exchange orders with no OMS child are returned as orphans.
   */
  reconcile(view: ExchangeView): ReconcileResult {
    const result: ReconcileResult = {
      resolved: [],
      expired: [],
      orphans: [],
      discrepancies: [],
    };
    const note = (text: string) => {
      result.discrepancies.push(text);
      this.#log(`reconcile: ${text}`);
    };
    const lost = "request lost in server restart";
    for (const child of this.children.values()) {
      const parent = this.parents.get(child.parentOrderId);
      if (!parent || isTerminalStatus(child.state.status)) continue;
      const apply = (event: OrderEvent) => {
        try {
          this.#applyChild(child, event);
          this.#applyChildEventToParent(parent, child, event);
        } catch (err) {
          if (!(err instanceof OrderStateError)) throw err;
          note(`${child.orderId} ${event.type} not applied: ${err.message}`);
        }
        this.#algos.onChildEvent(parent);
      };
      const { status } = child.state;
      if (!child.exchangeOrderId) {
        if (status === OrdStatus.PendingNew) {
          apply({
            type: "reject",
            reason: RejectReason.InternalError,
            text: lost,
          });
          result.resolved.push(child.orderId);
          note(
            `${child.orderId} was never acknowledged by the exchange: rejected`,
          );
        }
        continue;
      }
      const exchange = view.getOrder(child.exchangeOrderId);
      if (status === OrdStatus.PendingReplace) {
        apply({
          type: "replaceReject",
          reason: RejectReason.InternalError,
          text: lost,
        });
        result.resolved.push(child.orderId);
      } else if (status === OrdStatus.PendingCancel) {
        apply({
          type: "cancelReject",
          reason: RejectReason.InternalError,
          text: lost,
        });
        result.resolved.push(child.orderId);
      }
      if (child.expiring) {
        child.expiring = false;
        this.#dirtyChildren.add(child);
      }
      if (!exchange || isTerminalStatus(exchange.ordStatus)) {
        note(
          `${child.orderId} is ${child.state.status} but exchange order ${child.exchangeOrderId} is ${exchange?.ordStatus ?? "unknown"}: expired`,
        );
        apply({
          type: "expired",
          text: "order not found at the exchange after restart",
        });
        result.expired.push(child.orderId);
        continue;
      }
      const { cumQty, quantity, price } = child.state;
      if (
        exchange.cumQty !== cumQty ||
        exchange.quantity !== quantity ||
        (child.ordType === OrdType.Limit && exchange.price !== price)
      ) {
        note(
          `${child.orderId} OMS qty ${quantity} @ ${price} cum ${cumQty} != exchange ${exchange.exchangeOrderId} qty ${exchange.quantity} @ ${exchange.price} cum ${exchange.cumQty}`,
        );
      }
    }
    for (const order of view.liveOrders()) {
      if (!this.#byExchangeId.has(order.exchangeOrderId)) {
        result.orphans.push(order.exchangeOrderId);
        note(
          `exchange order ${order.exchangeOrderId} (${order.account} ${order.clOrdId}) has no OMS order`,
        );
      }
    }
    return result;
  }

  /**
   * Receive every row published from now on, after the sink (rows already
   * published, e.g. on recovery, are not replayed). Returns unsubscribe.
   */
  observe(observer: OmsSink) {
    this.#observers.add(observer);
    return () => {
      this.#observers.delete(observer);
    };
  }

  onFill(listener: (fill: Fill) => void) {
    this.#fillListeners.add(listener);
    return () => {
      this.#fillListeners.delete(listener);
    };
  }

  // ---------------------------------------------------------------- queries

  getOrder(orderId: string) {
    return this.parents.get(orderId);
  }

  /**
   * Why createOrder would refuse an order's algo settings (strategy, end
   * time, duration) now; undefined when they resolve, or for DMA.
   */
  algoParamsError(
    request: CreateOrderRequest,
  ): { reason: RejectReason; text: string } | undefined {
    if ((request.strategy ?? AlgoStrategy.Dma) === AlgoStrategy.Dma) {
      return undefined;
    }
    const resolved = resolveAlgoParams(
      request,
      this.#schedule(),
      this.#clock(),
    );
    return resolved.ok
      ? undefined
      : { reason: resolved.reason, text: resolved.text };
  }

  /** A trader's parent order by its clOrdId (a basket resuming after a restart). */
  findOrderByClOrdId(trader: string, clOrdId: string) {
    if (!this.#clOrdIdsByTrader.get(trader)?.has(clOrdId)) return undefined;
    for (const order of this.parents.values()) {
      if (order.trader === trader && order.clOrdId === clOrdId) return order;
    }
    return undefined;
  }

  getPosition(account: string, ric: string) {
    return this.positions.get(positionKey(account, ric));
  }

  /** Parent orders that are live (not terminal), optionally filtered. */
  liveOrders(filter: (order: ParentOrder) => boolean = () => true) {
    return [...this.parents.values()].filter(
      (o) => !isTerminalStatus(o.state.status) && filter(o),
    );
  }

  #workingQty(account: string, ric: string, excludeOrderId?: string) {
    let buy = 0;
    let sell = 0;
    for (const o of this.parents.values()) {
      if (
        o.account !== account ||
        o.ric !== ric ||
        o.orderId === excludeOrderId ||
        isTerminalStatus(o.state.status)
      ) {
        continue;
      }
      if (o.side === Side.Buy) buy += o.state.leavesQty;
      else sell += o.state.leavesQty;
    }
    return { buy, sell };
  }

  /**
   * What the pre-trade risk check sees for an account and instrument
   * (market, phase, position, working orders). Used by the order ticket's
   * preview (OrderEntryService).
   */
  riskContext(account: string, ric: string) {
    return this.#riskContext(account, ric, undefined, true);
  }

  /**
   * excludeOrderId: the order being checked, so its own leaves are not also
   * counted as working. newOrder: count the order rate (not for an amend).
   */
  #riskContext(
    account: string,
    ric: string,
    excludeOrderId?: string,
    newOrder = false,
  ) {
    const top = this.#gateway.getTopOfBook(ric);
    const working = this.#workingQty(account, ric, excludeOrderId);
    const instrument = this.#gateway.getInstrument(ric);
    return {
      account: this.accounts.get(account),
      instrument,
      phase: top?.phase ?? this.#gateway.getPhase(ric) ?? TradingPhase.Closed,
      market: top,
      restricted: this.restricted,
      collarPct: this.collarPct,
      positionQty: this.getPosition(account, ric)?.quantity ?? 0,
      workingBuyQty: working.buy,
      workingSellQty: working.sell,
      deltaUsdPerUnit: instrument
        ? deltaUsdPerUnit(instrument, top, this.#gateway.getOptionGreeks?.(ric))
        : undefined,
      underlyingDeltaUsd: instrument
        ? this.underlyingDeltaUsd(account, instrument.underlying || ric)
        : 0,
      nearestLiquid:
        instrument?.liquid === false
          ? this.#gateway.nearestLiquidOption?.(ric)
          : undefined,
      limits: orderLimits(
        this.limits,
        account,
        ric,
        instrument?.underlying || ric,
      ),
      totals: this.#totals(account, ric, newOrder),
      killedBy: this.limits.killedBy(account),
    };
  }

  /**
   * Gross position notional and (for a new order) order rate of each entity
   * from the account up to the firm that sets a limit on its own total.
   */
  #totals(account: string, ric: string, newOrder: boolean) {
    const now = this.#clock();
    return {
      gross: totalLimits(
        this.limits,
        account,
        LimitMetric.GrossPositionNotional,
      ).map((levels) => ({
        ...levels,
        otherUsd: this.grossPositionUsd(levels.entityId, { account, ric }),
      })),
      rate: newOrder
        ? totalLimits(this.limits, account, LimitMetric.OrderRate).map(
            (levels) => ({
              ...levels,
              count: this.recentOrders(levels.entityId, now),
            }),
          )
        : [],
    };
  }

  /** Whether `account` is the limit entity or below it. */
  #isUnder(account: string, entityId: string) {
    return this.limits.ancestors(account).some((e) => e.entityId === entityId);
  }

  /**
   * Sum of the absolute USD market value of the positions of a limit entity
   * (an account, a desk or the firm), less one account's position in one RIC.
   */
  grossPositionUsd(
    entityId: string,
    except?: { account: string; ric: string },
  ) {
    let gross = 0;
    const under = new Map<string, boolean>();
    for (const position of this.positions.values()) {
      if (position.account === except?.account && position.ric === except.ric) {
        continue;
      }
      let isUnder = under.get(position.account);
      if (isUnder === undefined) {
        isUnder = this.#isUnder(position.account, entityId);
        under.set(position.account, isUnder);
      }
      if (isUnder) gross += Math.abs(position.marketValueUsd ?? 0);
    }
    return gross;
  }

  /** Orders a limit entity created in the second up to `now`. */
  recentOrders(entityId: string, now = this.#clock()) {
    const times = this.#orderTimes.get(entityId);
    if (!times) return 0;
    while (times.length > 0 && times[0] <= now - 1_000) times.shift();
    return times.length;
  }

  /** The largest order (quantity, USD notional) the account created today. */
  orderPeak(account: string, now = this.#clock()): OrderPeak | undefined {
    const peak = this.#orderPeaks.get(account);
    return peak && peak.day === utcDay(now) ? peak : undefined;
  }

  #countOrder(account: string, now: number, qty: number, notionalUsd: number) {
    const day = utcDay(now);
    const peak = this.#orderPeaks.get(account);
    if (!peak || peak.day !== day) {
      this.#orderPeaks.set(account, { qty, notionalUsd, day });
    } else {
      peak.qty = Math.max(peak.qty, qty);
      peak.notionalUsd = Math.max(peak.notionalUsd, notionalUsd);
    }
    for (const { entityId } of this.limits.ancestors(account)) {
      let times = this.#orderTimes.get(entityId);
      if (!times) {
        times = [];
        this.#orderTimes.set(entityId, times);
      }
      times.push(now);
      this.recentOrders(entityId, now);
    }
  }

  /**
   * The account's net delta (USD) on `underlying`: the deltaUsd of its
   * positions in the stock (or index), its futures and its options.
   */
  underlyingDeltaUsd(account: string, underlying: string) {
    let delta = 0;
    for (const position of this.positions.values()) {
      if (position.account === account && position.underlying === underlying) {
        delta += position.deltaUsd ?? 0;
      }
    }
    return delta;
  }

  // ---------------------------------------------------------------- requests

  /**
   * Create a parent order. Risk rejects are recorded as REJECTED parent
   * orders (and returned as failures carrying the orderId); request errors
   * (permission, duplicate clOrdId) are returned without creating an order.
   */
  createOrder(
    request: CreateOrderRequest,
    ctx: RequestContext,
  ): OmsResult<{ orderId: string; clOrdId?: string; status: OrdStatus }> {
    const timer = this.#timing.createOrder;
    const t0 = timer.start();
    const result = this.#createOrder(request, ctx);
    timer.stop(t0);
    if (!result.ok) this.#countReject(this.rejects, result.reason);
    return result;
  }

  #countReject(counts: Map<string, number>, reason: string) {
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }

  /** preTradeRisk, timed. */
  #checkRisk(...args: Parameters<typeof preTradeRisk>) {
    const timer = this.#timing.risk;
    const t0 = timer.start();
    const result = preTradeRisk(...args);
    timer.stop(t0);
    return result;
  }

  /** Record the limits an order was sent over (limitOverrides). */
  #recordOverrides(
    parent: ParentOrder,
    request: CreateOrderRequest,
    user: string,
    overridden: readonly LimitCheck[],
  ) {
    for (const check of overridden) {
      this.#sink.limitOverride?.({
        overrideId: `${parent.orderId}:${check.limitKey}`,
        time: parent.created,
        user,
        account: parent.account,
        ric: parent.ric,
        side: parent.side,
        quantity: request.quantity,
        orderId: parent.orderId,
        clOrdId: parent.clOrdId ?? "",
        limitKey: check.limitKey,
        entityId: check.entityId,
        metric: check.metric,
        before: check.before,
        after: check.after,
        soft: check.soft,
        hard: check.hard,
        utilisation: check.soft > 0 ? (check.after / check.soft) * 100 : 0,
        reason: request.overrideReason ?? "",
        note: request.overrideNote ?? "",
      });
    }
  }

  #createOrder(
    request: CreateOrderRequest,
    ctx: RequestContext,
  ): OmsResult<{ orderId: string; clOrdId?: string; status: OrdStatus }> {
    const { access } = ctx;
    if (
      access &&
      !(access.canExecute && canSeeAccount(access, request.account))
    ) {
      return fail(
        RejectReason.PermissionDenied,
        `${ctx.user} may not trade account ${request.account}`,
      );
    }
    if (request.clOrdId) {
      const used = this.#clOrdIdsByTrader.get(ctx.user) ?? new Set();
      if (used.has(request.clOrdId)) {
        return fail(
          RejectReason.DuplicateClOrdId,
          `duplicate clOrdId ${request.clOrdId}`,
        );
      }
    }
    const now = this.#clock();
    const strategy = request.strategy ?? AlgoStrategy.Dma;
    const stop = isStopOrdType(request.ordType);
    if (stop && strategy !== AlgoStrategy.Dma) {
      return fail(
        RejectReason.UnsupportedOrdType,
        `${request.ordType} orders are DMA only, not ${strategy}`,
      );
    }
    let algo: AlgoState | undefined;
    if (strategy !== AlgoStrategy.Dma) {
      const resolved = resolveAlgoParams(request, this.#schedule(), now);
      if (!resolved.ok) return fail(resolved.reason, resolved.text);
      algo = resolved.algo;
    }
    if (request.clOrdId) {
      const used = this.#clOrdIdsByTrader.get(ctx.user) ?? new Set();
      used.add(request.clOrdId);
      this.#clOrdIdsByTrader.set(ctx.user, used);
    }

    const timeInForce = request.timeInForce ?? TimeInForce.Day;
    const price =
      request.ordType === OrdType.Market || request.ordType === OrdType.Stop
        ? 0
        : (request.price ?? 0);
    const instrument = this.#gateway.getInstrument(request.ric);
    const top = this.#gateway.getTopOfBook(request.ric);
    // 1e-8 strips float noise from the mid of two tick prices
    const arrivalPrice =
      Math.round(
        (top && top.bid > 0 && top.ask > 0
          ? (top.bid + top.ask) / 2
          : instrument
            ? referencePrice(instrument, top)
            : 0) * 1e8,
      ) / 1e8;
    const parent: ParentOrder = {
      orderId: `O-${++this.#orderSeq}`,
      clOrdId: request.clOrdId,
      trader: ctx.user,
      account: request.account,
      ric: request.ric,
      side: request.side,
      ordType: request.ordType,
      timeInForce,
      currency: instrument?.currency ?? "",
      created: now,
      lastUpdate: now,
      state: newOrderState(request.quantity, price),
      arrivalPrice,
      strategy,
      ...(algo ? { algo, childSeq: 0 } : {}),
      ...(stop ? { stopPrice: request.stopPrice } : {}),
      ...(ctx.basketId ? { basketId: ctx.basketId } : {}),
    };
    this.parents.set(parent.orderId, parent);

    const risk = this.#checkRisk(
      { ...request, timeInForce },
      this.#riskContext(request.account, request.ric, parent.orderId, true),
      request.overrideReason
        ? { reason: request.overrideReason, note: request.overrideNote }
        : undefined,
    );
    if (risk.reject) {
      this.#applyParent(parent, { type: "reject", ...risk.reject });
      return fail(risk.reject.reason, risk.reject.text, parent.orderId);
    }
    this.#recordOverrides(parent, request, ctx.user, risk.overridden);
    this.#countOrder(
      parent.account,
      now,
      request.quantity,
      instrument
        ? request.quantity *
            expectedPrice(request, instrument, top) *
            usdPerUnit(instrument)
        : 0,
    );
    this.#publishParent(parent);

    if (isAlgoParent(parent)) {
      this.#applyParent(parent, { type: "ack" });
      this.#algos.start(parent);
      return {
        ok: true,
        value: {
          orderId: parent.orderId,
          clOrdId: parent.clOrdId,
          status: parent.state.status,
        },
      };
    }

    if (isStopOrdType(parent.ordType)) {
      // Held here until a trade reaches the stop price.
      this.#applyParent(parent, { type: "ack" });
      this.#stops.set(parent.orderId, parent);
      return {
        ok: true,
        value: {
          orderId: parent.orderId,
          clOrdId: parent.clOrdId,
          status: parent.state.status,
        },
      };
    }

    this.#sendDmaChild(parent, parent.ordType, timeInForce);

    const { status, rejectReason, text } = parent.state;
    if (status === OrdStatus.Rejected) {
      return fail(
        rejectReason ?? RejectReason.InternalError,
        text ?? "rejected by exchange",
        parent.orderId,
      );
    }
    return {
      ok: true,
      value: { orderId: parent.orderId, clOrdId: parent.clOrdId, status },
    };
  }

  /** Create and submit the only child of a DMA order (or of a triggered stop). */
  #sendDmaChild(
    parent: ParentOrder,
    ordType: OrdType,
    timeInForce: TimeInForce,
  ) {
    const childOrderId = `${parent.orderId}-1`;
    const now = this.#clock();
    const child: ChildOrder = {
      ...orderInfo(parent),
      orderId: childOrderId,
      parentOrderId: parent.orderId,
      clOrdId: childOrderId,
      exchangeClOrdId: childOrderId,
      ordType,
      timeInForce,
      created: now,
      lastUpdate: now,
      state: newOrderState(
        parent.state.leavesQty,
        ordType === OrdType.Market ? 0 : parent.state.price,
      ),
      requestSeq: 0,
    };
    parent.childOrderId = childOrderId;
    this.#addChild(child);
    this.#publishChild(child);

    this.#gateway.submit({
      account: child.account,
      clOrdId: childOrderId,
      ric: child.ric,
      side: child.side,
      ordType,
      quantity: child.state.quantity,
      price: ordType === OrdType.Market ? undefined : child.state.price,
      timeInForce,
    });
  }

  /** Resolve a parent + its child for an amend / cancel request. */
  #liveOrderFor(
    orderId: string,
    ctx: RequestContext,
    tooLate: RejectReason,
  ): OmsResult<{ parent: ParentOrder; child?: ChildOrder }> {
    const parent = this.parents.get(orderId);
    const { access } = ctx;
    if (!parent || (access && !canSeeAccount(access, parent.account))) {
      return fail(RejectReason.UnknownOrder, `unknown order ${orderId}`);
    }
    if (access && !access.canExecute) {
      return fail(
        RejectReason.PermissionDenied,
        `${ctx.user} may not trade account ${parent.account}`,
        orderId,
      );
    }
    const { status } = parent.state;
    if (isTerminalStatus(status)) {
      return fail(tooLate, `order is ${status}`, orderId);
    }
    if (isAlgoParent(parent)) {
      if (!isWorkingStatus(status) || parent.algo.phase !== "WORKING") {
        return fail(
          RejectReason.OrderPending,
          `order is ${status}, retry when the pending request completes`,
          orderId,
        );
      }
      return { ok: true, value: { parent } };
    }
    if (isWaitingStop(parent) && isWorkingStatus(status)) {
      return { ok: true, value: { parent } };
    }
    const child = parent.childOrderId
      ? this.children.get(parent.childOrderId)
      : undefined;
    if (!isWorkingStatus(status) || !child?.exchangeOrderId) {
      return fail(
        RejectReason.OrderPending,
        `order is ${status}, retry when the pending request completes`,
        orderId,
      );
    }
    return { ok: true, value: { parent, child } };
  }

  amendOrder(
    request: AmendOrderRequest,
    ctx: RequestContext,
  ): OmsResult<{ orderId: string; status: OrdStatus }> {
    const timer = this.#timing.amendOrder;
    const t0 = timer.start();
    const result = this.#amendOrder(request, ctx);
    timer.stop(t0);
    if (!result.ok) this.#countReject(this.rejects, result.reason);
    return result;
  }

  #amendOrder(
    request: AmendOrderRequest,
    ctx: RequestContext,
  ): OmsResult<{ orderId: string; status: OrdStatus }> {
    const found = this.#liveOrderFor(
      request.orderId,
      ctx,
      RejectReason.TooLateToAmend,
    );
    if (!found.ok) return found;
    const { parent, child } = found.value;
    if (!canAmend(parent.state.status)) {
      return fail(RejectReason.OrderPending, "order cannot be amended now");
    }
    const algoParent = isAlgoParent(parent) ? parent : undefined;
    const waitingStop = isWaitingStop(parent);
    const quantity = request.quantity ?? parent.state.quantity;
    const price = request.price ?? parent.state.price;
    const stopPrice = request.stopPrice ?? parent.stopPrice;
    if (
      request.stopPrice !== undefined &&
      isStopOrdType(parent.ordType) &&
      !waitingStop
    ) {
      return fail(
        RejectReason.InvalidStopPrice,
        "the stop has already triggered",
        parent.orderId,
      );
    }
    if (
      quantity === parent.state.quantity &&
      price === parent.state.price &&
      stopPrice === parent.stopPrice
    ) {
      return fail(
        RejectReason.InvalidRequest,
        "amend does not change the order",
      );
    }
    const instrument = this.#gateway.getInstrument(parent.ric);
    if (!instrument) {
      return fail(
        RejectReason.UnknownInstrument,
        `unknown instrument ${parent.ric}`,
      );
    }
    // A triggered stop is checked as the order it became at the exchange.
    const riskOrdType =
      isStopOrdType(parent.ordType) && !waitingStop
        ? triggeredOrdType(parent.ordType)
        : parent.ordType;
    const invalid =
      validateAmend(request, instrument, {
        ordType: parent.ordType,
        cumQty: parent.state.cumQty,
        side: parent.side,
        price: parent.state.price,
        stopPrice: parent.stopPrice,
      }) ??
      this.#checkRisk(
        {
          account: parent.account,
          ric: parent.ric,
          side: parent.side,
          ordType: riskOrdType,
          timeInForce: child?.timeInForce ?? parent.timeInForce,
          // Risk applies to what is still to trade; the filled part is already in the position.
          quantity: quantity - parent.state.cumQty || instrument.lotSize,
          price:
            riskOrdType === OrdType.Market || riskOrdType === OrdType.Stop
              ? undefined
              : price,
          stopPrice: waitingStop ? stopPrice : undefined,
        },
        this.#riskContext(parent.account, parent.ric, parent.orderId),
      ).reject;
    if (invalid) return fail(invalid.reason, invalid.text, parent.orderId);

    if (waitingStop) {
      // Nothing at the exchange: the amend applies at once.
      this.#applyParent(parent, { type: "pendingReplace", quantity, price });
      parent.stopPrice = stopPrice;
      this.#applyParent(parent, { type: "replaced", quantity, price });
      return {
        ok: true,
        value: { orderId: parent.orderId, status: parent.state.status },
      };
    }

    if (algoParent || !child) {
      this.#algos.amend(parent as AlgoParent, quantity, price);
      return {
        ok: true,
        value: { orderId: parent.orderId, status: parent.state.status },
      };
    }

    const event: OrderEvent = { type: "pendingReplace", quantity, price };
    this.#applyParent(parent, event);
    this.#applyChild(child, event);
    const clOrdId = `${child.orderId}.r${++child.requestSeq}`;
    this.#publishChild(child);
    this.#byClOrdId.set(clOrdId, child);
    child.lastRequestReject = undefined;
    this.#gateway.amend(child.exchangeOrderId as string, {
      quantity: quantity !== child.state.quantity ? quantity : undefined,
      price: price !== child.state.price ? price : undefined,
      clOrdId,
    });
    return this.#requestResult(parent, child);
  }

  cancelOrder(
    request: { orderId: string },
    ctx: RequestContext,
  ): OmsResult<{ orderId: string; status: OrdStatus }> {
    const timer = this.#timing.cancelOrder;
    const t0 = timer.start();
    const result = this.#cancelOrder(request, ctx);
    timer.stop(t0);
    if (!result.ok) this.#countReject(this.rejects, result.reason);
    return result;
  }

  #cancelOrder(
    request: { orderId: string },
    ctx: RequestContext,
  ): OmsResult<{ orderId: string; status: OrdStatus }> {
    const found = this.#liveOrderFor(
      request.orderId,
      ctx,
      RejectReason.TooLateToCancel,
    );
    if (!found.ok) return found;
    const { parent, child } = found.value;
    if (!canCancel(parent.state.status)) {
      return fail(RejectReason.OrderPending, "order cannot be cancelled now");
    }
    if (isWaitingStop(parent)) {
      this.#stops.delete(parent.orderId);
      this.#applyParent(parent, { type: "pendingCancel" });
      this.#applyParent(parent, { type: "cancelled" });
      return {
        ok: true,
        value: { orderId: parent.orderId, status: parent.state.status },
      };
    }
    if (isAlgoParent(parent) || !child) {
      this.#algos.cancel(parent as AlgoParent);
      return {
        ok: true,
        value: { orderId: parent.orderId, status: parent.state.status },
      };
    }
    this.#sendCancel(parent, child);
    return this.#requestResult(parent, child);
  }

  #sendCancel(parent: ParentOrder, child: ChildOrder, expiring = false) {
    if (!expiring) {
      this.#applyParent(parent, { type: "pendingCancel" });
      this.#applyChild(child, { type: "pendingCancel" });
    }
    child.expiring = expiring;
    const clOrdId = `${child.orderId}.c${++child.requestSeq}`;
    this.#publishChild(child);
    this.#byClOrdId.set(clOrdId, child);
    child.lastRequestReject = undefined;
    this.#gateway.cancel(child.exchangeOrderId as string, { clOrdId });
  }

  #requestResult(
    parent: ParentOrder,
    child: ChildOrder,
  ): OmsResult<{ orderId: string; status: OrdStatus }> {
    const reject = child.lastRequestReject;
    if (reject) {
      child.lastRequestReject = undefined;
      return fail(reject.reason, reject.text, parent.orderId);
    }
    return {
      ok: true,
      value: { orderId: parent.orderId, status: parent.state.status },
    };
  }

  /**
   * Cancel matching working orders. With no account filter only the caller's
   * own orders (trader = user) are cancelled; with an account filter, any
   * order of that (visible) account. Orders with a request in flight are skipped.
   */
  cancelAll(filter: CancelAllRequest, ctx: RequestContext) {
    const { access } = ctx;
    if (access && !access.canExecute) {
      return fail<{ orderIds: string[] }>(
        RejectReason.PermissionDenied,
        `${ctx.user} may not trade`,
      );
    }
    const orderIds: string[] = [];
    for (const parent of this.liveOrders(
      (o) =>
        (filter.account
          ? o.account === filter.account
          : o.trader === ctx.user) &&
        (!filter.ric || o.ric === filter.ric) &&
        (!filter.side || o.side === filter.side) &&
        (!access || canSeeAccount(access, o.account)),
    )) {
      const result = this.cancelOrder({ orderId: parent.orderId }, ctx);
      if (result.ok || result.reason !== RejectReason.OrderPending) {
        orderIds.push(parent.orderId);
      }
    }
    return { ok: true as const, value: { orderIds } };
  }

  /**
   * End of trading day: expire working DAY orders (cancelled at the exchange,
   * recorded as EXPIRED). With a configured exchange-sim session the exchange
   * expires DAY orders at its close itself (EXPIRED reports); this is the
   * manual equivalent, e.g. for an always-open market. Orders with a request
   * in flight are skipped.
   */
  endOfDay() {
    const expired: string[] = [];
    for (const parent of this.liveOrders(
      (o) =>
        o.timeInForce === TimeInForce.Day && isWorkingStatus(o.state.status),
    )) {
      if (isAlgoParent(parent)) {
        if (parent.algo.phase !== "WORKING") continue;
        this.#algos.expire(parent, "DAY order expired at end of day");
        expired.push(parent.orderId);
        continue;
      }
      if (isWaitingStop(parent)) {
        this.#expireStop(parent, "DAY stop expired at end of day");
        expired.push(parent.orderId);
        continue;
      }
      const child = parent.childOrderId
        ? this.children.get(parent.childOrderId)
        : undefined;
      if (!child?.exchangeOrderId) continue;
      this.#sendCancel(parent, child, true);
      expired.push(parent.orderId);
    }
    return expired;
  }

  // ---------------------------------------------------------------- positions

  /** Mark every position to the gateway's last / mid / reference price. */
  markToMarket() {
    let changed = 0;
    for (const position of this.positions.values()) {
      const instrument = this.#gateway.getInstrument(position.ric);
      if (!instrument) continue;
      const px = referencePrice(
        instrument,
        this.#gateway.getTopOfBook(position.ric),
      );
      // an option's Greeks move with its underlying, not only its price
      const isOption = instrument.instrumentType === InstrumentType.Option;
      if (px === position.markPx && !isOption) continue;
      const marks = markPosition(
        position,
        px,
        contractMultiplierOf(instrument),
      );
      const usd = this.#usdMarks({ ...position, ...marks });
      const greeks = this.#greeks(position, usd.marketValueUsd);
      if (
        px === position.markPx &&
        greeks.delta === position.delta &&
        greeks.gamma === position.gamma &&
        greeks.vegaUsd === position.vegaUsd
      ) {
        continue;
      }
      Object.assign(position, marks, usd, greeks, {
        lastUpdate: this.#clock(),
      });
      this.#sink.position?.({ ...position });
      changed++;
    }
    return changed;
  }

  /**
   * USD market value / P&L (2 dp) via the instrument's usdPerPriceUnit (the
   * multiplier is already in marketValue / totalPnl).
   */
  #usdMarks({
    ric,
    marketValue,
    totalPnl,
  }: Pick<Position, "ric" | "marketValue" | "totalPnl">) {
    const usd = this.#gateway.getInstrument(ric)?.usdPerPriceUnit ?? 1;
    return {
      marketValueUsd: Math.round(marketValue * usd * 100) / 100,
      totalPnlUsd: Math.round(totalPnl * usd * 100) / 100,
    };
  }

  /** A position's Greeks now (see positionGreeks). */
  #greeks(
    { ric, quantity }: Pick<Position, "ric" | "quantity">,
    marketValueUsd: number,
  ): PositionGreeks {
    const instrument = this.#gateway.getInstrument(ric);
    const option =
      instrument?.instrumentType === InstrumentType.Option
        ? { greeks: this.#gateway.getOptionGreeks?.(ric) }
        : undefined;
    return positionGreeks(
      quantity,
      contractMultiplierOf(instrument),
      instrument?.usdPerPriceUnit ?? 1,
      option,
      marketValueUsd,
    );
  }

  /** Instrument static denormalised onto a position. */
  #instrumentFields(instrument: InstrumentStatic | undefined) {
    return {
      exchange: instrument?.exchange ?? "",
      sector: instrument?.sector ?? "",
      instrumentType: instrument?.instrumentType ?? InstrumentType.Equity,
      // a stock is its own underlying, so it groups with its futures
      underlying: instrument?.underlying || instrument?.ric || "",
    };
  }

  #applyFillToPosition(fill: Fill) {
    const id = positionKey(fill.account, fill.ric);
    const existing = this.positions.get(id);
    const instrument = this.#gateway.getInstrument(fill.ric);
    const multiplier = contractMultiplierOf(instrument);
    const state = applyFill(
      existing ?? FLAT_POSITION,
      fill.side,
      fill.quantity,
      fill.price,
      multiplier,
    );
    const markPx = existing?.markPx || fill.price;
    const marks = markPosition(state, markPx, multiplier);
    const usd = this.#usdMarks({ ric: fill.ric, ...marks });
    const position: Position = {
      id,
      account: fill.account,
      ric: fill.ric,
      currency: fill.currency,
      ...this.#instrumentFields(instrument),
      ...state,
      ...marks,
      ...usd,
      ...this.#greeks(
        { ric: fill.ric, quantity: state.quantity },
        usd.marketValueUsd,
      ),
      lastUpdate: fill.timestamp,
    };
    this.positions.set(id, position);
    if (this.#journal) {
      this.#dirtyPositions.add(position);
      this.#markDirty();
    }
    this.#sink.position?.({ ...position });
  }

  // ---------------------------------------------------------------- reports

  #onExecutionReport = (report: ExecutionReport) => {
    const timer = this.#timing.executionReport;
    const t0 = timer.start();
    try {
      this.#applyReport(report);
    } finally {
      timer.stop(t0);
    }
  };

  #applyReport(report: ExecutionReport) {
    const child =
      this.#byExchangeId.get(report.exchangeOrderId) ??
      this.#byClOrdId.get(report.clOrdId);
    if (!child) {
      this.stats.unknownReports++;
      return;
    }
    const execSeq = execSeqOf(report.execId);
    if (execSeq !== undefined) {
      if (child.lastExecSeq !== undefined && execSeq <= child.lastExecSeq) {
        this.stats.duplicateReports++;
        return;
      }
      child.lastExecSeq = execSeq;
    }
    if (this.#journal) {
      this.#dirtyChildren.add(child);
      this.#markDirty();
    }
    if (!child.exchangeOrderId && report.exchangeOrderId) {
      child.exchangeOrderId = report.exchangeOrderId;
      this.#byExchangeId.set(report.exchangeOrderId, child);
    }
    if (report.clOrdId && report.execType !== ExecType.Rejected) {
      child.exchangeClOrdId = report.clOrdId;
    }
    const parent = this.parents.get(child.parentOrderId);
    if (!parent) return;
    const event = this.#toEvent(report, child);
    if (!event) return;
    try {
      this.#applyChild(child, event);
      this.#applyChildEventToParent(parent, child, event);
    } catch (err) {
      if (!(err instanceof OrderStateError)) throw err;
      this.stats.stateErrorsIgnored++;
      this.#log(
        `${child.orderId} ${report.execType}/${report.ordStatus} ignored: ${err.message}`,
      );
      return;
    }
    if (event.type === "ack" && !this.#replaying)
      this.#timing.childAck.record((this.#clock() - child.created) * 1_000);
    else if (event.type === "reject")
      this.#countReject(this.exchangeRejects, event.reason);
    if (event.type === "fill") this.#recordFill(report, parent, child);
    this.#algos.onChildEvent(parent);
  }

  #toEvent(report: ExecutionReport, child: ChildOrder): OrderEvent | undefined {
    const reason = report.rejectReason ?? RejectReason.InternalError;
    const text = report.text;
    switch (report.execType) {
      case ExecType.New:
        return { type: "ack" };
      case ExecType.Rejected:
        if (report.responseTo === "NEW")
          return { type: "reject", reason, text };
        if (report.responseTo === "CANCEL" && child.expiring) {
          child.expiring = false;
          return undefined;
        }
        child.lastRequestReject = { reason, text: text ?? reason };
        return report.responseTo === "AMEND"
          ? { type: "replaceReject", reason, text }
          : { type: "cancelReject", reason, text };
      case ExecType.Trade:
        return { type: "fill", qty: report.lastQty, px: report.lastPx };
      case ExecType.Replaced:
        return {
          type: "replaced",
          quantity: report.quantity,
          price: report.price,
        };
      case ExecType.Cancelled:
        return child.expiring
          ? { type: "expired", text: "DAY order expired at end of day" }
          : { type: "cancelled" };
      case ExecType.Expired:
        return { type: "expired", reason: report.rejectReason, text };
      default:
        return undefined;
    }
  }

  #recordFill(report: ExecutionReport, parent: ParentOrder, child: ChildOrder) {
    const fill: Fill = {
      execId: report.execId,
      orderId: parent.orderId,
      childOrderId: child.orderId,
      tradeId: report.tradeId ?? "",
      account: parent.account,
      trader: parent.trader,
      ric: parent.ric,
      side: parent.side,
      quantity: report.lastQty,
      price: report.lastPx,
      notional:
        report.lastQty *
        report.lastPx *
        contractMultiplierOf(this.#gateway.getInstrument(parent.ric)),
      currency: parent.currency,
      liquidity: report.liquidity ?? "",
      timestamp: report.timestamp,
    };
    this.fills.push(fill);
    if (this.#journal) {
      this.#newFills.push(fill);
      this.#markDirty();
    }
    this.#sink.fill?.(fill);
    this.#applyFillToPosition(fill);
    this.#algos.onOwnFill(parent, fill.quantity);
    for (const listener of this.#fillListeners) listener(fill);
  }

  // ---------------------------------------------------------------- state

  #applyParent(parent: ParentOrder, event: OrderEvent) {
    parent.state = reduceOrder(parent.state, event);
    parent.lastUpdate = this.#clock();
    if (parent.state.status === OrdStatus.Filled) {
      parent.completedAt ??= parent.lastUpdate;
    }
    this.#publishParent(parent);
  }

  #applyChild(child: ChildOrder, event: OrderEvent) {
    child.state = reduceOrder(child.state, event);
    child.lastUpdate = this.#clock();
    this.#publishChild(child);
  }

  #orderRow(order: OrderInfo) {
    const { state } = order;
    return {
      ric: order.ric,
      side: order.side,
      ordType: order.ordType,
      timeInForce: order.timeInForce,
      quantity: state.quantity,
      price: state.price,
      status: state.status,
      cumQty: state.cumQty,
      leavesQty: state.leavesQty,
      avgPx: state.avgPx,
      lastQty: state.lastQty,
      lastPx: state.lastPx,
      account: order.account,
      currency: order.currency,
      rejectReason: state.rejectReason ?? "",
      text: state.text ?? "",
      created: order.created,
      lastUpdate: order.lastUpdate,
    };
  }

  #publishParent(parent: ParentOrder) {
    if (this.#journal) {
      this.#dirtyParents.add(parent);
      this.#markDirty();
    }
    this.#sink.parentOrder?.({
      orderId: parent.orderId,
      clOrdId: parent.clOrdId ?? "",
      trader: parent.trader,
      ...this.#orderRow(parent),
      version: parent.state.version,
      notional:
        parent.state.cumQty *
        parent.state.avgPx *
        contractMultiplierOf(this.#gateway.getInstrument(parent.ric)),
      ...executionQuality(parent),
      strategy: parent.strategy ?? AlgoStrategy.Dma,
      algoStart: parent.algo?.startAt ?? 0,
      algoEnd: parent.algo?.endAt ?? 0,
      participationPct: (parent.algo?.participation ?? 0) * 100,
      targetQty: parent.algo ? parent.algo.targetQty : parent.state.quantity,
      stopPrice: parent.stopPrice ?? 0,
      triggeredAt: parent.triggeredAt ?? 0,
      basketId: parent.basketId ?? "",
    });
  }

  #publishChild(child: ChildOrder) {
    if (this.#journal) {
      this.#dirtyChildren.add(child);
      this.#markDirty();
    }
    this.#sink.childOrder?.({
      childOrderId: child.orderId,
      parentOrderId: child.parentOrderId,
      exchangeOrderId: child.exchangeOrderId ?? "",
      ...this.#orderRow(child),
    });
  }
}
