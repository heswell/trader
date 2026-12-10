// The ladder follows the APG data grid pattern: <table role="grid"> with
// aria-activedescendant, which these two rules flag as contradictory.
// biome-ignore-all lint/a11y/useSemanticElements: table role=grid is the APG data grid pattern
// biome-ignore-all lint/a11y/noNoninteractiveElementToInteractiveRole: table role=grid is the APG data grid pattern
import {
  roundToLot,
  Side,
  stepTicks,
  type TickSchedule,
} from "@heswell/trading-schemas";
import {
  Button,
  Input,
  Menu,
  MenuItem,
  MenuPanel,
  MenuTrigger,
  Switch,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
} from "@salt-ds/core";
import { useComponentCssInjection } from "@salt-ds/styles";
import { useWindow } from "@salt-ds/window";
import cx from "clsx";
import {
  type ChangeEvent,
  type CSSProperties,
  type FocusEvent,
  forwardRef,
  type HTMLAttributes,
  type KeyboardEvent,
  memo,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type SyntheticEvent,
  type WheelEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { LadderQueue, LadderQueues } from "../../hooks/useBookQueue";
import { priceKey } from "../../hooks/useMarketData";
import {
  actionableOrders,
  type OwnOrder,
  type OwnOrdersAtPrice,
  ownOrdersKey,
} from "../../hooks/useOwnWorkingOrders";
import {
  formatPrice,
  formatQuantity,
  type PriceFormat,
} from "../../utils/formatting";
import {
  centreIndex,
  insideMarketOffScreen,
  ladderPrices,
  ladderReferencePrice,
  needsRecentre,
  priceLandmark,
  RECENTRE_DWELL_MS,
} from "./ladderPrices";
import priceLadderCss from "./PriceLadder.css";

const classBase = "tradingPriceLadder";

export type PriceLadderTradeMode = "confirm" | "one-click";

/** A price level of one side of the book. */
export interface LadderLevel {
  price: number;
  size: number;
}

export interface LadderTradeIntent {
  side: Side;
  price: number;
  quantity: number;
}

export type PriceLadderColumn =
  | "ownBuy"
  | "bid"
  | "price"
  | "ask"
  | "ownSell"
  | "volume";

export interface PriceLadderViewProps
  extends Omit<HTMLAttributes<HTMLDivElement>, "children" | "onError"> {
  /** Shown in the toolbar and accessible labels. */
  ric?: string;
  /** Content at the start of the toolbar (e.g. a LinkGroupSelector). */
  toolbarStart?: ReactNode;
  /** Price formatting (priceDecimals / tickSize / tickBands). */
  priceFormat?: PriceFormat;
  /** Tick schedule: the ladder has one row per tick. Required to render rows. */
  tickSchedule?: TickSchedule;
  lotSize?: number;
  bids?: readonly LadderLevel[];
  asks?: readonly LadderLevel[];
  last?: number;
  /** Centre price when there is no bid / ask / last (e.g. close). */
  referencePrice?: number;
  /** Own working orders, keyed by `ownOrdersKey(side, price)`. */
  ownOrders?: ReadonlyMap<string, OwnOrdersAtPrice>;
  /** Traded volume keyed by `priceKey(price)`. */
  tradedVolume?: ReadonlyMap<number, number>;
  /** Show the traded-volume column. Default false. */
  showVolume?: boolean;
  /** Visible rows. Default: as many as fit the height (min 5). */
  rowCount?: number;
  /** Auto-centre on mid / last. Controlled, with `onAutoCentreChange`. */
  autoCentre?: boolean;
  defaultAutoCentre?: boolean;
  onAutoCentreChange?: (autoCentre: boolean) => void;
  /** Order quantity. Controlled, with `onQuantityChange`. */
  quantity?: number;
  /** Initial quantity. Default: 100 rounded up to the lot size. */
  defaultQuantity?: number;
  onQuantityChange?: (quantity: number) => void;
  /** Click-to-trade mode. Controlled, with `onTradeModeChange`. */
  tradeMode?: PriceLadderTradeMode;
  defaultTradeMode?: PriceLadderTradeMode;
  onTradeModeChange?: (mode: PriceLadderTradeMode) => void;
  /** False disables new orders (amend / cancel stay available). */
  tradingEnabled?: boolean;
  /** Why trading is disabled, e.g. "Trading halted". */
  disabledReason?: string;
  /** Status / error line (rendered in a live region). */
  status?: ReactNode;
  statusKind?: "info" | "error";
  /** New order at a price (after confirmation in confirm mode). */
  onTrade?: (intent: LadderTradeIntent) => void;
  /** Cancel own orders at a price level. */
  onCancelOrders?: (orders: OwnOrder[], price: number) => void;
  /** Move (amend) own orders to `price`. */
  onAmendOrders?: (orders: OwnOrder[], price: number) => void;
  /** Cancel every own order for the instrument. Hidden when omitted. */
  onCancelAll?: () => void;
  /**
   * Order-by-order queues, keyed by `ownOrdersKey(side, price)`. Without
   * it the Queue toggle and the Q panel are hidden.
   */
  queues?: LadderQueues;
  /** Why there are no queues (e.g. L3 off on the server), shown when Queue is on. */
  queueUnavailableReason?: string;
  /** Show queue bars and own queue position. Controlled, with `onShowQueueChange`. */
  showQueue?: boolean;
  defaultShowQueue?: boolean;
  onShowQueueChange?: (showQueue: boolean) => void;
  /** The Q panel opened or closed. */
  onQueuePanelChange?: (open: boolean) => void;
}

const COLUMNS: PriceLadderColumn[] = [
  "ownBuy",
  "bid",
  "price",
  "ask",
  "ownSell",
  "volume",
];
const COLUMN_LABELS: Record<PriceLadderColumn, string> = {
  ownBuy: "My bids",
  bid: "Bid qty",
  price: "Price",
  ask: "Ask qty",
  ownSell: "My offers",
  volume: "Volume",
};

const DEFAULT_ROWS = 25;
const FALLBACK_ROW_HEIGHT = 20;
/**
 * Rows rendered (hidden) above and below the view, so a re-centre can slide
 * the ladder by up to this many rows without a gap at the edge.
 */
const SCROLL_BUFFER_ROWS = 8;
/** Duration of the slide when the ladder re-centres. */
const SCROLL_MS = 180;
const WHEEL_TICKS = 2;

interface LadderRowProps {
  gridId: string;
  slot: number;
  price: number;
  priceText: string;
  bidQty: number;
  askQty: number;
  ownBuyQty: number;
  ownBuyCount: number;
  ownSellQty: number;
  ownSellCount: number;
  volume: number;
  maxQty: number;
  showVolume: boolean;
  bestBid: boolean;
  bestAsk: boolean;
  ltp: boolean;
  inSpread: boolean;
  /** Round-number row: major every 10 ticks, minor every 5. */
  landmark?: "major" | "minor";
  /** Index into COLUMNS of the cursor cell in this row, or -1. */
  cursorCol: number;
  dropTarget: boolean;
  moving: boolean;
  /** Queues at this price, when the queue view is on. */
  bidQueue?: LadderQueue;
  askQueue?: LadderQueue;
  /** Off-screen row, shown only while the ladder slides. */
  buffer?: boolean;
}

const cellId = (gridId: string, slot: number, col: PriceLadderColumn) =>
  `${gridId}-${slot}-${col}`;

const qtyText = (qty: number) => (qty > 0 ? formatQuantity(qty) : "");

/** 950, 1.2k, 12k, 1.5M: fits the narrow own-order cells. */
export const compactQuantity = (qty: number) => {
  if (qty < 1_000) return String(qty);
  if (qty < 1_000_000) {
    const k = qty / 1_000;
    return `${k < 10 ? Number(k.toFixed(1)) : Math.round(k)}k`;
  }
  const m = qty / 1_000_000;
  return `${m < 10 ? Number(m.toFixed(1)) : Math.round(m)}M`;
};

const orderCount = (n: number) => `${n} order${n === 1 ? "" : "s"}`;

const ordinal = (n: number) => {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
};

/** "3rd in queue, 900 ahead" (accessible / tooltip text). */
export const queuePositionText = (queue: LadderQueue | undefined) =>
  queue?.ownRank !== undefined
    ? `${ordinal(queue.ownRank)} in queue, ${formatQuantity(queue.ownAhead ?? 0)} ahead`
    : undefined;

/** A queue bar segment: one order, or several small ones merged. */
export interface QueueSegment {
  size: number;
  own: boolean;
  /** Orders in the segment (> 1 when merged). */
  count: number;
}

const MAX_SEGMENTS = 12;
/** Orders narrower than this share of the largest level are merged. */
const MIN_SEGMENT_SHARE = 0.02;

/**
 * Queue bar segments, front first. The user's orders always get their own
 * segment; neighbouring small orders, and everything after MAX_SEGMENTS,
 * merge so a busy level stays readable.
 */
export const queueSegments = (
  queue: LadderQueue,
  maxQty: number,
): QueueSegment[] => {
  const segments: QueueSegment[] = [];
  let merging: QueueSegment | undefined;
  for (const order of queue.orders) {
    const small = order.size / maxQty < MIN_SEGMENT_SHARE;
    const overflow = segments.length >= MAX_SEGMENTS - 1;
    if (!order.own && (small || overflow)) {
      if (merging) {
        merging.size += order.size;
        merging.count++;
      } else {
        merging = { size: order.size, own: false, count: 1 };
        segments.push(merging);
      }
      continue;
    }
    merging = undefined;
    segments.push({ size: order.size, own: order.own, count: 1 });
  }
  return segments;
};
const ownText = (qty: number, count: number) =>
  qty > 0 ? `${formatQuantity(qty)}${count > 1 ? ` (${count})` : ""}` : "";

const LadderRow = memo(function LadderRow({
  gridId,
  slot,
  price,
  priceText,
  bidQty,
  askQty,
  ownBuyQty,
  ownBuyCount,
  ownSellQty,
  ownSellCount,
  volume,
  maxQty,
  showVolume,
  bestBid,
  bestAsk,
  ltp,
  inSpread,
  landmark,
  cursorCol,
  dropTarget,
  moving,
  bidQueue,
  askQueue,
  buffer,
}: LadderRowProps) {
  const cell = (
    col: PriceLadderColumn,
    content: ReactNode,
    extra?: HTMLAttributes<HTMLTableCellElement> &
      Record<`data-${string}`, unknown>,
  ) => (
    <td
      {...extra}
      id={cellId(gridId, slot, col)}
      className={cx(`${classBase}-cell`, `${classBase}-${col}`)}
      data-col={col}
      data-cursor={COLUMNS[cursorCol] === col || undefined}
    >
      {content}
    </td>
  );
  const bar = (qty: number, queue: LadderQueue | undefined) => {
    if (queue && queue.orders.length > 0) {
      return (
        <span
          aria-hidden
          className={`${classBase}-queue`}
          style={{
            width: `${Math.min(100, (queue.total / maxQty) * 100)}%`,
          }}
        >
          {queueSegments(queue, maxQty).map((segment, i) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional
              key={i}
              className={`${classBase}-segment`}
              data-own={segment.own || undefined}
              data-merged={segment.count > 1 || undefined}
              style={{ flexGrow: segment.size }}
            />
          ))}
        </span>
      );
    }
    return qty > 0 ? (
      <span
        aria-hidden
        className={`${classBase}-bar`}
        style={{ width: `${Math.min(100, (qty / maxQty) * 100)}%` }}
      />
    ) : null;
  };
  const position = (queue: LadderQueue | undefined) =>
    queue?.ownRank !== undefined ? (
      <span
        className={`${classBase}-queuePos`}
        title={queuePositionText(queue)}
      >
        #{queue.ownRank}·{compactQuantity(queue.ownAhead ?? 0)}
      </span>
    ) : null;
  const queueLabel = (queue: LadderQueue | undefined) =>
    queue && queue.orders.length > 0
      ? `, ${orderCount(queue.orders.length)}${queue.ownRank !== undefined ? `, mine ${queuePositionText(queue)}` : ""}`
      : "";
  return (
    <tr
      aria-rowindex={buffer ? undefined : slot + 2}
      aria-hidden={buffer || undefined}
      className={`${classBase}-row`}
      data-price={price}
      data-best-bid={bestBid || undefined}
      data-best-ask={bestAsk || undefined}
      data-ltp={ltp || undefined}
      data-spread={inSpread || undefined}
      data-landmark={landmark}
      data-drop-target={dropTarget || undefined}
      data-moving={moving || undefined}
      data-cursor-row={cursorCol >= 0 || undefined}
    >
      {cell(
        "ownBuy",
        <>
          {position(bidQueue)}
          {ownText(ownBuyQty, ownBuyCount)}
        </>,
        {
          "data-own": ownBuyQty > 0 || undefined,
          "aria-label": ownBuyQty
            ? `my bids ${formatQuantity(ownBuyQty)} in ${orderCount(ownBuyCount)}${bidQueue?.ownRank !== undefined ? `, ${queuePositionText(bidQueue)}` : ""}`
            : undefined,
        },
      )}
      {cell(
        "bid",
        <>
          {bar(bidQty, bidQueue)}
          <span className={`${classBase}-qty`}>{qtyText(bidQty)}</span>
        </>,
        {
          "data-side": Side.Buy,
          "aria-label": bidQueue
            ? `bid ${qtyText(bidQty)}${queueLabel(bidQueue)}`
            : undefined,
        },
      )}
      {cell("price", priceText, {
        "aria-label": `${priceText}${ltp ? ", last traded" : ""}${bestBid ? ", best bid" : ""}${bestAsk ? ", best ask" : ""}`,
      })}
      {cell(
        "ask",
        <>
          {bar(askQty, askQueue)}
          <span className={`${classBase}-qty`}>{qtyText(askQty)}</span>
        </>,
        {
          "data-side": Side.Sell,
          "aria-label": askQueue
            ? `ask ${qtyText(askQty)}${queueLabel(askQueue)}`
            : undefined,
        },
      )}
      {cell(
        "ownSell",
        <>
          {ownText(ownSellQty, ownSellCount)}
          {position(askQueue)}
        </>,
        {
          "data-own": ownSellQty > 0 || undefined,
          "aria-label": ownSellQty
            ? `my offers ${formatQuantity(ownSellQty)} in ${orderCount(ownSellCount)}${askQueue?.ownRank !== undefined ? `, ${queuePositionText(askQueue)}` : ""}`
            : undefined,
        },
      )}
      {showVolume ? cell("volume", qtyText(volume)) : null}
    </tr>
  );
});

const toMap = (levels: readonly LadderLevel[] | undefined) => {
  const map = new Map<number, number>();
  if (levels) for (const l of levels) map.set(priceKey(l.price), l.size);
  return map;
};

interface LadderHeaderProps {
  start: ReactNode;
  ric: string | undefined;
  /** Best ask − best bid, formatted; omitted without both sides. */
  spreadText: string | undefined;
  /** Following the market (auto-centre). */
  autoCentre: boolean;
  setAutoCentre: (autoCentre: boolean) => void;
  /** Jump to mid and follow the market again. */
  recentre: () => void;
  /** Offer the Queue view in the view menu. */
  queueAvailable: boolean;
  showQueue: boolean;
  setShowQueue: (showQueue: boolean) => void;
  showHelp: boolean;
  setShowHelp: (showHelp: boolean) => void;
}

interface LadderFooterProps {
  tradeMode: PriceLadderTradeMode;
  setTradeMode: (mode: PriceLadderTradeMode) => void;
  quantityText: string;
  invalidQuantity: boolean;
  onQuantityText: (e: ChangeEvent<HTMLInputElement>) => void;
  onCancelAll?: () => void;
  /** My working orders on this instrument. */
  workingOrderCount: number;
}

const MoreIcon = () => (
  <svg aria-hidden="true" viewBox="0 0 12 12" width="12" height="12">
    <circle cx="2" cy="6" r="1.2" fill="currentColor" />
    <circle cx="6" cy="6" r="1.2" fill="currentColor" />
    <circle cx="10" cy="6" r="1.2" fill="currentColor" />
  </svg>
);

const CentreIcon = () => (
  <svg aria-hidden="true" viewBox="0 0 12 12" width="12" height="12">
    <circle
      cx="6"
      cy="6"
      r="3.5"
      stroke="currentColor"
      strokeWidth="1.3"
      fill="none"
    />
    <circle cx="6" cy="6" r="1.2" fill="currentColor" />
    <path
      d="M6 0v2M6 10v2M0 6h2M10 6h2"
      stroke="currentColor"
      strokeWidth="1.3"
    />
  </svg>
);

/**
 * Memoized: the ladder re-renders on every depth / price tick, the header's
 * Salt components only when its own props change. Where you are in the book:
 * instrument and spread, Follow and Centre, and the view menu (Queue,
 * keyboard help).
 */
const LadderHeader = memo(function LadderHeader({
  autoCentre,
  queueAvailable,
  recentre,
  ric,
  setAutoCentre,
  setShowHelp,
  setShowQueue,
  showHelp,
  showQueue,
  spreadText,
  start,
}: LadderHeaderProps) {
  return (
    <div className={`${classBase}-toolbar`}>
      {start}
      <span className={`${classBase}-ric`}>{ric ?? ""}</span>
      {spreadText !== undefined ? (
        <span className={`${classBase}-spread`}>spread {spreadText}</span>
      ) : null}
      <span className={`${classBase}-toolbarEnd`}>
        <Tooltip
          content={
            autoCentre
              ? "Following the market. Scrolling, or L, turns it off"
              : "Not following. Turn on (L) to follow the market"
          }
        >
          <Switch
            className={`${classBase}-follow`}
            checked={autoCentre}
            label="Follow"
            onChange={(e) => setAutoCentre(e.target.checked)}
          />
        </Tooltip>
        <Button
          appearance="bordered"
          className={`${classBase}-centre`}
          sentiment="accented"
          onClick={recentre}
          aria-label="Centre (C)"
        >
          <CentreIcon />
          Centre
        </Button>
        <Menu>
          <MenuTrigger>
            <Button
              appearance="transparent"
              aria-label="View options"
              className={`${classBase}-more`}
            >
              <MoreIcon />
            </Button>
          </MenuTrigger>
          <MenuPanel>
            {queueAvailable ? (
              <MenuItem
                role="menuitemcheckbox"
                aria-checked={showQueue}
                className={`${classBase}-menuCheck`}
                onClick={() => setShowQueue(!showQueue)}
              >
                <span className={`${classBase}-check`} aria-hidden>
                  {showQueue ? "✓" : ""}
                </span>
                Queue
              </MenuItem>
            ) : null}
            <MenuItem
              role="menuitemcheckbox"
              aria-checked={showHelp}
              className={`${classBase}-menuCheck`}
              onClick={() => setShowHelp(!showHelp)}
            >
              <span className={`${classBase}-check`} aria-hidden>
                {showHelp ? "✓" : ""}
              </span>
              Keyboard help
              <kbd className={`${classBase}-menuKey`}>?</kbd>
            </MenuItem>
          </MenuPanel>
        </Menu>
      </span>
    </div>
  );
});

/**
 * How you trade: trade mode, quantity, and Cancel all with the number of my
 * working orders. Memoized like the header.
 */
const LadderFooter = memo(function LadderFooter({
  invalidQuantity,
  onCancelAll,
  onQuantityText,
  quantityText,
  setTradeMode,
  tradeMode,
  workingOrderCount,
}: LadderFooterProps) {
  return (
    <div className={`${classBase}-footer`}>
      <ToggleButtonGroup
        aria-label="Trade mode"
        value={tradeMode}
        onChange={(e: SyntheticEvent<HTMLButtonElement>) =>
          setTradeMode(e.currentTarget.value as PriceLadderTradeMode)
        }
      >
        <ToggleButton value="confirm">Confirm</ToggleButton>
        <ToggleButton value="one-click">1-click</ToggleButton>
      </ToggleButtonGroup>
      <Input
        bordered
        className={`${classBase}-qtyInput`}
        startAdornment={<span aria-hidden>Qty</span>}
        inputProps={{
          "aria-label": "Order quantity",
          inputMode: "numeric",
          "aria-invalid": invalidQuantity || undefined,
        }}
        value={quantityText}
        onChange={onQuantityText}
        validationStatus={invalidQuantity ? "error" : undefined}
      />
      {onCancelAll ? (
        <Button
          appearance="bordered"
          className={`${classBase}-cancelAll`}
          sentiment="negative"
          onClick={onCancelAll}
          disabled={workingOrderCount === 0}
        >
          {workingOrderCount > 0
            ? `Cancel all (${workingOrderCount})`
            : "Cancel all"}
        </Button>
      ) : null}
    </div>
  );
});

/** 42s, 3m, 1h. */
const ageText = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1_000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3_600) return `${Math.floor(seconds / 60)}m`;
  return `${Math.floor(seconds / 3_600)}h`;
};

const MAX_PANEL_ORDERS = 100;

interface QueuePanelProps {
  side: Side;
  priceText: string;
  queue: LadderQueue | undefined;
  now: number;
}

/** The orders at the cursor price, front of the queue first (Q). */
const QueuePanel = ({ side, priceText, queue, now }: QueuePanelProps) => {
  const sideText = side === Side.Buy ? "Bid" : "Ask";
  const orders = queue?.orders ?? [];
  const summary =
    orders.length === 0
      ? "No resting orders"
      : `${orders.length} order${orders.length > 1 ? "s" : ""} · ${formatQuantity(queue?.total ?? 0)}${queue?.ownRank !== undefined ? ` · yours ${queuePositionText(queue)}` : ""}`;
  let ahead = 0;
  return (
    <section
      className={`${classBase}-queuePanel`}
      aria-label={`${sideText} queue at ${priceText}`}
      data-side={side}
    >
      <div className={`${classBase}-queueTitle`}>
        <span>
          {sideText} queue at {priceText}
        </span>
        <span className={`${classBase}-queueSummary`}>{summary}</span>
      </div>
      {orders.length > 0 ? (
        <table className={`${classBase}-queueTable`}>
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Size</th>
              <th scope="col">Ahead</th>
              <th scope="col">Age</th>
            </tr>
          </thead>
          <tbody>
            {orders.slice(0, MAX_PANEL_ORDERS).map((order, i) => {
              const row = (
                <tr key={order.orderId} data-own={order.own || undefined}>
                  <td>
                    {i + 1}
                    {order.own ? " · yours" : ""}
                  </td>
                  <td>{formatQuantity(order.size)}</td>
                  <td>{formatQuantity(ahead)}</td>
                  <td>{ageText(now - order.entryTime)}</td>
                </tr>
              );
              ahead += order.size;
              return row;
            })}
          </tbody>
        </table>
      ) : null}
      {orders.length > MAX_PANEL_ORDERS ? (
        <div className={`${classBase}-queueSummary`}>
          {orders.length - MAX_PANEL_ORDERS} more
        </div>
      ) : null}
    </section>
  );
};

const ladderMessage = (
  tickSchedule: TickSchedule | undefined,
  centre: number | undefined,
  ric?: string,
): string | null =>
  !tickSchedule
    ? ric
      ? "Waiting for prices…"
      : "Select an instrument"
    : centre === undefined
      ? "Waiting for prices…"
      : null;

const useControlled = <T,>(
  value: T | undefined,
  defaultValue: T,
  onChange?: (value: T) => void,
): [T, (value: T) => void] => {
  const [state, setState] = useState(defaultValue);
  const current = value === undefined ? state : value;
  const set = useCallback(
    (next: T) => {
      if (value === undefined) setState(next);
      onChange?.(next);
    },
    [value, onChange],
  );
  return [current, set];
};

interface DragState {
  side: Side;
  fromPrice: number;
  orders: OwnOrder[];
  /** pointer = mouse drag, keyboard = M to pick up, arrows, Enter to drop. */
  via: "pointer" | "keyboard";
}

/**
 * Presentational price ladder (DOM): one row per tick around a centre price;
 * columns own bids | bid qty | price | ask qty | own offers (| volume).
 * Holds the UI state (centre, cursor, auto-centre, confirm, drag) and emits
 * intents (`onTrade`, `onAmendOrders`, `onCancelOrders`, `onCancelAll`).
 * Rows are recycled by slot and memoised, so an update re-renders only rows
 * whose values changed. `PriceLadder` binds it to live data and RPCs.
 */
export const PriceLadderView = forwardRef<HTMLDivElement, PriceLadderViewProps>(
  function PriceLadderView(
    {
      asks,
      autoCentre: autoCentreProp,
      bids,
      className,
      defaultAutoCentre = true,
      defaultQuantity,
      defaultTradeMode = "confirm",
      disabledReason,
      last,
      lotSize = 1,
      onAmendOrders,
      onAutoCentreChange,
      onCancelAll,
      onCancelOrders,
      onQuantityChange,
      onTrade,
      onTradeModeChange,
      ownOrders,
      priceFormat,
      quantity: quantityProp,
      queues,
      queueUnavailableReason,
      defaultShowQueue = false,
      onShowQueueChange,
      onQueuePanelChange,
      showQueue: showQueueProp,
      referencePrice,
      ric,
      rowCount: rowCountProp,
      showVolume = false,
      status,
      toolbarStart,
      statusKind = "info",
      tickSchedule,
      tradeMode: tradeModeProp,
      tradedVolume,
      tradingEnabled = true,
      ...htmlAttributes
    },
    ref,
  ) {
    const targetWindow = useWindow();
    useComponentCssInjection({
      testId: "trading-price-ladder",
      css: priceLadderCss,
      window: targetWindow,
    });
    const gridId = useId().replace(/:/g, "");
    const helpId = `${gridId}-help`;

    const initialQuantity =
      defaultQuantity ?? roundToLot(Math.max(100, lotSize), lotSize, "up");
    const [quantity, setQuantity] = useControlled(
      quantityProp,
      initialQuantity,
      onQuantityChange,
    );
    const [quantityText, setQuantityText] = useState(String(quantity));
    useEffect(() => setQuantityText(String(quantity)), [quantity]);
    const [tradeMode, setTradeMode] = useControlled(
      tradeModeProp,
      defaultTradeMode,
      onTradeModeChange,
    );
    const [autoCentre, setAutoCentre] = useControlled(
      autoCentreProp,
      defaultAutoCentre,
      onAutoCentreChange,
    );
    const [showQueue, setShowQueue] = useControlled(
      showQueueProp,
      defaultShowQueue,
      onShowQueueChange,
    );
    const [queuePanel, setQueuePanelState] = useState(false);
    const [showHelp, setShowHelp] = useState(false);
    const setQueuePanel = useCallback(
      (open: boolean) => {
        setQueuePanelState(open);
        onQueuePanelChange?.(open);
      },
      [onQueuePanelChange],
    );
    const queueAvailable = queues !== undefined;

    // measure how many rows fit
    const bodyRef = useRef<HTMLTableSectionElement>(null);
    const [measuredRows, setMeasuredRows] = useState<number>();
    const [rowHeight, setRowHeight] = useState(FALLBACK_ROW_HEIGHT);
    useLayoutEffect(() => {
      const body = bodyRef.current;
      if (!body) return;
      const measure = () => {
        const height = body.clientHeight;
        const row = body.querySelector<HTMLElement>(`.${classBase}-row`);
        const measuredRow = row?.offsetHeight || FALLBACK_ROW_HEIGHT;
        setRowHeight(measuredRow);
        if (rowCountProp === undefined && height > 0) {
          setMeasuredRows(Math.max(5, Math.floor(height / measuredRow)));
        }
      };
      measure();
      if (typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver(measure);
      observer.observe(body);
      return () => observer.disconnect();
    }, [rowCountProp]);
    const rowCount = rowCountProp ?? measuredRows ?? DEFAULT_ROWS;

    const bidMap = useMemo(() => toMap(bids), [bids]);
    const askMap = useMemo(() => toMap(asks), [asks]);
    const bestBid = bids?.[0]?.price;
    const bestAsk = asks?.[0]?.price;

    const reference = tickSchedule
      ? ladderReferencePrice(tickSchedule, {
          bestBid,
          bestAsk,
          last,
          fallback: referencePrice,
        })
      : undefined;

    // centre price: follows the reference while auto-centring
    const [centre, setCentre] = useState<number>();
    const [cursor, setCursor] = useState<{ price: number; col: number }>();
    const [drag, setDrag] = useState<DragState>();
    const [dropPrice, setDropPrice] = useState<number>();
    const [pending, setPending] = useState<LadderTradeIntent>();
    const effectiveCentre = centre ?? reference;
    // the visible rows, plus hidden buffer rows above and below to slide in
    const allPrices = useMemo(
      () =>
        tickSchedule && effectiveCentre !== undefined
          ? ladderPrices(
              effectiveCentre,
              tickSchedule,
              rowCount + 2 * SCROLL_BUFFER_ROWS,
            )
          : [],
      [effectiveCentre, tickSchedule, rowCount],
    );
    const prices = useMemo(
      () => allPrices.slice(SCROLL_BUFFER_ROWS, SCROLL_BUFFER_ROWS + rowCount),
      [allPrices, rowCount],
    );
    // Following: re-centre when mid is more than RECENTRE_BAND_TICKS rows
    // from the centre row. Held while the pointer is over the prices or a
    // confirm is open, so a price never moves under a click; it catches up
    // when the hold ends. Follow off keeps the centre until scrolled / re-centred.
    const [pointerOnPrices, setPointerOnPrices] = useState(false);
    const holdCentre = pointerOnPrices || pending !== undefined;
    const following = autoCentre && !holdCentre && !drag;
    // outside the band: follow after RECENTRE_DWELL_MS (see the effect below);
    // about to lose the inside market: follow now
    const outsideBand =
      following && reference !== undefined && needsRecentre(prices, reference);
    if (
      reference !== undefined &&
      !drag &&
      (centre === undefined ||
        (outsideBand &&
          insideMarketOffScreen(prices, reference, bestBid, bestAsk)))
    ) {
      setCentre(reference);
    }

    // reset when the instrument changes
    const lastRic = useRef(ric);
    if (lastRic.current !== ric) {
      lastRic.current = ric;
      setCentre(undefined);
      setCursor(undefined);
      setDrag(undefined);
      setDropPrice(undefined);
      setPending(undefined);
    }
    // a new instrument follows the market again
    const followRic = useRef(ric);
    useEffect(() => {
      if (followRic.current === ric) return;
      followRic.current = ric;
      setAutoCentre(true);
    }, [ric, setAutoCentre]);

    const visibleColumns = showVolume ? COLUMNS : COLUMNS.slice(0, 5);
    const priceCol = COLUMNS.indexOf("price");
    const fmt = useCallback(
      (p: number) => formatPrice(p, priceFormat ?? {}),
      [priceFormat],
    );
    const spreadText =
      bestBid !== undefined && bestAsk !== undefined && bestAsk > bestBid
        ? fmt(bestAsk - bestBid)
        : undefined;
    const workingOrderCount = useMemo(() => {
      let n = 0;
      if (ownOrders)
        for (const level of ownOrders.values()) n += level.orders.length;
      return n;
    }, [ownOrders]);

    // the reference moves with every tick: read it at call time so recentre
    // (a toolbar prop) stays stable
    const referenceRef = useRef(reference);
    referenceRef.current = reference;
    // Re-centring slides the rows by the ticks moved, so the market is seen
    // to move rather than the numbers changing in place (FLIP: rows render at
    // their new prices, start where they were, and animate to rest).
    const slideFrom = useRef(effectiveCentre);
    useLayoutEffect(() => {
      const from = slideFrom.current;
      slideFrom.current = effectiveCentre;
      const body = bodyRef.current;
      if (!body || from === undefined || from === effectiveCentre) return;
      if (
        targetWindow?.matchMedia?.("(prefers-reduced-motion: reduce)").matches
      ) {
        return;
      }
      const index = allPrices.findIndex((p) => priceKey(p) === priceKey(from));
      if (index < 0) return;
      const shift = index - (SCROLL_BUFFER_ROWS + centreIndex(rowCount));
      if (shift === 0 || Math.abs(shift) > SCROLL_BUFFER_ROWS) return;
      const keyframes = [
        { transform: `translateY(${-shift * rowHeight}px)` },
        { transform: "translateY(0)" },
      ];
      for (const row of body.children) {
        if (typeof row.animate !== "function") return;
        for (const running of row.getAnimations()) running.finish();
        row.animate(keyframes, { duration: SCROLL_MS, easing: "ease-out" });
      }
    }, [effectiveCentre, allPrices, rowCount, rowHeight, targetWindow]);

    useEffect(() => {
      if (!outsideBand) return;
      const timer = setTimeout(() => {
        const target = referenceRef.current;
        if (target !== undefined) setCentre(target);
      }, RECENTRE_DWELL_MS);
      return () => clearTimeout(timer);
    }, [outsideBand]);

    const recentre = useCallback(() => {
      const target = referenceRef.current;
      if (target !== undefined) {
        setCentre(target);
        setCursor((c) => ({ price: target, col: c?.col ?? priceCol }));
      }
      setAutoCentre(true);
    }, [priceCol, setAutoCentre]);

    const scrollBy = useCallback(
      (ticks: number) => {
        if (!tickSchedule || effectiveCentre === undefined) return;
        setAutoCentre(false);
        setCentre(stepTicks(effectiveCentre, tickSchedule, ticks));
      },
      [tickSchedule, effectiveCentre, setAutoCentre],
    );

    const requestTrade = useCallback(
      (side: Side, price: number) => {
        if (!tradingEnabled || !(quantity > 0)) return;
        const intent = { side, price, quantity };
        if (tradeMode === "one-click") onTrade?.(intent);
        else setPending(intent);
      },
      [tradingEnabled, quantity, tradeMode, onTrade],
    );
    const confirmPending = useCallback(() => {
      if (pending) onTrade?.(pending);
      setPending(undefined);
    }, [pending, onTrade]);

    const ownAt = useCallback(
      (side: Side, price: number) =>
        ownOrders?.get(ownOrdersKey(side, price))?.orders,
      [ownOrders],
    );
    const cancelAt = useCallback(
      (price: number, side?: Side) => {
        const orders = [
          ...(side !== Side.Sell
            ? actionableOrders(ownAt(Side.Buy, price))
            : []),
          ...(side !== Side.Buy
            ? actionableOrders(ownAt(Side.Sell, price))
            : []),
        ];
        if (orders.length) onCancelOrders?.(orders, price);
      },
      [ownAt, onCancelOrders],
    );
    const dropOn = useCallback(
      (price: number | undefined) => {
        if (drag && price !== undefined && price !== drag.fromPrice) {
          onAmendOrders?.(drag.orders, price);
        }
        setDrag(undefined);
        setDropPrice(undefined);
      },
      [drag, onAmendOrders],
    );

    // pointer drag: own order cell -> another row
    useEffect(() => {
      if (drag?.via !== "pointer") return;
      const doc = targetWindow?.document ?? document;
      const end = () => {
        setDrag(undefined);
        setDropPrice(undefined);
      };
      doc.addEventListener("pointerup", end);
      return () => doc.removeEventListener("pointerup", end);
    }, [drag, targetWindow]);

    const rowPrice = (target: EventTarget | null) => {
      const row = (target as HTMLElement | null)?.closest?.<HTMLElement>(
        `.${classBase}-row`,
      );
      return row ? Number(row.dataset.price) : undefined;
    };
    const cellCol = (target: EventTarget | null) =>
      (target as HTMLElement | null)?.closest?.<HTMLElement>("[data-col]")
        ?.dataset.col as PriceLadderColumn | undefined;

    const handleClick = (e: MouseEvent) => {
      const price = rowPrice(e.target);
      const col = cellCol(e.target);
      if (price === undefined || !col) return;
      setCursor({ price, col: COLUMNS.indexOf(col) });
      if (col === "bid") requestTrade(Side.Buy, price);
      else if (col === "ask") requestTrade(Side.Sell, price);
    };
    const handleDoubleClick = (e: MouseEvent) => {
      // double click own orders: cancel at level
      const price = rowPrice(e.target);
      const col = cellCol(e.target);
      if (price === undefined) return;
      if (col === "ownBuy") cancelAt(price, Side.Buy);
      else if (col === "ownSell") cancelAt(price, Side.Sell);
    };
    const handlePointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const price = rowPrice(e.target);
      const col = cellCol(e.target);
      if (price === undefined || (col !== "ownBuy" && col !== "ownSell")) {
        return;
      }
      const side = col === "ownBuy" ? Side.Buy : Side.Sell;
      const orders = actionableOrders(ownAt(side, price));
      if (orders.length === 0) return;
      e.preventDefault();
      setDrag({ side, fromPrice: price, orders, via: "pointer" });
      setDropPrice(price);
    };
    const handlePointerOver = (e: PointerEvent) => {
      if (drag?.via !== "pointer") return;
      const price = rowPrice(e.target);
      if (price !== undefined) setDropPrice(price);
    };
    const handlePointerUp = (e: PointerEvent) => {
      if (drag?.via !== "pointer") return;
      dropOn(rowPrice(e.target) ?? dropPrice);
    };
    const handleWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      scrollBy(e.deltaY > 0 ? -WHEEL_TICKS : WHEEL_TICKS);
    };

    const moveCursor = (ticks: number) => {
      if (!tickSchedule) return;
      const from = cursor?.price ?? prices[centreIndex(prices.length)];
      if (from === undefined) return;
      const next = stepTicks(from, tickSchedule, ticks);
      setCursor({ price: next, col: cursor?.col ?? priceCol });
      if (drag?.via === "keyboard") setDropPrice(next);
      const top = prices[0];
      const bottom = prices[prices.length - 1];
      if (next > top || next < bottom) scrollBy(ticks);
    };
    const moveColumn = (delta: number) => {
      const current = cursor?.col ?? priceCol;
      const next = Math.max(
        0,
        Math.min(visibleColumns.length - 1, current + delta),
      );
      const price = cursor?.price ?? prices[centreIndex(prices.length)];
      if (price !== undefined) setCursor({ price, col: next });
    };

    const handleKeyDown = (e: KeyboardEvent<HTMLTableElement>) => {
      if (e.target !== e.currentTarget) return;
      const price = cursor?.price ?? prices[centreIndex(prices.length)];
      const col = COLUMNS[cursor?.col ?? priceCol];
      let handled = true;
      switch (e.key) {
        case "ArrowUp":
          moveCursor(e.shiftKey ? 5 : 1);
          break;
        case "ArrowDown":
          moveCursor(e.shiftKey ? -5 : -1);
          break;
        case "ArrowLeft":
          moveColumn(-1);
          break;
        case "ArrowRight":
          moveColumn(1);
          break;
        case "PageUp":
          moveCursor(Math.max(1, Math.floor(rowCount / 2)));
          break;
        case "PageDown":
          moveCursor(-Math.max(1, Math.floor(rowCount / 2)));
          break;
        case "b":
        case "B":
          if (price !== undefined) requestTrade(Side.Buy, price);
          break;
        case "s":
        case "S":
          if (price !== undefined) requestTrade(Side.Sell, price);
          break;
        case "c":
        case "C":
          recentre();
          break;
        case "l":
        case "L":
          setAutoCentre(!autoCentre);
          break;
        case "?":
          setShowHelp(!showHelp);
          break;
        case "q":
        case "Q":
          if (queueAvailable) setQueuePanel(!queuePanel);
          else handled = false;
          break;
        case "m":
        case "M": {
          if (price === undefined) break;
          const side =
            col === "ownSell" || col === "ask"
              ? Side.Sell
              : col === "ownBuy" || col === "bid"
                ? Side.Buy
                : undefined;
          const candidates = (side ? [side] : [Side.Buy, Side.Sell])
            .map((s) => ({ s, orders: actionableOrders(ownAt(s, price)) }))
            .find(({ orders }) => orders.length > 0);
          if (candidates) {
            setDrag({
              side: candidates.s,
              fromPrice: price,
              orders: candidates.orders,
              via: "keyboard",
            });
            setDropPrice(price);
          }
          break;
        }
        case "Delete":
        case "Backspace":
          if (price !== undefined) {
            cancelAt(
              price,
              col === "ownBuy"
                ? Side.Buy
                : col === "ownSell"
                  ? Side.Sell
                  : undefined,
            );
          }
          break;
        case "Enter":
        case " ":
          if (drag?.via === "keyboard") dropOn(dropPrice);
          else if (pending) confirmPending();
          else if (price !== undefined && col === "bid")
            requestTrade(Side.Buy, price);
          else if (price !== undefined && col === "ask")
            requestTrade(Side.Sell, price);
          break;
        case "Escape":
          if (drag) {
            setDrag(undefined);
            setDropPrice(undefined);
          } else if (pending) setPending(undefined);
          else if (queuePanel) setQueuePanel(false);
          else handled = false;
          break;
        default:
          handled = false;
      }
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const handleFocus = (e: FocusEvent<HTMLTableElement>) => {
      if (e.target === e.currentTarget && !cursor) {
        const price = prices[centreIndex(prices.length)];
        if (price !== undefined) setCursor({ price, col: priceCol });
      }
    };

    // derived per-row props
    const maxQty = useMemo(() => {
      let max = 1;
      for (const v of bidMap.values()) max = Math.max(max, v);
      for (const v of askMap.values()) max = Math.max(max, v);
      return max;
    }, [bidMap, askMap]);
    const lastKey = last !== undefined ? priceKey(last) : undefined;
    const cursorKey = cursor ? priceKey(cursor.price) : undefined;
    const dropKey =
      drag && dropPrice !== undefined ? priceKey(dropPrice) : undefined;
    const movingKey = drag ? priceKey(drag.fromPrice) : undefined;
    let activeDescendant: string | undefined;

    const rows = allPrices.map((price, index) => {
      const slot = index - SCROLL_BUFFER_ROWS;
      const buffer = slot < 0 || slot >= prices.length;
      const key = priceKey(price);
      const ownBuy = ownOrders?.get(ownOrdersKey(Side.Buy, price));
      const ownSell = ownOrders?.get(ownOrdersKey(Side.Sell, price));
      const cursorCol = !buffer && cursorKey === key ? (cursor?.col ?? -1) : -1;
      if (cursorCol >= 0) {
        activeDescendant = cellId(gridId, slot, COLUMNS[cursorCol]);
      }
      return (
        <LadderRow
          // rows are recycled by slot (position), prices scroll through them
          // biome-ignore lint/suspicious/noArrayIndexKey: slot identity is intended
          key={index}
          buffer={buffer}
          gridId={gridId}
          slot={slot}
          price={price}
          priceText={price > 0 ? fmt(price) : ""}
          bidQty={bidMap.get(key) ?? 0}
          askQty={askMap.get(key) ?? 0}
          ownBuyQty={ownBuy?.quantity ?? 0}
          ownBuyCount={ownBuy?.orders.length ?? 0}
          ownSellQty={ownSell?.quantity ?? 0}
          ownSellCount={ownSell?.orders.length ?? 0}
          volume={tradedVolume?.get(key) ?? 0}
          maxQty={maxQty}
          showVolume={showVolume}
          bestBid={bestBid !== undefined && key === priceKey(bestBid)}
          bestAsk={bestAsk !== undefined && key === priceKey(bestAsk)}
          ltp={key === lastKey}
          landmark={
            tickSchedule ? priceLandmark(price, tickSchedule) : undefined
          }
          inSpread={
            bestBid !== undefined &&
            bestAsk !== undefined &&
            price > bestBid &&
            price < bestAsk
          }
          cursorCol={cursorCol}
          dropTarget={key === dropKey && key !== movingKey}
          moving={key === movingKey}
          bidQueue={
            showQueue ? queues?.get(ownOrdersKey(Side.Buy, price)) : undefined
          }
          askQueue={
            showQueue ? queues?.get(ownOrdersKey(Side.Sell, price)) : undefined
          }
        />
      );
    });

    const sideText = (side: Side) => (side === Side.Buy ? "Buy" : "Sell");

    // the queue panel follows the cursor: its column picks the side, the
    // price column picks the side of the book the price is on
    const message = ladderMessage(tickSchedule, effectiveCentre, ric);
    let panel: ReactNode = null;
    if (queuePanel && queueAvailable && !message) {
      const price = cursor?.price ?? prices[centreIndex(prices.length)];
      if (price !== undefined) {
        const col = COLUMNS[cursor?.col ?? priceCol];
        const side =
          col === "bid" || col === "ownBuy"
            ? Side.Buy
            : col === "ask" || col === "ownSell"
              ? Side.Sell
              : bestAsk !== undefined && price >= bestAsk
                ? Side.Sell
                : bestBid !== undefined && price <= bestBid
                  ? Side.Buy
                  : queues?.has(ownOrdersKey(Side.Sell, price))
                    ? Side.Sell
                    : Side.Buy;
        panel = (
          <QueuePanel
            side={side}
            priceText={fmt(price)}
            queue={queues?.get(ownOrdersKey(side, price))}
            now={Date.now()}
          />
        );
      }
    }
    // the inside market is off-screen (paused, or held): say where it is
    let edge: { side: "above" | "below"; text: string } | undefined;
    if (!message && prices.length > 0 && reference !== undefined) {
      const top = prices[0];
      const bottom = prices[prices.length - 1];
      const low = bestBid ?? bestAsk ?? reference;
      const high = bestAsk ?? bestBid ?? reference;
      const side = low > top ? "above" : high < bottom ? "below" : undefined;
      if (side) {
        const parts = [
          bestBid !== undefined ? `bid ${fmt(bestBid)}` : undefined,
          bestAsk !== undefined ? `offer ${fmt(bestAsk)}` : undefined,
        ].filter(Boolean);
        edge = {
          side,
          text: parts.length
            ? `Best ${parts.join(" · ")} ${side}`
            : `Market ${fmt(reference)} ${side}`,
        };
      }
    }

    const handleQuantity = useCallback(
      (e: ChangeEvent<HTMLInputElement>) => {
        const text = e.target.value;
        setQuantityText(text);
        const value = Number(text.replace(/,/g, ""));
        if (Number.isFinite(value) && value > 0) setQuantity(value);
      },
      [setQuantity],
    );
    const invalidQuantity =
      !(quantity > 0) ||
      Math.abs(quantity / lotSize - Math.round(quantity / lotSize)) > 1e-9;

    return (
      <div
        {...htmlAttributes}
        className={cx(classBase, className)}
        data-trade-mode={tradeMode}
        data-auto-centre={autoCentre || undefined}
        data-dragging={drag ? drag.via : undefined}
        data-queue={(queueAvailable && showQueue) || undefined}
        ref={ref}
      >
        <LadderHeader
          autoCentre={autoCentre}
          queueAvailable={queueAvailable}
          recentre={recentre}
          ric={ric}
          setAutoCentre={setAutoCentre}
          setShowHelp={setShowHelp}
          setShowQueue={setShowQueue}
          showHelp={showHelp}
          showQueue={showQueue}
          spreadText={spreadText}
          start={toolbarStart}
        />
        {pending ? (
          <fieldset
            className={`${classBase}-confirm`}
            aria-label="Confirm order"
            data-side={pending.side}
          >
            <span aria-live="assertive">
              {sideText(pending.side)} {formatQuantity(pending.quantity)} {ric}{" "}
              @ {fmt(pending.price)}?
            </span>
            <Button
              appearance="solid"
              sentiment={pending.side === Side.Buy ? "positive" : "negative"}
              onClick={confirmPending}
            >
              {sideText(pending.side)}
            </Button>
            <Button
              appearance="transparent"
              onClick={() => setPending(undefined)}
            >
              Cancel
            </Button>
          </fieldset>
        ) : null}
        <div className={`${classBase}-gridArea`}>
          <table
            className={`${classBase}-grid`}
            role="grid"
            aria-label={`Price ladder ${ric ?? ""}`.trim()}
            aria-describedby={helpId}
            aria-rowcount={prices.length + 1}
            aria-colcount={visibleColumns.length}
            aria-activedescendant={activeDescendant}
            aria-busy={message ? true : undefined}
            tabIndex={0}
            onClick={handleClick}
            onDoubleClick={handleDoubleClick}
            onFocus={handleFocus}
            onKeyDown={handleKeyDown}
            onPointerDown={handlePointerDown}
            onPointerOver={handlePointerOver}
            onPointerUp={handlePointerUp}
            onWheel={handleWheel}
            data-columns={visibleColumns.length}
          >
            <thead>
              <tr className={`${classBase}-header`} aria-rowindex={1}>
                {visibleColumns.map((col) => (
                  <th
                    key={col}
                    scope="col"
                    className={cx(`${classBase}-cell`, `${classBase}-${col}`)}
                  >
                    {COLUMN_LABELS[col]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody
              className={`${classBase}-body`}
              ref={bodyRef}
              style={
                {
                  "--tradingPriceLadder-bufferOffset": `${-SCROLL_BUFFER_ROWS * rowHeight}px`,
                } as CSSProperties
              }
              onPointerEnter={() => setPointerOnPrices(true)}
              onPointerLeave={() => setPointerOnPrices(false)}
            >
              {message ? (
                <tr>
                  <td
                    className={`${classBase}-message`}
                    colSpan={visibleColumns.length}
                  >
                    {message}
                  </td>
                </tr>
              ) : (
                rows
              )}
            </tbody>
          </table>
          {edge ? (
            <button
              type="button"
              className={`${classBase}-edge`}
              data-edge={edge.side}
              onClick={recentre}
              title="Centre on the market and follow it (C)"
            >
              <span aria-hidden>{edge.side === "above" ? "▲" : "▼"}</span>{" "}
              {edge.text}
            </button>
          ) : null}
        </div>
        {panel}
        <output
          className={`${classBase}-status`}
          role={statusKind === "error" ? "alert" : undefined}
          aria-live={statusKind === "error" ? "assertive" : "polite"}
          data-kind={statusKind}
        >
          {drag?.via === "keyboard"
            ? `Moving ${sideText(drag.side).toLowerCase()} orders from ${fmt(drag.fromPrice)}${dropPrice !== undefined ? ` to ${fmt(dropPrice)}` : ""}: Enter to amend, Escape to cancel`
            : pending
              ? "Enter to confirm, Escape to cancel"
              : !tradingEnabled && disabledReason
                ? disabledReason
                : (status ??
                  ((showQueue || queuePanel) && queueAvailable
                    ? queueUnavailableReason
                    : undefined))}
        </output>
        <LadderFooter
          invalidQuantity={invalidQuantity}
          onCancelAll={onCancelAll}
          onQuantityText={handleQuantity}
          quantityText={quantityText}
          setTradeMode={setTradeMode}
          tradeMode={tradeMode}
          workingOrderCount={workingOrderCount}
        />
        <div
          id={helpId}
          className={`${classBase}-help`}
          data-visible={showHelp || undefined}
        >
          Up and down arrows move the price cursor, left and right change
          column. B buys and S sells at the cursor price, Enter on the bid or
          ask column trades. Delete cancels my orders at the cursor price. M
          picks up my orders to move them, then arrows and Enter amend. The
          ladder follows the market; scrolling turns Follow off. C centres and
          follows again, L turns Follow on or off. Q shows the queue of orders
          at the cursor price. ? shows or hides this help.
        </div>
      </div>
    );
  },
);
