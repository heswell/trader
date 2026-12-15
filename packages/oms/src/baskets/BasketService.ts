import type { BasketDefinition } from "@heswell/exchange-sim/engine";
import {
  AlgoStrategy,
  BASKET_EDITABLE_COLUMNS,
  BASKET_LINE_EDITABLE_COLUMNS,
  type AddBasketLineRequest,
  type BasketResponse,
  BasketStatus,
  basketFieldParams,
  basketLineFieldParams,
  basketLineKey,
  type CreateBasketRequest,
  InstrumentType,
  RejectReason,
  type Side,
  usdPerUnit,
} from "@heswell/trading-schemas";
import type { OmsResult } from "../engine/OmsEngine";
import type { OmsGateway } from "../engine/gateway";
import type { TableSink } from "../modules/oms/TableSink";
import {
  type AccessScope,
  canSeeAccount,
  type TradingUser,
} from "../permissions/access";
import { referencePrice } from "../risk/preTradeRisk";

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
  lines: BasketLine[];
}

/** What BasketService persists (see OmsEngine.registerState). */
export interface BasketState {
  seq: number;
  baskets: Basket[];
}

export const BASKET_STATE = "baskets";

/** Default strategy of a new basket (agreed 2026-12-15). */
export const DEFAULT_BASKET_STRATEGY = AlgoStrategy.Vwap;

export interface BasketServiceOptions {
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
  readonly #gateway: OmsGateway;
  readonly #tables: TableSink;
  readonly #accessFor: (user: TradingUser) => AccessScope;
  readonly #accounts: BasketServiceOptions["accounts"];
  readonly #definitions: () => readonly BasketDefinition[];
  readonly #clock: () => number;
  readonly #onStateChange: () => void;
  #baskets = new Map<string, Basket>();
  #seq = 0;

  constructor(options: BasketServiceOptions) {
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
      lines: definition.constituents.map(({ ric, weight }) => ({
        ric,
        indexWeightPct: roundWeight(weight * 100),
        weightPct: roundWeight(weight * 100),
        leftOut: false,
        added: false,
        edited: false,
        strategy: "",
        quantity: 0,
        price: 0,
        valueUsd: 0,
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
        ric: request.ric,
        indexWeightPct: 0,
        weightPct,
        leftOut: false,
        added: true,
        edited: true,
        strategy: "",
        quantity: 0,
        price: 0,
        valueUsd: 0,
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
      this.#tables.deleteRow("basketLines", basketLineKey(basketId, line.ric));
    }
    basket.lines = basket.lines.filter((l) => !l.added);
    for (const line of basket.lines) {
      Object.assign(line, {
        weightPct: line.indexWeightPct,
        leftOut: false,
        edited: false,
      });
    }
    this.#changed(basket);
    return { ok: true, value: { basketId } };
  }

  delete(user: TradingUser, basketId: string): OmsResult<BasketResponse> {
    const owned = this.#owned(user, basketId);
    if (!owned.ok) return owned;
    const basket = owned.value;
    this.#baskets.delete(basketId);
    for (const line of basket.lines) {
      this.#tables.deleteRow("basketLines", basketLineKey(basketId, line.ric));
    }
    this.#tables.deleteRow("baskets", basketId);
    this.#onStateChange();
    return { ok: true, value: { basketId } };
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

  /** Size every basket again at today's prices (e.g. after a restart). */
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
    this.#baskets = new Map(
      state.baskets.map((b) => [
        b.basketId,
        { ...b, lines: b.lines.map((l) => ({ ...l })) },
      ]),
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

  /** The caller's draft: anyone else's, or a sent basket, is refused. */
  #owned(user: TradingUser, basketId: string): OmsResult<Basket> {
    const basket = this.#baskets.get(basketId);
    // someone else's draft is reported as missing: its id is not theirs to see
    if (!basket || basket.owner !== user.name) {
      return fail(RejectReason.InvalidRequest, `no basket ${basketId}`);
    }
    if (basket.status !== BasketStatus.Draft) {
      return fail(
        RejectReason.InvalidRequest,
        `basket ${basketId} has been sent`,
      );
    }
    return { ok: true, value: basket };
  }

  #defaultAccount(access: AccessScope) {
    for (const { account, enabled } of this.#accounts()) {
      if (enabled && access.canExecute && canSeeAccount(access, account)) {
        return account;
      }
    }
    return "";
  }

  #changed(basket: Basket) {
    basket.lastUpdate = this.#clock();
    this.#write(basket);
    this.#onStateChange();
  }

  /** Size the basket at the current prices and write its rows. */
  #write(basket: Basket) {
    const included = basket.lines.filter((l) => !l.leftOut);
    const weightSum = included.reduce((sum, l) => sum + l.weightPct, 0);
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
      Object.assign(line, {
        quantity,
        price,
        valueUsd: quantity * price * rate,
        lotSize: lot,
      });
    }
    const valueUsd = included.reduce((sum, l) => sum + l.valueUsd, 0);
    this.#tables.basket({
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
      created: basket.created,
      lastUpdate: basket.lastUpdate,
    });
    for (const line of basket.lines) {
      this.#tables.basketLine({
        key: basketLineKey(basket.basketId, line.ric),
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
        lastUpdate: basket.lastUpdate,
      });
    }
  }
}
