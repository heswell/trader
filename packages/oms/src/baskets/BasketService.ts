import type { BasketDefinition } from "@heswell/exchange-sim/engine";
import {
  AlgoStrategy,
  BASKET_EDITABLE_COLUMNS,
  BASKET_LINE_EDITABLE_COLUMNS,
  type AddBasketLineRequest,
  type BasketCheckResponse,
  BasketCheckState,
  BasketLineStatus,
  type BasketResponse,
  BasketStatus,
  isFinishedBasket,
  isTerminalStatus,
  OrdStatus,
  type LeaveOutBasketLinesRequest,
  type RetryBasketLinesRequest,
  type SendBasketRequest,
  type TradingPhase,
  basketFieldParams,
  basketLineFieldParams,
  basketLineKey,
  type CreateBasketRequest,
  InstrumentType,
  RejectReason,
  Side,
  usdPerUnit,
} from "@heswell/trading-schemas";
import type { OmsEngine, OmsResult, ParentOrder } from "../engine/OmsEngine";
import type { OmsGateway } from "../engine/gateway";
import type { TableSink } from "../modules/oms/TableSink";
import {
  type AccessScope,
  canSeeAccount,
  type TradingUser,
} from "../permissions/access";
import { referencePrice } from "../risk/preTradeRisk";
import { basketLineOrder, checkBasket } from "./basketCheck";

/** A basket's name: its weight, and the quantity it was last sized to. */
export interface BasketLine {
  ric: string;
  /** Weight in the index definition, %; 0 for an added name. */
  indexWeightPct: number;
  weightPct: number;
  leftOut: boolean;
  /** Not in the index definition. */
  added: boolean;
  /** Weight set by hand: Scale the rest leaves it as it is. */
  edited: boolean;
  /** Empty: the basket's strategy. */
  strategy: AlgoStrategy | "";
  quantity: number;
  price: number;
  valueUsd: number;
  lotSize: number;
  /** The last checkBasket (cleared by any change to the draft). */
  checkState: BasketCheckState;
  checkText: string;
  /** Largest quantity within the line's own limits; 0 = none. */
  maxQty: number;
  /** Cut to at most this quantity (Cut to, in Check and send); 0 = none. */
  capQty: number;
  /** Once sent: PENDING, NOT_SENT or the order's status; "" for a draft. */
  lineStatus: string;
  orderId: string;
  /** 0 until sent; +1 per retry. The clOrdId is basketId.ric.attempt. */
  attempt: number;
  filledQty: number;
  avgPx: number;
  arrivalPrice: number;
  targetQty: number;
  /** The reject of the last attempt. */
  text: string;
}

export interface Basket {
  basketId: string;
  name: string;
  definitionId: string;
  owner: string;
  account: string;
  side: Side;
  notional: number;
  strategy: AlgoStrategy;
  endTime: string;
  status: BasketStatus;
  currency: string;
  created: number;
  lastUpdate: number;
  checkState: BasketCheckState;
  checkText: string;
  /** Who sent it, and the user its pending lines are sent as (a retry's). */
  sentBy: string;
  sentAt: number;
  sender?: TradingUser;
  sentValueUsd: number;
  cancelRequested: boolean;
  lines: BasketLine[];
}

/** Pace of sending: orders a second, and the most sent at once. */
export const BASKET_SEND_RATE = 50;
export const BASKET_SEND_BURST = 10;
/** How often the OMS timer calls BasketService.step. */
export const BASKET_STEP_MS = 100;
/** Leave this share of an order rate limit to other orders. */
const RATE_HEADROOM = 0.8;

const NEW_LINE = {
  strategy: "" as const,
  quantity: 0,
  price: 0,
  valueUsd: 0,
  checkState: BasketCheckState.None,
  checkText: "",
  maxQty: 0,
  capQty: 0,
  lineStatus: "",
  orderId: "",
  attempt: 0,
  filledQty: 0,
  avgPx: 0,
  arrivalPrice: 0,
  targetQty: 0,
  text: "",
};

/** A basket saved before phase 3 lacks the send fields. */
const restoredBasket = (saved: Basket): Basket => {
  const b: Partial<Basket> & Pick<Basket, "lines"> = saved;
  return {
    checkState: BasketCheckState.None,
    checkText: "",
    sentBy: "",
    sentAt: 0,
    sentValueUsd: 0,
    cancelRequested: false,
    ...b,
    lines: b.lines.map((l) => ({ ...NEW_LINE, ...l })),
  } as Basket;
};

/** Sent lines whose order is finished, or that were never sent. */
const isFinishedLine = (line: BasketLine) =>
  line.lineStatus === BasketLineStatus.NotSent ||
  (line.lineStatus !== BasketLineStatus.Pending &&
    line.lineStatus !== "" &&
    isTerminalStatus(line.lineStatus as OrdStatus));

const slippageBps = (side: Side, avgPx: number, arrival: number) =>
  avgPx > 0 && arrival > 0
    ? ((side === Side.Buy ? avgPx - arrival : arrival - avgPx) / arrival) * 1e4
    : 0;

/** What BasketService persists (see OmsEngine.registerState). */
export interface BasketState {
  seq: number;
  baskets: Basket[];
}

export const BASKET_STATE = "baskets";

/** Default strategy of a new basket (agreed 2026-12-15). */
export const DEFAULT_BASKET_STRATEGY = AlgoStrategy.Vwap;

export interface BasketServiceOptions {
  /** Sends the line orders, and the check's risk context. */
  engine: Pick<
    OmsEngine,
    | "accounts"
    | "riskContext"
    | "createOrder"
    | "cancelOrder"
    | "getOrder"
    | "findOrderByClOrdId"
    | "algoParamsError"
  >;
  gateway: OmsGateway;
  tables: TableSink;
  accessFor: (user: TradingUser) => AccessScope;
  /** Accounts in their configured order (the default is the first one). */
  accounts: () => Iterable<{ account: string; enabled: boolean }>;
  /** The EXCHANGE basket definitions (built-in and file). */
  definitions: () => readonly BasketDefinition[];
  clock?: () => number;
  /** Called after every change, to journal the state. */
  onStateChange?: () => void;
}

const fail = <T>(reason: RejectReason, text: string): OmsResult<T> => ({
  ok: false,
  reason,
  text,
});

const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Weights are kept to 4 decimal places of a percent. */
const roundWeight = (pct: number) => Math.round(pct * 1e4) / 1e4;

/**
 * Basket drafts (the baskets and basketLines tables): built from an index
 * definition, sized by USD notional. A draft is seen and changed only by its
 * owner.
 *
 * Sizing: each included line gets weight x notional, divided by the price
 * (last, else mid, else reference) and the USD rate, rounded down to the
 * lot. When the weights add up to more than 100% each is sized as its share
 * of the total, so the quantities never add up to more than the notional;
 * under 100% the rest is cash. Changing one weight never moves the others.
 */
export class BasketService {
  readonly #engine: BasketServiceOptions["engine"];
  readonly #gateway: OmsGateway;
  readonly #tables: TableSink;
  readonly #accessFor: (user: TradingUser) => AccessScope;
  readonly #accounts: BasketServiceOptions["accounts"];
  readonly #definitions: () => readonly BasketDefinition[];
  readonly #clock: () => number;
  readonly #onStateChange: () => void;
  #baskets = new Map<string, Basket>();
  #seq = 0;
  /** Send allowance (a token bucket at BASKET_SEND_RATE). */
  #tokens = BASKET_SEND_BURST;
  #tokensAt = 0;
  /** What was last written per row, to skip unchanged writes on step. */
  #written = new Map<string, string>();

  constructor(options: BasketServiceOptions) {
    this.#engine = options.engine;
    this.#gateway = options.gateway;
    this.#tables = options.tables;
    this.#accessFor = options.accessFor;
    this.#accounts = options.accounts;
    this.#definitions = options.definitions;
    this.#clock = options.clock ?? Date.now;
    this.#onStateChange = options.onStateChange ?? (() => {});
  }

  get(basketId: string): Readonly<Basket> | undefined {
    return this.#baskets.get(basketId);
  }

  /** A new draft from a basket definition, at the index weights. */
  create(
    user: TradingUser,
    request: CreateBasketRequest,
  ): OmsResult<BasketResponse> {
    const definition = this.#definitions().find(
      (d) => d.id === request.definitionId,
    );
    if (!definition) {
      return fail(
        RejectReason.InvalidRequest,
        `no basket definition ${request.definitionId}`,
      );
    }
    const access = this.#accessFor(user);
    const account = request.account ?? this.#defaultAccount(access);
    if (request.account && !canSeeAccount(access, request.account)) {
      return fail(RejectReason.PermissionDenied, `account ${request.account}`);
    }
    const endTime = request.endTime ?? "";
    if (endTime && !HH_MM.test(endTime)) {
      return fail(RejectReason.InvalidRequest, "endTime must be HH:MM");
    }
    const now = this.#clock();
    const basketId = `BSK-${++this.#seq}`;
    const basket: Basket = {
      basketId,
      name: request.name || definition.name,
      definitionId: definition.id,
      owner: user.name,
      account,
      side: request.side,
      notional: request.notional,
      strategy: request.strategy ?? DEFAULT_BASKET_STRATEGY,
      endTime,
      status: BasketStatus.Draft,
      currency: definition.currency,
      created: now,
      lastUpdate: now,
      checkState: BasketCheckState.None,
      checkText: "",
      sentBy: "",
      sentAt: 0,
      sentValueUsd: 0,
      cancelRequested: false,
      lines: definition.constituents.map(({ ric, weight }) => ({
        ...NEW_LINE,
        ric,
        indexWeightPct: roundWeight(weight * 100),
        weightPct: roundWeight(
          request.weights === "equal"
            ? 100 / definition.constituents.length
            : weight * 100,
        ),
        leftOut: false,
        added: false,
        edited: false,
        lotSize: 1,
      })),
    };
    this.#baskets.set(basketId, basket);
    this.#changed(basket);
    return { ok: true, value: { basketId } };
  }

  /** Add a name not in the basket, or put back (and reweight) one left out. */
  addLine(
    user: TradingUser,
    request: AddBasketLineRequest,
  ): OmsResult<BasketResponse> {
    const owned = this.#owned(user, request.basketId);
    if (!owned.ok) return owned;
    const basket = owned.value;
    const instrument = this.#gateway.getInstrument(request.ric);
    if (!instrument) {
      return fail(RejectReason.UnknownInstrument, request.ric);
    }
    if (
      (instrument.instrumentType ?? InstrumentType.Equity) !==
      InstrumentType.Equity
    ) {
      return fail(
        RejectReason.InvalidRequest,
        `${request.ric} is not an equity`,
      );
    }
    if (instrument.currency !== basket.currency) {
      return fail(
        RejectReason.InvalidRequest,
        `${request.ric} trades in ${instrument.currency}, the basket in ${basket.currency}`,
      );
    }
    const weightPct = roundWeight(request.weightPct);
    const line = basket.lines.find((l) => l.ric === request.ric);
    if (line) {
      if (!line.leftOut) {
        return fail(
          RejectReason.InvalidRequest,
          `${request.ric} is already in the basket`,
        );
      }
      Object.assign(line, {
        leftOut: false,
        weightPct,
        edited: weightPct !== line.indexWeightPct,
      });
    } else {
      basket.lines.push({
        ...NEW_LINE,
        ric: request.ric,
        indexWeightPct: 0,
        weightPct,
        leftOut: false,
        added: true,
        edited: true,
        lotSize: instrument.lotSize,
      });
    }
    this.#changed(basket);
    return { ok: true, value: { basketId: basket.basketId } };
  }

  /**
   * Scale the rest to 100%: the included lines whose weight was not set by
   * hand take what the hand-set ones leave, in their current proportions.
   */
  scaleWeights(user: TradingUser, basketId: string): OmsResult<BasketResponse> {
    const owned = this.#owned(user, basketId);
    if (!owned.ok) return owned;
    const basket = owned.value;
    const included = basket.lines.filter((l) => !l.leftOut);
    const fixed = included
      .filter((l) => l.edited)
      .reduce((sum, l) => sum + l.weightPct, 0);
    const rest = included.filter((l) => !l.edited);
    const restSum = rest.reduce((sum, l) => sum + l.weightPct, 0);
    if (rest.length === 0 || restSum <= 0) {
      return fail(
        RejectReason.InvalidRequest,
        "every weight was set by hand: there is nothing to scale",
      );
    }
    if (fixed >= 100) {
      return fail(
        RejectReason.InvalidRequest,
        `the weights set by hand add up to ${roundWeight(fixed)}%`,
      );
    }
    const factor = (100 - fixed) / restSum;
    for (const line of rest) {
      line.weightPct = roundWeight(line.weightPct * factor);
    }
    this.#changed(basket);
    return { ok: true, value: { basketId } };
  }

  /** Reset to index: every name at its index weight, added names removed. */
  resetWeights(user: TradingUser, basketId: string): OmsResult<BasketResponse> {
    const owned = this.#owned(user, basketId);
    if (!owned.ok) return owned;
    const basket = owned.value;
    for (const line of basket.lines.filter((l) => l.added)) {
      const key = basketLineKey(basketId, line.ric);
      this.#tables.deleteRow("basketLines", key);
      this.#written.delete(key);
    }
    basket.lines = basket.lines.filter((l) => !l.added);
    for (const line of basket.lines) {
      Object.assign(line, {
        weightPct: line.indexWeightPct,
        leftOut: false,
        edited: false,
        capQty: 0,
      });
    }
    this.#changed(basket);
    return { ok: true, value: { basketId } };
  }

  /** Delete a draft, or a finished basket (its orders stay). Owner only. */
  delete(user: TradingUser, basketId: string): OmsResult<BasketResponse> {
    const owned = this.#owned(user, basketId, true);
    if (!owned.ok) return owned;
    const basket = owned.value;
    this.#baskets.delete(basketId);
    for (const line of basket.lines) {
      this.#tables.deleteRow("basketLines", basketLineKey(basketId, line.ric));
    }
    this.#tables.deleteRow("baskets", basketId);
    this.#forget(basket);
    this.#onStateChange();
    return { ok: true, value: { basketId } };
  }

  /**
   * Check the whole draft (see checkBasket): every line as the order it
   * would send, and the gross limits added up over the lines. The result is
   * written to the rows (checkState, checkText, maxQty).
   */
  check(user: TradingUser, basketId: string): OmsResult<BasketCheckResponse> {
    const owned = this.#owned(user, basketId);
    if (!owned.ok) return owned;
    const basket = owned.value;
    // sized at the prices now, as it will be sent
    this.#write(basket);
    return { ok: true, value: this.#check(user, basket) };
  }

  /**
   * Check the draft again and send it: refused while BLOCKED, and a
   * WARNING needs `confirmed`. Lines then go out at a set pace (see step),
   * one MARKET parent order each, tagged with the basketId.
   */
  send(
    user: TradingUser,
    request: SendBasketRequest,
  ): OmsResult<BasketCheckResponse> {
    const owned = this.#owned(user, request.basketId);
    if (!owned.ok) return owned;
    const basket = owned.value;
    this.#write(basket);
    const result = this.#check(user, basket);
    if (result.state === BasketCheckState.Blocked) {
      return fail(
        RejectReason.InvalidRequest,
        `the basket is over a limit: ${this.#summary(result)}`,
      );
    }
    if (result.state === BasketCheckState.Warning && !request.confirmed) {
      return fail(
        RejectReason.InvalidRequest,
        `confirm to send: ${this.#summary(result)}`,
      );
    }
    const now = this.#clock();
    basket.status = BasketStatus.Sending;
    basket.sentBy = user.name;
    basket.sentAt = now;
    basket.sender = { name: user.name, authorizations: user.authorizations };
    for (const line of basket.lines) {
      const send = !line.leftOut && line.quantity > 0;
      line.lineStatus = send
        ? BasketLineStatus.Pending
        : BasketLineStatus.NotSent;
      line.attempt = send ? 1 : 0;
    }
    basket.sentValueUsd = basket.lines
      .filter((l) => l.lineStatus === BasketLineStatus.Pending)
      .reduce((sum, l) => sum + l.valueUsd, 0);
    basket.lastUpdate = now;
    this.#write(basket);
    this.#onStateChange();
    this.step(now);
    return { ok: true, value: result };
  }

  /**
   * Send rejected lines again (all, or those in `rics`), as the caller: a
   * new attempt, so a new clOrdId. Anyone who may trade the account.
   */
  retry(
    user: TradingUser,
    request: RetryBasketLinesRequest,
  ): OmsResult<BasketResponse> {
    const sent = this.#sentFor(user, request.basketId);
    if (!sent.ok) return sent;
    const basket = sent.value;
    if (basket.status === BasketStatus.Cancelled || basket.cancelRequested) {
      return fail(
        RejectReason.InvalidRequest,
        `basket ${basket.basketId} was cancelled`,
      );
    }
    const lines = this.#rejected(basket, request.rics);
    if (lines.length === 0) {
      return fail(RejectReason.InvalidRequest, "no rejected lines to retry");
    }
    for (const line of lines) {
      Object.assign(line, {
        lineStatus: BasketLineStatus.Pending,
        attempt: line.attempt + 1,
        orderId: "",
        text: "",
      });
    }
    basket.sender = { name: user.name, authorizations: user.authorizations };
    basket.status = BasketStatus.Sending;
    basket.lastUpdate = this.#clock();
    this.#write(basket);
    this.#onStateChange();
    this.step();
    return { ok: true, value: { basketId: basket.basketId } };
  }

  /**
   * Leave out rejected lines of a sent basket (all, or those in `rics`):
   * they are not retried, and their value leaves `sentValueUsd`, so the
   * basket's progress is over what is still meant to trade. Anyone who may
   * trade the account.
   */
  leaveOut(
    user: TradingUser,
    request: LeaveOutBasketLinesRequest,
  ): OmsResult<BasketResponse> {
    const sent = this.#sentFor(user, request.basketId);
    if (!sent.ok) return sent;
    const basket = sent.value;
    const lines = this.#rejected(basket, request.rics);
    if (lines.length === 0) {
      return fail(
        RejectReason.InvalidRequest,
        "no rejected lines to leave out",
      );
    }
    for (const line of lines) {
      line.leftOut = true;
      basket.sentValueUsd = Math.max(0, basket.sentValueUsd - line.valueUsd);
    }
    basket.lastUpdate = this.#clock();
    this.#follow(basket);
    this.#write(basket);
    this.#onStateChange();
    return { ok: true, value: { basketId: basket.basketId } };
  }

  /** A sent basket's rejected lines still in it (all, or those in `rics`). */
  #rejected(basket: Basket, rics?: string) {
    const only = rics
      ? new Set(rics.split(",").map((r) => r.trim()))
      : undefined;
    return basket.lines.filter(
      (l) =>
        !l.leftOut &&
        l.lineStatus === OrdStatus.Rejected &&
        (!only || only.has(l.ric)),
    );
  }

  /**
   * Cancel a sent basket: lines not yet sent are dropped and working orders
   * cancelled. It is CANCELLED once every order has finished.
   */
  cancel(user: TradingUser, basketId: string): OmsResult<BasketResponse> {
    const sent = this.#sentFor(user, basketId);
    if (!sent.ok) return sent;
    const basket = sent.value;
    if (isFinishedBasket(basket.status)) {
      return fail(
        RejectReason.InvalidRequest,
        `basket ${basketId} has finished`,
      );
    }
    basket.cancelRequested = true;
    const access = this.#accessFor(user);
    for (const line of basket.lines) {
      if (line.lineStatus === BasketLineStatus.Pending) {
        line.lineStatus = BasketLineStatus.NotSent;
        line.text = "cancelled before sending";
      } else if (line.orderId && !isFinishedLine(line)) {
        // an order already cancelling, or finishing, is not an error here
        this.#engine.cancelOrder(
          { orderId: line.orderId },
          { user: user.name, access },
        );
      }
    }
    basket.lastUpdate = this.#clock();
    this.#write(basket);
    this.#onStateChange();
    this.step();
    return { ok: true, value: { basketId } };
  }

  /**
   * Called on the OMS timer (BASKET_STEP_MS): send pending lines at the
   * pace allowed, then follow every sent line's order and the basket
   * totals. Writes only rows that changed.
   */
  step(now = this.#clock()) {
    this.#tokens = Math.min(
      BASKET_SEND_BURST,
      this.#tokens + ((now - this.#tokensAt) * BASKET_SEND_RATE) / 1000,
    );
    this.#tokensAt = now;
    let changed = false;
    for (const basket of this.#baskets.values()) {
      if (basket.status === BasketStatus.Draft) continue;
      if (isFinishedBasket(basket.status) && !this.#hasLiveLines(basket)) {
        continue;
      }
      const sent =
        basket.status === BasketStatus.Sending && this.#sendPending(basket);
      const followed = this.#follow(basket);
      if (sent || followed) {
        this.#write(basket);
        changed = true;
      }
    }
    if (changed) this.#onStateChange();
  }

  /**
   * Check one editCell on baskets (key basketId) or basketLines /
   * basketLinePrices (key "basketId|ric"). Returns the reason to refuse it.
   */
  checkEdit(
    user: TradingUser,
    table: "baskets" | "basketLines",
    key: string,
    column: string,
    value: unknown,
  ): string | undefined {
    const parsed = this.#parseEdit(user, table, key, column, value);
    return parsed.ok ? undefined : `${parsed.reason}: ${parsed.text}`;
  }

  /** Apply one editCell (checked again here). */
  editCell(
    user: TradingUser,
    table: "baskets" | "basketLines",
    key: string,
    column: string,
    value: unknown,
  ): OmsResult<BasketResponse> {
    const parsed = this.#parseEdit(user, table, key, column, value);
    if (!parsed.ok) return parsed;
    const { basket, line, value: parsedValue } = parsed.value;
    if (line) {
      if (column === "weightPct") {
        line.weightPct = roundWeight(parsedValue as number);
        line.edited = line.added || line.weightPct !== line.indexWeightPct;
      } else if (column === "leftOut") {
        line.leftOut = parsedValue as boolean;
      } else if (column === "capQty") {
        line.capQty = Math.max(0, Math.floor(parsedValue as number));
      } else {
        line.strategy = (parsedValue as AlgoStrategy | undefined) ?? "";
      }
    } else {
      (basket as unknown as Record<string, unknown>)[column] =
        column === "name" ? parsedValue || basket.name : parsedValue;
    }
    this.#changed(basket);
    return { ok: true, value: { basketId: basket.basketId } };
  }

  /** Write every basket; drafts are sized again at today's prices. */
  resizeAll() {
    for (const basket of this.#baskets.values()) this.#write(basket);
  }

  exportState(): BasketState {
    return {
      seq: this.#seq,
      baskets: [...this.#baskets.values()].map((b) => ({
        ...b,
        lines: b.lines.map((l) => ({ ...l })),
      })),
    };
  }

  restoreState(state: BasketState) {
    for (const basket of this.#baskets.values()) {
      for (const line of basket.lines) {
        this.#tables.deleteRow(
          "basketLines",
          basketLineKey(basket.basketId, line.ric),
        );
      }
      this.#tables.deleteRow("baskets", basket.basketId);
    }
    this.#seq = state.seq;
    this.#written.clear();
    this.#baskets = new Map(
      state.baskets.map((b) => [b.basketId, restoredBasket(b)]),
    );
    this.resizeAll();
  }

  #parseEdit(
    user: TradingUser,
    table: "baskets" | "basketLines",
    key: string,
    column: string,
    value: unknown,
  ): OmsResult<{ basket: Basket; line?: BasketLine; value: unknown }> {
    const basketId = table === "baskets" ? key : key.split("|")[0];
    const owned = this.#owned(user, basketId);
    if (!owned.ok) return owned;
    const basket = owned.value;
    if (table === "basketLines") {
      const line = basket.lines.find(
        (l) => basketLineKey(basketId, l.ric) === key,
      );
      if (!line) return fail(RejectReason.InvalidRequest, `no line ${key}`);
      if (
        !(BASKET_LINE_EDITABLE_COLUMNS as readonly string[]).includes(column)
      ) {
        return fail(RejectReason.InvalidRequest, `${column} is not editable`);
      }
      const valid = basketLineFieldParams({ [column]: value }, "value");
      if (!valid.ok) return fail(RejectReason.InvalidRequest, valid.errors[0]);
      const parsed = (valid.value as Record<string, unknown>)[column];
      if (column !== "strategy" && parsed === undefined) {
        return fail(RejectReason.InvalidRequest, `${column} needs a value`);
      }
      return { ok: true, value: { basket, line, value: parsed } };
    }
    if (!(BASKET_EDITABLE_COLUMNS as readonly string[]).includes(column)) {
      return fail(RejectReason.InvalidRequest, `${column} is not editable`);
    }
    const valid = basketFieldParams({ [column]: value }, "value");
    if (!valid.ok) return fail(RejectReason.InvalidRequest, valid.errors[0]);
    const parsed = (valid.value as Record<string, unknown>)[column];
    if (column === "endTime") {
      if (parsed && !HH_MM.test(String(parsed))) {
        return fail(RejectReason.InvalidRequest, "endTime must be HH:MM");
      }
      return { ok: true, value: { basket, value: parsed ?? "" } };
    }
    if (column !== "name" && parsed === undefined) {
      return fail(RejectReason.InvalidRequest, `${column} needs a value`);
    }
    if (column === "account" && !canSeeAccount(this.#accessFor(user), parsed)) {
      return fail(RejectReason.PermissionDenied, `account ${String(parsed)}`);
    }
    return { ok: true, value: { basket, value: parsed } };
  }

  /**
   * The caller's draft (or, with `finished`, their finished basket): anyone
   * else's, or a sent basket, is refused.
   */
  #owned(
    user: TradingUser,
    basketId: string,
    finished = false,
  ): OmsResult<Basket> {
    const basket = this.#baskets.get(basketId);
    // someone else's draft is reported as missing: its id is not theirs to see
    if (!basket || basket.owner !== user.name) {
      return fail(RejectReason.InvalidRequest, `no basket ${basketId}`);
    }
    if (
      basket.status !== BasketStatus.Draft &&
      !(finished && isFinishedBasket(basket.status))
    ) {
      return fail(
        RejectReason.InvalidRequest,
        `basket ${basketId} has been sent`,
      );
    }
    return { ok: true, value: basket };
  }

  /**
   * A sent basket the caller may act on: they can see its account (else it
   * is missing to them) and trade it.
   */
  #sentFor(user: TradingUser, basketId: string): OmsResult<Basket> {
    const basket = this.#baskets.get(basketId);
    const access = this.#accessFor(user);
    const visible =
      basket &&
      (basket.owner === user.name ||
        (basket.status !== BasketStatus.Draft &&
          canSeeAccount(access, basket.account)));
    if (!basket || !visible) {
      return fail(RejectReason.InvalidRequest, `no basket ${basketId}`);
    }
    if (basket.status === BasketStatus.Draft) {
      return fail(
        RejectReason.InvalidRequest,
        `basket ${basketId} has not been sent`,
      );
    }
    if (!access.canExecute || !canSeeAccount(access, basket.account)) {
      return fail(
        RejectReason.PermissionDenied,
        `${user.name} may not trade account ${basket.account}`,
      );
    }
    return { ok: true, value: basket };
  }

  #check(user: TradingUser, basket: Basket): BasketCheckResponse {
    const result = checkBasket(
      basket,
      this.#accessFor(user),
      this.#engine,
      (ric) =>
        (this.#gateway.getTopOfBook(ric)?.phase ??
          this.#gateway.getPhase(ric)) as TradingPhase | undefined,
    );
    basket.checkState = result.state;
    basket.checkText = result.messages.join("; ");
    for (const line of basket.lines) {
      const checked = result.lines.get(line.ric);
      line.checkState = checked?.state ?? BasketCheckState.None;
      line.checkText = checked?.text ?? "";
      line.maxQty = checked?.maxQty ?? 0;
    }
    this.#write(basket);
    this.#onStateChange();
    return {
      basketId: basket.basketId,
      state: result.state,
      messages: result.messages,
      lines: [...result.lines.values()].filter(
        (l) => l.state !== BasketCheckState.Ok,
      ),
    };
  }

  /** The reasons of a check, for an RPC error: the worst ones only. */
  #summary(result: BasketCheckResponse) {
    const lines = result.lines
      .filter((l) => l.state === result.state)
      .map((l) => `${l.ric}: ${l.text}`);
    const all = [...result.messages, ...lines];
    return all.length > 5
      ? `${all.slice(0, 5).join("; ")}; and ${all.length - 5} more`
      : all.join("; ");
  }

  /**
   * Send pending lines while the send allowance and the account's order
   * rate limits leave room. Returns whether anything changed.
   */
  #sendPending(basket: Basket) {
    const sender = basket.sender ?? { name: basket.sentBy, authorizations: [] };
    const access = this.#accessFor(sender);
    let changed = false;
    for (const line of basket.lines) {
      if (line.lineStatus !== BasketLineStatus.Pending) continue;
      if (this.#tokens < 1 || this.#rateFull(basket.account, line.ric)) break;
      const clOrdId = `${basket.basketId}.${line.ric}.${line.attempt}`;
      // after a restart the order may already exist: never send it twice
      const existing = this.#engine.findOrderByClOrdId(sender.name, clOrdId);
      if (existing) {
        line.orderId = existing.orderId;
        this.#followLine(basket, line, existing);
        changed = true;
        continue;
      }
      this.#tokens -= 1;
      const result = this.#engine.createOrder(
        { ...basketLineOrder(basket, line), clOrdId },
        { user: sender.name, access, basketId: basket.basketId },
      );
      changed = true;
      if (result.ok) {
        line.orderId = result.value.orderId;
        line.lineStatus = result.value.status;
        line.text = "";
      } else {
        line.orderId = result.orderId ?? "";
        line.lineStatus = OrdStatus.Rejected;
        line.text = `${result.reason}: ${result.text}`;
      }
    }
    return changed;
  }

  /** An order rate limit on the account is (nearly) used up. */
  #rateFull(account: string, ric: string) {
    const rates = this.#engine.riskContext(account, ric).totals?.rate ?? [];
    return rates.some(
      (r) => r.count + 1 > Math.max(1, Math.floor(r.soft * RATE_HEADROOM)),
    );
  }

  /** Follow every sent line's order; move the basket on. Returns whether anything changed. */
  #follow(basket: Basket) {
    let changed = false;
    for (const line of basket.lines) {
      if (!line.orderId) continue;
      const order = this.#engine.getOrder(line.orderId);
      // a finished order dropped by retention keeps its last values here
      if (order) changed = this.#followLine(basket, line, order) || changed;
    }
    const status = basket.lines.some(
      (l) => l.lineStatus === BasketLineStatus.Pending,
    )
      ? BasketStatus.Sending
      : basket.lines.every((l) => l.leftOut || isFinishedLine(l))
        ? basket.cancelRequested
          ? BasketStatus.Cancelled
          : BasketStatus.Done
        : BasketStatus.Working;
    if (status !== basket.status) {
      basket.status = status;
      basket.lastUpdate = this.#clock();
      changed = true;
    }
    return changed;
  }

  #followLine(basket: Basket, line: BasketLine, order: ParentOrder) {
    const { state } = order;
    const next = {
      lineStatus: state.status,
      filledQty: state.cumQty,
      avgPx: state.avgPx,
      arrivalPrice: order.arrivalPrice ?? 0,
      targetQty: order.algo ? order.algo.targetQty : state.quantity,
      text:
        state.status === OrdStatus.Rejected
          ? `${state.rejectReason ?? ""}: ${state.text ?? ""}`
          : line.text,
    };
    const changed = (Object.keys(next) as (keyof typeof next)[]).some(
      (k) => line[k] !== next[k],
    );
    if (changed) {
      Object.assign(line, next);
      basket.lastUpdate = this.#clock();
    }
    return changed;
  }

  #hasLiveLines(basket: Basket) {
    return basket.lines.some((l) => l.orderId && !isFinishedLine(l));
  }

  #forget(basket: Basket) {
    this.#written.delete(basket.basketId);
    for (const line of basket.lines) {
      this.#written.delete(basketLineKey(basket.basketId, line.ric));
    }
  }

  #defaultAccount(access: AccessScope) {
    for (const { account, enabled } of this.#accounts()) {
      if (enabled && access.canExecute && canSeeAccount(access, account)) {
        return account;
      }
    }
    return "";
  }

  /** A draft changed: its last check no longer holds. */
  #changed(basket: Basket) {
    basket.lastUpdate = this.#clock();
    basket.checkState = BasketCheckState.None;
    basket.checkText = "";
    for (const line of basket.lines) {
      Object.assign(line, {
        checkState: BasketCheckState.None,
        checkText: "",
        maxQty: 0,
      });
    }
    this.#write(basket);
    this.#onStateChange();
  }

  /** Write the basket's rows; a draft is sized at the current prices first. */
  #write(basket: Basket) {
    const included = basket.lines.filter((l) => !l.leftOut);
    const weightSum = included.reduce((sum, l) => sum + l.weightPct, 0);
    if (basket.status === BasketStatus.Draft) this.#size(basket, weightSum);
    const valueUsd = included.reduce((sum, l) => sum + l.valueUsd, 0);
    const sent = basket.lines.filter((l) => l.attempt > 0);
    const usd = (ric: string) => {
      const instrument = this.#gateway.getInstrument(ric);
      return instrument ? usdPerUnit(instrument) : 0;
    };
    let filledValueUsd = 0;
    let targetValueUsd = 0;
    let slippageWeighted = 0;
    for (const line of sent) {
      const rate = usd(line.ric);
      const filled = line.filledQty * line.avgPx * rate;
      filledValueUsd += filled;
      targetValueUsd += line.targetQty * line.price * rate;
      slippageWeighted +=
        filled * slippageBps(basket.side, line.avgPx, line.arrivalPrice);
    }
    const pct = (n: number) =>
      basket.sentValueUsd > 0 ? (n / basket.sentValueUsd) * 100 : 0;
    const count = (pred: (l: BasketLine) => boolean) =>
      sent.filter(pred).length;
    this.#writeRow("baskets", basket.basketId, {
      basketId: basket.basketId,
      name: basket.name,
      definitionId: basket.definitionId,
      owner: basket.owner,
      account: basket.account,
      side: basket.side,
      notional: basket.notional,
      strategy: basket.strategy,
      endTime: basket.endTime,
      status: basket.status,
      currency: basket.currency,
      lineCount: included.length,
      leftOutCount: basket.lines.length - included.length,
      changedCount: basket.lines.filter((l) => l.leftOut || l.added || l.edited)
        .length,
      weightPct: roundWeight(weightSum),
      valueUsd,
      cashUsd: Math.max(0, basket.notional - valueUsd),
      checkState: basket.checkState,
      checkText: basket.checkText,
      sentBy: basket.sentBy,
      sentAt: basket.sentAt,
      sentValueUsd: basket.sentValueUsd,
      filledValueUsd,
      filledPct: pct(filledValueUsd),
      targetPct: pct(targetValueUsd),
      slippageBps: filledValueUsd > 0 ? slippageWeighted / filledValueUsd : 0,
      pendingCount: count((l) => l.lineStatus === BasketLineStatus.Pending),
      workingCount: count(
        (l) =>
          l.lineStatus !== BasketLineStatus.Pending &&
          l.lineStatus !== BasketLineStatus.NotSent &&
          !isFinishedLine(l),
      ),
      filledCount: count((l) => l.lineStatus === OrdStatus.Filled),
      rejectedCount: count(
        (l) => !l.leftOut && l.lineStatus === OrdStatus.Rejected,
      ),
      finishedCount: basket.lines.filter((l) => !l.leftOut && isFinishedLine(l))
        .length,
      created: basket.created,
      lastUpdate: basket.lastUpdate,
    });
    for (const line of basket.lines) {
      const key = basketLineKey(basket.basketId, line.ric);
      this.#writeRow("basketLines", key, {
        key,
        basketId: basket.basketId,
        ric: line.ric,
        owner: basket.owner,
        account: basket.account,
        status: basket.status,
        side: basket.side,
        indexWeightPct: line.indexWeightPct,
        weightPct: line.weightPct,
        leftOut: line.leftOut,
        added: line.added,
        edited: line.edited,
        quantity: line.quantity,
        price: line.price,
        valueUsd: line.valueUsd,
        lotSize: line.lotSize,
        strategy: line.strategy,
        checkState: line.checkState,
        checkText: line.checkText,
        maxQty: line.maxQty,
        capQty: line.capQty,
        lineStatus: line.lineStatus,
        orderId: line.orderId,
        attempt: line.attempt,
        filledQty: line.filledQty,
        avgPx: line.avgPx,
        arrivalPrice: line.arrivalPrice,
        targetQty: line.targetQty,
        slippageBps: slippageBps(basket.side, line.avgPx, line.arrivalPrice),
        text: line.text,
        lastUpdate: basket.lastUpdate,
      });
    }
  }

  /** Write a row unless it is what was last written. */
  #writeRow(
    table: "baskets" | "basketLines",
    key: string,
    row: Record<string, unknown>,
  ) {
    const seen = JSON.stringify(row);
    if (this.#written.get(key) === seen) return;
    this.#written.set(key, seen);
    if (table === "baskets") this.#tables.basket(row);
    else this.#tables.basketLine(row);
  }

  /** Size a draft's lines at the current prices (see the class comment). */
  #size(basket: Basket, weightSum: number) {
    const scale = weightSum > 100 ? 100 / weightSum : 1;
    for (const line of basket.lines) {
      const instrument = this.#gateway.getInstrument(line.ric);
      if (!instrument) {
        Object.assign(line, { quantity: 0, price: 0, valueUsd: 0 });
        continue;
      }
      const price = referencePrice(
        instrument,
        this.#gateway.getTopOfBook(line.ric),
      );
      const rate = usdPerUnit(instrument);
      const lot = Math.max(1, instrument.lotSize);
      const budget = line.leftOut
        ? 0
        : (line.weightPct / 100) * scale * basket.notional;
      let quantity =
        price > 0 && rate > 0
          ? Math.floor(budget / (price * rate) / lot) * lot
          : 0;
      // floating point must never round a line over its share
      if (quantity > 0 && quantity * price * rate > budget) quantity -= lot;
      if (line.capQty > 0) {
        quantity = Math.min(quantity, Math.floor(line.capQty / lot) * lot);
      }
      Object.assign(line, {
        quantity,
        price,
        valueUsd: quantity * price * rate,
        lotSize: lot,
      });
    }
  }
}
