import {
  BasketCheckState,
  BasketLineStatus,
  BasketStatus,
  isFinishedBasket,
  OrdStatus,
  RejectReason,
  Side,
} from "@heswell/trading-schemas";
import { formatQuantity } from "../../utils/formatting";
import { WORKING_STATUSES } from "../../utils/orderStatus";
import { parseQuantity } from "../OrderTicket/orderTicketModel";

/** The baskets columns the page and panel read. */
export const BASKET_COLUMNS = [
  "basketId",
  "name",
  "definitionId",
  "owner",
  "account",
  "side",
  "notional",
  "strategy",
  "endTime",
  "status",
  "currency",
  "lineCount",
  "leftOutCount",
  "changedCount",
  "weightPct",
  "valueUsd",
  "cashUsd",
  "checkState",
  "checkText",
  "sentBy",
  "sentAt",
  "sentValueUsd",
  "filledValueUsd",
  "filledPct",
  "targetPct",
  "slippageBps",
  "pendingCount",
  "workingCount",
  "filledCount",
  "rejectedCount",
  "created",
  "lastUpdate",
];

/** The basketLinePrices columns of the weights grid. */
export const BASKET_LINE_COLUMNS = [
  "key",
  "basketId",
  "ric",
  "indexWeightPct",
  "weightPct",
  "leftOut",
  "added",
  "edited",
  "quantity",
  "price",
  "valueUsd",
  "lotSize",
  "strategy",
  "checkState",
  "checkText",
  "maxQty",
  "capQty",
  "lineStatus",
  "orderId",
  "attempt",
  "filledQty",
  "avgPx",
  "arrivalPrice",
  "targetQty",
  "slippageBps",
  "text",
];

export interface Basket {
  basketId: string;
  name: string;
  definitionId: string;
  owner: string;
  account: string;
  side: Side;
  notional: number;
  strategy: string;
  endTime: string;
  status: BasketStatus;
  currency: string;
  lineCount: number;
  leftOutCount: number;
  changedCount: number;
  weightPct: number;
  valueUsd: number;
  cashUsd: number;
  checkState: BasketCheckState;
  checkText: string;
  sentBy: string;
  sentAt: number;
  sentValueUsd: number;
  filledValueUsd: number;
  filledPct: number;
  targetPct: number;
  slippageBps: number;
  pendingCount: number;
  workingCount: number;
  filledCount: number;
  rejectedCount: number;
  created: number;
  lastUpdate: number;
}

export interface BasketLine {
  key: string;
  basketId: string;
  ric: string;
  indexWeightPct: number;
  weightPct: number;
  leftOut: boolean;
  added: boolean;
  edited: boolean;
  quantity: number;
  price: number;
  valueUsd: number;
  lotSize: number;
  strategy: string;
  checkState: BasketCheckState;
  checkText: string;
  maxQty: number;
  capQty: number;
  lineStatus: string;
  orderId: string;
  attempt: number;
  filledQty: number;
  avgPx: number;
  arrivalPrice: number;
  targetQty: number;
  slippageBps: number;
  text: string;
}

const num = (value: unknown) => (typeof value === "number" ? value : 0);
const str = (value: unknown) => (typeof value === "string" ? value : "");

/** A `baskets` row as a Basket. */
export const toBasket = (row: Record<string, unknown>): Basket => ({
  basketId: str(row.basketId),
  name: str(row.name),
  definitionId: str(row.definitionId),
  owner: str(row.owner),
  account: str(row.account),
  side: (str(row.side) || Side.Buy) as Side,
  notional: num(row.notional),
  strategy: str(row.strategy),
  endTime: str(row.endTime),
  status: (str(row.status) || BasketStatus.Draft) as BasketStatus,
  currency: str(row.currency),
  lineCount: num(row.lineCount),
  leftOutCount: num(row.leftOutCount),
  changedCount: num(row.changedCount),
  weightPct: num(row.weightPct),
  valueUsd: num(row.valueUsd),
  cashUsd: num(row.cashUsd),
  checkState: str(row.checkState) as BasketCheckState,
  checkText: str(row.checkText),
  sentBy: str(row.sentBy),
  sentAt: num(row.sentAt),
  sentValueUsd: num(row.sentValueUsd),
  filledValueUsd: num(row.filledValueUsd),
  filledPct: num(row.filledPct),
  targetPct: num(row.targetPct),
  slippageBps: num(row.slippageBps),
  pendingCount: num(row.pendingCount),
  workingCount: num(row.workingCount),
  filledCount: num(row.filledCount),
  rejectedCount: num(row.rejectedCount),
  created: num(row.created),
  lastUpdate: num(row.lastUpdate),
});

/** A `basketLines` (or `basketLinePrices`) row as a BasketLine. */
export const toBasketLine = (row: Record<string, unknown>): BasketLine => ({
  key: str(row.key),
  basketId: str(row.basketId),
  ric: str(row.ric),
  indexWeightPct: num(row.indexWeightPct),
  weightPct: num(row.weightPct),
  leftOut: row.leftOut === true,
  added: row.added === true,
  edited: row.edited === true,
  quantity: num(row.quantity),
  price: num(row.price),
  valueUsd: num(row.valueUsd),
  lotSize: num(row.lotSize) || 1,
  strategy: str(row.strategy),
  checkState: str(row.checkState) as BasketCheckState,
  checkText: str(row.checkText),
  maxQty: num(row.maxQty),
  capQty: num(row.capQty),
  lineStatus: str(row.lineStatus),
  orderId: str(row.orderId),
  attempt: num(row.attempt),
  filledQty: num(row.filledQty),
  avgPx: num(row.avgPx),
  arrivalPrice: num(row.arrivalPrice),
  targetQty: num(row.targetQty),
  slippageBps: num(row.slippageBps),
  text: str(row.text),
});

/** True while the basket can still be edited and sent. */
export const isDraft = (basket: Pick<Basket, "status">) =>
  basket.status === BasketStatus.Draft;

export interface BasketSections {
  drafts: Basket[];
  working: Basket[];
  done: Basket[];
}

/** The list's sections: drafts, working (sending or working), done; newest first. */
export const basketSections = (baskets: readonly Basket[]): BasketSections => {
  const newest = (a: Basket, b: Basket) =>
    b.lastUpdate - a.lastUpdate || a.basketId.localeCompare(b.basketId);
  const sorted = [...baskets].sort(newest);
  return {
    drafts: sorted.filter(isDraft),
    working: sorted.filter((b) => !isDraft(b) && !isFinishedBasket(b.status)),
    done: sorted.filter((b) => isFinishedBasket(b.status)),
  };
};

/** USD in short: 10.0m, 650k, 900. */
export const formatUsdShort = (usd: number) => {
  const abs = Math.abs(usd);
  if (abs >= 1e9) return `${(usd / 1e9).toFixed(1)}bn`;
  if (abs >= 1e6) return `${(usd / 1e6).toFixed(1)}m`;
  if (abs >= 1e3) return `${Math.round(usd / 1e3)}k`;
  return String(Math.round(usd));
};

/** Whole USD with grouping: 9,999,274. */
export const formatUsd = (usd: number) =>
  Math.round(usd).toLocaleString("en-US");

const sideLabel = (side: Side) => (side === Side.Sell ? "Sell" : "Buy");

const dayLabel = (epoch: number) =>
  new Date(epoch).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });

/**
 * The list's second line: "Buy · 97 names · 10.0m USD"; a finished basket
 * shows the day it was sent instead of its notional.
 */
export const basketSummary = (basket: Basket) => {
  const names = basket.lineCount - basket.leftOutCount;
  const tail =
    isFinishedBasket(basket.status) && basket.sentAt > 0
      ? dayLabel(basket.sentAt)
      : `${formatUsdShort(basket.notional)} USD`;
  return `${sideLabel(basket.side)} · ${names} names · ${tail}`;
};

/** Status as the panel's picker shows it: Draft, Sending, Working, Done, Cancelled. */
export const statusLabel = (status: BasketStatus | string) =>
  status ? status.charAt(0) + status.slice(1).toLowerCase() : "";

const CHECK_RANK: Record<string, number> = {
  [BasketCheckState.Blocked]: 0,
  [BasketCheckState.Warning]: 1,
};

/**
 * The grid's order: lines that need attention first (over a limit, then
 * near one), then by index weight, largest first. Editing a weight never
 * moves a line; added names (no index weight) come last, by weight.
 */
export const sortBasketLines = (lines: readonly BasketLine[]) =>
  [...lines].sort(
    (a, b) =>
      (CHECK_RANK[a.checkState] ?? 2) - (CHECK_RANK[b.checkState] ?? 2) ||
      b.indexWeightPct - a.indexWeightPct ||
      b.weightPct - a.weightPct ||
      a.ric.localeCompare(b.ric),
  );

export type CheckTone = "error" | "warning" | "neutral" | "muted";

/** The Check column: a short label, its tone, and the full text for the tooltip. */
export const lineCheckLabel = (
  line: BasketLine,
  { compact = false }: { compact?: boolean } = {},
): { label: string; tone: CheckTone; title: string } => {
  const title = line.checkText;
  if (line.leftOut) return { label: "Left out", tone: "muted", title: "" };
  if (line.checkState === BasketCheckState.Blocked) {
    return {
      label:
        line.maxQty > 0 && !compact
          ? `Over limit of ${formatQuantity(line.maxQty)}`
          : "Over limit",
      tone: "error",
      title,
    };
  }
  if (line.checkState === BasketCheckState.Warning) {
    const label = /halted/i.test(title)
      ? "Halted"
      : /one lot/i.test(title)
        ? "Under one lot"
        : compact
          ? "Near limit"
          : "Near a limit";
    return { label, tone: "warning", title };
  }
  if (line.capQty > 0) {
    return {
      label: `Cut to ${formatQuantity(line.capQty)}`,
      tone: "neutral",
      title: "",
    };
  }
  if (line.checkState === BasketCheckState.Ok) {
    return { label: "OK", tone: "neutral", title: "" };
  }
  return { label: "–", tone: "muted", title: "Not checked yet" };
};

export interface BasketTotals {
  names: number;
  over: number;
  near: number;
  weightPct: number;
  valueUsd: number;
  /** Notional not used: rounding to the lot, cuts, weights under 100%. */
  cashUsd: number;
}

/** The footer: counts and totals over the lines that are not left out. */
export const basketTotals = (
  basket: Pick<Basket, "notional">,
  lines: readonly BasketLine[],
): BasketTotals => {
  const included = lines.filter((l) => !l.leftOut);
  const valueUsd = included.reduce((sum, l) => sum + l.valueUsd, 0);
  return {
    names: included.length,
    over: included.filter((l) => l.checkState === BasketCheckState.Blocked)
      .length,
    near: included.filter((l) => l.checkState === BasketCheckState.Warning)
      .length,
    weightPct: included.reduce((sum, l) => sum + l.weightPct, 0),
    valueUsd,
    cashUsd: Math.max(0, basket.notional - valueUsd),
  };
};

/** Weights within this much of 100% count as 100%. */
const WEIGHT_TOLERANCE = 0.005;

/** True when the weights add up to less than 100% (within 0.005). */
export const weightsShort = (weightPct: number) =>
  weightPct < 100 - WEIGHT_TOLERANCE;

/** Notional input: `10m`, `2.5m`, `750k`, `1,000,000`. NaN if not a number. */
export const parseNotional = (text: string) => parseQuantity(text);

/** Weight input: `4`, `4.25`, `4.25%`. NaN if not a weight. */
export const parseWeight = (text: string) => {
  const match = /^\s*(\d*\.?\d*)\s*%?\s*$/.exec(text);
  if (!match || match[1] === "" || match[1] === ".") return Number.NaN;
  const value = Number(match[1]);
  return value <= 100 ? value : Number.NaN;
};

/** A weight % to two decimals. */
export const formatWeight = (weightPct: number) => weightPct.toFixed(2);

/** Pace of sending (BASKET_SEND_RATE in the OMS), orders a second. */
export const BASKET_SEND_RATE = 50;

/** "about 2 seconds" to send `orders` at the OMS pace. */
export const sendDuration = (orders: number) => {
  const seconds = Math.max(1, Math.ceil(orders / BASKET_SEND_RATE));
  return seconds === 1 ? "about a second" : `about ${seconds} seconds`;
};

/* ---------- a sent basket (the Live board) ---------- */

/** The working view's filter: every line sent, or those in one state. */
export type BasketLineFilter = "all" | "working" | "filled" | "rejected";

const LIVE_STATUSES = new Set<string>([
  BasketLineStatus.Pending,
  ...WORKING_STATUSES,
]);

/** Which filter a sent line falls in, besides "all". */
export const lineState = (
  line: Pick<BasketLine, "lineStatus" | "leftOut">,
): Exclude<BasketLineFilter, "all"> | undefined =>
  line.lineStatus === OrdStatus.Rejected && !line.leftOut
    ? "rejected"
    : line.lineStatus === OrdStatus.Filled
      ? "filled"
      : LIVE_STATUSES.has(line.lineStatus)
        ? "working"
        : undefined;

/**
 * The lines of a sent basket, as the working view lists them: rejected
 * lines first (they need the trader), then by weight, largest first. Lines
 * left out before sending are not part of it.
 */
export const sentLines = (lines: readonly BasketLine[]) =>
  lines
    .filter(
      (l) =>
        l.attempt > 0 || (!l.leftOut && l.lineStatus !== "" && l.quantity > 0),
    )
    .sort(
      (a, b) =>
        Number(lineState(b) === "rejected") -
          Number(lineState(a) === "rejected") ||
        Number(a.leftOut) - Number(b.leftOut) ||
        b.weightPct - a.weightPct ||
        a.ric.localeCompare(b.ric),
    );

/** How many sent lines each filter shows. */
export const lineCounts = (lines: readonly BasketLine[]) => {
  const counts = { all: lines.length, working: 0, filled: 0, rejected: 0 };
  for (const line of lines) {
    const state = lineState(line);
    if (state) counts[state] += 1;
  }
  return counts;
};

const REJECT_WORDS: Record<string, string> = {
  [RejectReason.InstrumentHalted]: "halted",
  [RejectReason.MarketClosed]: "market closed",
  [RejectReason.KillSwitch]: "kill switch",
  [RejectReason.ExceedsMaxQuantity]: "over a limit",
  [RejectReason.ExceedsMaxNotional]: "over a limit",
  [RejectReason.ExceedsMaxGrossNotional]: "over a limit",
  [RejectReason.ExceedsOrderRate]: "order rate",
  [RejectReason.AccountDisabled]: "account disabled",
  [RejectReason.RestrictedInstrument]: "restricted",
};

/**
 * A sent line's status in words: "Rejected: halted", "Waiting to send",
 * "Not sent", "Left out", or undefined for an order status (the badge).
 * A line's text is "REASON: detail".
 */
export const lineStatusLabel = (
  line: Pick<BasketLine, "lineStatus" | "leftOut" | "text">,
) => {
  if (line.leftOut) return "Left out";
  if (line.lineStatus === BasketLineStatus.Pending) return "Waiting to send";
  if (line.lineStatus === BasketLineStatus.NotSent) return "Not sent";
  if (line.lineStatus === OrdStatus.Rejected) {
    const reason = line.text.split(":")[0]?.trim() ?? "";
    const word = REJECT_WORDS[reason];
    return word ? `Rejected: ${word}` : "Rejected";
  }
  return undefined;
};

/** Basis points with a sign, one decimal: +1.9, −3.7, 0.0. */
export const formatBps = (bps: number) =>
  `${bps > 0 ? "+" : bps < 0 ? "−" : ""}${Math.abs(bps).toFixed(1)}`;

/**
 * What slippage cost so far, USD: the filled value times the basket's
 * value-weighted slippage. Positive is a cost.
 */
export const slippageCostUsd = (
  basket: Pick<Basket, "filledValueUsd" | "slippageBps">,
) => (basket.filledValueUsd * basket.slippageBps) / 10_000;

/** "ACC-EU-01 · VWAP until 16:30 · sent 11:02 by carol". */
export const sentSummary = (
  basket: Pick<
    Basket,
    "account" | "strategy" | "endTime" | "sentAt" | "sentBy"
  >,
) =>
  [
    basket.account,
    `${basket.strategy} ${basket.endTime ? `until ${basket.endTime}` : "to the close"}`,
    basket.sentAt > 0
      ? `sent ${new Date(basket.sentAt).toLocaleTimeString("en-GB", {
          hour: "2-digit",
          minute: "2-digit",
        })}${basket.sentBy ? ` by ${basket.sentBy}` : ""}`
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
