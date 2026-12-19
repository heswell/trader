import {
  BasketCheckState,
  type BasketCheckLine,
  LimitMetric,
  LimitState,
  limitState,
  OrdType,
  RejectReason,
  TimeInForce,
  TradingPhase,
} from "@heswell/trading-schemas";
import type { OmsEngine } from "../engine/OmsEngine";
import { type AccessScope, canSeeAccount } from "../permissions/access";
import {
  type LimitCheck,
  limitChecks,
  staticReject,
} from "../risk/preTradeRisk";
import type { Basket, BasketLine } from "./BasketService";

/** What the check needs from the engine. */
export type BasketCheckEngine = Pick<
  OmsEngine,
  "accounts" | "riskContext" | "algoParamsError"
>;

export interface BasketCheckResult {
  state: BasketCheckState;
  /** Basket-wide reasons: the account, limits on the lines added up. */
  messages: string[];
  /** Every line sent or checked, by ric (left-out lines are not checked). */
  lines: Map<string, BasketCheckLine>;
}

const RANK: Record<BasketCheckState, number> = {
  [BasketCheckState.None]: 0,
  [BasketCheckState.Ok]: 1,
  [BasketCheckState.Warning]: 2,
  [BasketCheckState.Blocked]: 3,
};
export const worstCheckState = (states: Iterable<BasketCheckState>) => {
  let worst: BasketCheckState = BasketCheckState.Ok;
  for (const state of states) if (RANK[state] > RANK[worst]) worst = state;
  return worst;
};

/** Rejects that come from the account, not the line: they block the basket. */
const ACCOUNT_REJECTS = new Set<string>([
  RejectReason.UnknownAccount,
  RejectReason.AccountDisabled,
  RejectReason.KillSwitch,
]);

/** How a limit reads in a warning. */
const NEAR_LABEL: Partial<Record<string, string>> = {
  [LimitMetric.OrderQty]: "Order quantity",
  [LimitMetric.OrderNotional]: "Order notional",
  [LimitMetric.PositionNotional]: "Position",
  [LimitMetric.NetDelta]: "Net delta",
};

const nearText = (check: LimitCheck) => {
  const limit =
    check.metric === LimitMetric.OrderQty
      ? Math.round(check.soft).toLocaleString("en-US")
      : fmtUsd(check.soft);
  return `${NEAR_LABEL[check.metric] ?? check.metric} near the limit of ${limit} (${check.entityId})`;
};

const fmtUsd = (n: number) => `${Math.round(n).toLocaleString("en-US")} USD`;

/**
 * An algo settings error in the basket's terms: the order's durationMins /
 * endTime is the basket's Until.
 */
const basketAlgoText = (strategy: string, text: string) =>
  /durationMins or endTime/.test(text)
    ? `${strategy} needs an end time: this market has no session close. Set Until`
    : text.replace(/^the algo end time/, "Until");

/**
 * The order a basket line sends: a MARKET parent worked by the line's (else
 * the basket's) strategy, DAY.
 */
export const basketLineOrder = (basket: Basket, line: BasketLine) => ({
  account: basket.account,
  ric: line.ric,
  side: basket.side,
  ordType: OrdType.Market,
  quantity: line.quantity,
  timeInForce: TimeInForce.Day,
  strategy: line.strategy || basket.strategy,
  ...(basket.endTime ? { endTime: basket.endTime } : {}),
});

/**
 * Check a whole basket before anything is sent. Each line is checked as the
 * order it would send (the account, kill switch and instrument checks, then
 * every limit), and the gross position limits are added up over all the
 * lines: one order at a time could not see the lines still to come.
 *
 * - BLOCKED: the account cannot trade, or a line is over a limit (soft or
 *   hard: a basket never overrides). Cut the line or leave it out.
 * - WARNING: near a limit, a halted name, or a line under one lot (not sent).
 * - The order rate is not checked: sending is paced below it.
 */
export const checkBasket = (
  basket: Basket,
  access: AccessScope,
  engine: BasketCheckEngine,
  phaseOf: (ric: string) => TradingPhase | undefined,
): BasketCheckResult => {
  const messages: string[] = [];
  const blocked = (text: string) => {
    messages.push(text);
    states.push(BasketCheckState.Blocked);
  };
  const states: BasketCheckState[] = [];
  const lines = new Map<string, BasketCheckLine>();
  const account = engine.accounts.get(basket.account);
  if (!basket.account) blocked("Choose an account");
  else if (!account || !canSeeAccount(access, basket.account)) {
    blocked(`Account ${basket.account} is not available`);
  } else if (!access.canExecute) {
    blocked(`You may not trade account ${basket.account}`);
  }
  const included = basket.lines.filter((l) => !l.leftOut);
  if (!included.some((l) => l.quantity > 0)) blocked("Nothing to send");
  if (messages.length > 0 || !account) {
    return { state: BasketCheckState.Blocked, messages, lines };
  }

  // the strategies' settings (end time, a session to run to), once each
  const strategies = new Set(
    included.map((l) => l.strategy || basket.strategy),
  );
  for (const strategy of strategies) {
    const line = included.find(
      (l) => (l.strategy || basket.strategy) === strategy,
    );
    if (!line) continue;
    const invalid = engine.algoParamsError({
      ...basketLineOrder(basket, line),
      quantity: Math.max(1, line.quantity),
    });
    if (invalid) blocked(basketAlgoText(strategy, invalid.text));
  }
  if (messages.length > 0) {
    return { state: BasketCheckState.Blocked, messages, lines };
  }

  /** Gross limits by limitKey: the usage before, and what each line adds. */
  const gross = new Map<string, { check: LimitCheck; added: number }>();
  const accountMessages = new Set<string>();
  for (const line of included) {
    const set = (state: BasketCheckState, text: string, maxQty?: number) => {
      lines.set(line.ric, {
        ric: line.ric,
        state,
        text,
        ...(maxQty !== undefined ? { maxQty } : {}),
      });
      states.push(state);
    };
    if (line.quantity <= 0) {
      set(BasketCheckState.Warning, "Under one lot at this weight: not sent");
      continue;
    }
    const order = basketLineOrder(basket, line);
    const ctx = engine.riskContext(basket.account, line.ric);
    const halted = phaseOf(line.ric) === TradingPhase.Halted;
    // a halted name is not refused here: it is rejected when sent, unless
    // it has resumed, and the others carry on
    const reject = staticReject(order, ctx);
    if (reject && ACCOUNT_REJECTS.has(reject.reason)) {
      accountMessages.add(reject.text);
      continue;
    }
    if (reject && !halted) {
      set(BasketCheckState.Blocked, reject.text);
      continue;
    }
    if (!ctx.instrument) continue;
    const checks = limitChecks(order, account, ctx.instrument, ctx);
    const own = checks.filter(
      (c) =>
        c.metric !== LimitMetric.GrossPositionNotional &&
        c.metric !== LimitMetric.OrderRate,
    );
    for (const check of checks) {
      if (check.metric !== LimitMetric.GrossPositionNotional) continue;
      const entry = gross.get(check.limitKey) ?? { check, added: 0 };
      entry.added += check.after - check.before;
      gross.set(check.limitKey, entry);
    }
    const breaches = own.filter((c) => c.breach);
    if (breaches.length > 0) {
      const caps = breaches.flatMap((c) =>
        c.maxQty !== undefined ? [c.maxQty] : [],
      );
      set(
        BasketCheckState.Blocked,
        breaches.map((c) => c.text).join("; "),
        caps.length > 0 ? Math.max(0, Math.min(...caps)) : undefined,
      );
      continue;
    }
    const near = own.filter(
      (c) => c.state !== LimitState.Ok && c.after > c.before,
    );
    if (halted) {
      set(
        BasketCheckState.Warning,
        `${line.ric} is halted: rejected when sent unless it resumes`,
      );
    } else if (near.length > 0) {
      set(BasketCheckState.Warning, near.map(nearText).join("; "));
    } else {
      set(BasketCheckState.Ok, "");
    }
  }
  for (const text of accountMessages) blocked(text);

  for (const { check, added } of gross.values()) {
    const after = check.before + added;
    const state = limitState(after, check);
    if (added <= 0) continue;
    if (state === LimitState.SoftBreach || state === LimitState.HardBreach) {
      blocked(
        `Gross position notional of ${check.entityId} would be ${fmtUsd(after)}, max ${fmtUsd(check.soft)}`,
      );
    } else if (state === LimitState.Warning) {
      messages.push(
        `Gross position notional of ${check.entityId} would be ${fmtUsd(after)}, near its limit of ${fmtUsd(check.soft)}`,
      );
      states.push(BasketCheckState.Warning);
    }
  }
  return { state: worstCheckState(states), messages, lines };
};
