import {
  type AmendOrderResponse,
  OrdStatus,
  type CancelAllResponse,
  type CancelOrderResponse,
  type CreateOrderRequest,
  type CreateOrderResponse,
  OrdType,
  type RpcName,
  Side,
  TimeInForce,
} from "@heswell/trading-schemas";
import cx from "clsx";
import {
  forwardRef,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { connectionBlockedReason } from "../OrderTicket/useOrderTicket";
import { useStaleData } from "../StaleIndicator/useStaleData";
import { sendTradingRpc, TradingRpcError } from "../../data/tradingRpc";
import {
  useFollowedInstrument,
  useMarketDepth,
  useTradedVolume,
} from "../../hooks/useMarketData";
import { useBookQueue } from "../../hooks/useBookQueue";
import { useOwnExchangeOrderIds } from "../../hooks/useOwnExchangeOrderIds";
import {
  type OwnOrder,
  useOwnWorkingOrders,
} from "../../hooks/useOwnWorkingOrders";
import { useComponentSetting } from "../../instrument-context/useComponentSetting";
import {
  type LinkGroupProps,
  useComponentLinkGroup,
} from "../../instrument-context/useComponentLinkGroup";
import { useTradingNotifications } from "../../notifications/TradingNotificationsProvider";
import {
  orderEventKindForStatus,
  rpcRejectEvent,
  type TradingOrderEvent,
} from "../../notifications/tradingOrderEvents";
import { formatPrice, formatQuantity } from "../../utils/formatting";
import {
  instrumentTickSchedule,
  isInactivePhase,
  tradingPhaseText,
} from "../../utils/marketData";
import { CancelAllPrompt } from "../OrderBlotter/CancelAllPrompt";
import { useWorkingOrderSummary } from "../OrderBlotter/useWorkingOrderSummary";
import { PanelLinkGroupSelector } from "../LinkGroupSelector";
import {
  type LadderTradeIntent,
  PriceLadderView,
  type PriceLadderViewProps,
} from "./PriceLadderView";

export type PriceLadderOrderEvent =
  | {
      type: "create";
      request: CreateOrderRequest;
      response: CreateOrderResponse;
    }
  | {
      type: "amend";
      order: OwnOrder;
      price: number;
      response: AmendOrderResponse;
    }
  | { type: "cancel"; order: OwnOrder; response: CancelOrderResponse }
  | {
      type: "cancelAll";
      ric: string;
      account?: string;
      response: CancelAllResponse;
    };

export type PriceLadderAction =
  | { type: "create"; request: CreateOrderRequest }
  | { type: "amend"; order: OwnOrder; price: number }
  | { type: "cancel"; order: OwnOrder }
  | { type: "cancelAll"; ric: string; account?: string };

export interface PriceLadderProps
  extends Omit<
      PriceLadderViewProps,
      | "asks"
      | "bids"
      | "cancelAllCount"
      | "last"
      | "lotSize"
      | "onAmendOrders"
      | "onCancelAll"
      | "onCancelOrders"
      | "onTrade"
      | "ownOrders"
      | "queues"
      | "queueUnavailableReason"
      | "priceFormat"
      | "referencePrice"
      | "ric"
      | "status"
      | "statusKind"
      | "tickSchedule"
      | "tradedVolume"
    >,
    LinkGroupProps {
  /** Instrument to show; defaults to the selected instrument. */
  ric?: string;
  /**
   * Grey the ladder out if the book has not updated for this long (ms).
   * Default: only while disconnected / reconnecting.
   */
  staleAfterMs?: number;
  /**
   * Account for new orders; also restricts own orders to it. Without an
   * account the ladder is view-only for new orders.
   */
  account?: string;
  /** Depth levels per side to request (max 10). Default 10. */
  levels?: number;
  timeInForce?: TimeInForce;
  /** Prefix of generated clOrdIds. Default "LDR". */
  clOrdIdPrefix?: string;
  /** Successful order RPCs (create / amend / cancel / cancelAll). */
  onOrderEvent?: (event: PriceLadderOrderEvent) => void;
  /** Rejected order RPCs (also shown in the ladder's status line). */
  onError?: (error: TradingRpcError, action: PriceLadderAction) => void;
  /**
   * Offer the order-by-order queue view (EXCHANGE `bookOrders`): the Queue
   * toggle and the Q panel. Default true. The Queue toggle is saved with the
   * layout when the ladder has an `id`.
   */
  enableQueue?: boolean;
  /**
   * Report new orders and failed requests to the TradingNotificationsProvider
   * (if there is one; deduplicated with the order stream toasts by clOrdId).
   * Default true.
   */
  notify?: boolean;
}

export const PRICE_LADDER_SOURCE = "ladder";

const rpcNames: Record<PriceLadderAction["type"], RpcName> = {
  create: "createOrder",
  amend: "amendOrder",
  cancel: "cancelOrder",
  cancelAll: "cancelAll",
};

let clOrdSeq = 0;
const newClOrdId = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}-${++clOrdSeq}`;

/** The order a ladder action is about, as a notification event. */
const actionEvent = (
  action: PriceLadderAction,
): Omit<TradingOrderEvent, "kind"> => {
  switch (action.type) {
    case "create": {
      const { request } = action;
      return {
        clOrdId: request.clOrdId,
        ric: request.ric,
        side: request.side,
        quantity: request.quantity,
        price: request.price,
        account: request.account,
        status: OrdStatus.Rejected,
      };
    }
    case "amend":
    case "cancel": {
      const { order } = action;
      return {
        orderId: order.orderId,
        ric: order.ric,
        side: order.side,
        quantity: order.quantity,
        price: action.type === "amend" ? action.price : order.price,
      };
    }
    case "cancelAll":
      return { ric: action.ric, account: action.account };
  }
};

const toRpcError = (err: unknown, rpcName: RpcName) =>
  err instanceof TradingRpcError
    ? err
    : new TradingRpcError(rpcName, `INTERNAL_ERROR: ${String(err)}`);

/** How long a confirmation stays in the status line (an error stays). */
export const STATUS_INFO_MS = 6_000;

/** What an order's status means, as a word after what was done. */
const statusWord = (status: OrdStatus) => {
  switch (status) {
    case OrdStatus.PendingNew:
      return "sent";
    case OrdStatus.New:
      return "accepted";
    case OrdStatus.Rejected:
      return "rejected";
    case OrdStatus.PartiallyFilled:
      return "part filled";
    case OrdStatus.Filled:
      return "filled";
    default:
      return String(status).toLowerCase();
  }
};

/**
 * Price ladder (depth of market) bound to live data: EXCHANGE depth,
 * instrumentPrices and (optionally) trades for the selected instrument (or
 * `ric`), plus the user's working orders from the OMS. Click-to-trade sends
 * `createOrder` (LIMIT, own clOrdId); dragging own orders sends
 * `amendOrder`; Delete / double-click sends `cancelOrder`; Cancel all sends
 * `cancelAll` once confirmed. Results are reported through `onOrderEvent` / `onError`.
 */
export const PriceLadder = forwardRef<HTMLDivElement, PriceLadderProps>(
  function PriceLadder(
    {
      account,
      clOrdIdPrefix = "LDR",
      compact: compactProp,
      defaultCompact = false,
      defaultLinkGroup,
      defaultShowQueue = false,
      enableQueue = true,
      onCompactChange,
      onQueuePanelChange,
      onShowQueueChange,
      showQueue: showQueueProp,
      levels = 10,
      linkGroup: linkGroupProp,
      notify: notifyEnabled = true,
      onError,
      onLinkGroupChange,
      onOrderEvent,
      ric: ricProp,
      showLinkGroupSelector = false,
      showVolume = false,
      staleAfterMs,
      timeInForce = TimeInForce.Day,
      tradingEnabled = true,
      ...props
    },
    ref,
  ) {
    const { linkGroup, channel, setLinkGroup } = useComponentLinkGroup({
      defaultLinkGroup,
      linkGroup: linkGroupProp,
      onLinkGroupChange,
      persistKey: props.id ? `PriceLadder:${props.id}` : "PriceLadder",
    });
    const { ric, instrument } = useFollowedInstrument(ricProp, {
      linkGroup: channel,
    });
    const { bids, asks, loaded, version } = useMarketDepth(ric, {
      levels: Math.max(1, Math.min(levels, 10)),
    });
    const own = useOwnWorkingOrders(ric, { account });
    // what cancelAll would cancel: more than the orders resting in the ladder
    const cancellable = useWorkingOrderSummary({
      account,
      enabled: !!ric,
      ric,
    });
    // the instrument and account the open Cancel all prompt is about
    const [confirmingCancelAll, setConfirmingCancelAll] = useState<{
      ric: string;
      account?: string;
    }>();
    const [savedShowQueue, saveShowQueue] = useComponentSetting(
      "ladderQueue",
      defaultShowQueue,
      { persistKey: props.id ? `PriceLadder:${props.id}` : undefined },
    );
    const showQueue = showQueueProp ?? savedShowQueue;
    const handleShowQueueChange = useCallback(
      (next: boolean) => {
        saveShowQueue(next);
        onShowQueueChange?.(next);
      },
      [saveShowQueue, onShowQueueChange],
    );
    const [savedCompact, saveCompact] = useComponentSetting(
      "ladderCompact",
      defaultCompact,
      { persistKey: props.id ? `PriceLadder:${props.id}` : undefined },
    );
    const handleCompactChange = useCallback(
      (next: boolean) => {
        saveCompact(next);
        onCompactChange?.(next);
      },
      [saveCompact, onCompactChange],
    );
    const [queuePanel, setQueuePanel] = useState(false);
    const handleQueuePanelChange = useCallback(
      (open: boolean) => {
        setQueuePanel(open);
        onQueuePanelChange?.(open);
      },
      [onQueuePanelChange],
    );
    // only subscribe to the L3 book while the queue is on screen
    const queueWanted = enableQueue && (showQueue || queuePanel);
    const ownExchangeIds = useOwnExchangeOrderIds(ric, own.orders, {
      enabled: queueWanted,
    });
    const queue = useBookQueue(ric, {
      enabled: queueWanted,
      ownOrderIds: ownExchangeIds,
    });
    // bookOrders is empty while depth is not: the server has L3 off
    const queueUnavailableReason =
      queueWanted &&
      queue.loaded &&
      loaded &&
      queue.orderCount === 0 &&
      bids.length + asks.length > 0
        ? "Order-by-order data isn't enabled on this server"
        : undefined;
    const tradedVolume = useTradedVolume(ric, { enabled: showVolume });
    // instrument is a new object on every price tick: key the schedule and
    // format on its static fields, or every memoized ladder row re-renders
    const tickSize = instrument?.tickSize;
    const tickBands = instrument?.tickBands;
    const priceDecimals = instrument?.priceDecimals;
    const hasInstrument = instrument !== undefined;
    const tickSchedule = useMemo(
      () => instrumentTickSchedule({ tickSize, tickBands }),
      [tickSize, tickBands],
    );
    const priceFormat = useMemo(
      () =>
        hasInstrument ? { priceDecimals, tickSize, tickBands } : undefined,
      [hasInstrument, priceDecimals, tickSize, tickBands],
    );
    const [status, setStatus] = useState<{
      text: string;
      kind: "info" | "error";
    }>();
    // a confirmation fades and goes; an error stays until the next action
    useEffect(() => {
      if (status?.kind !== "info") return;
      const timer = setTimeout(() => setStatus(undefined), STATUS_INFO_MS);
      return () => clearTimeout(timer);
    }, [status]);
    // a new message, even with the same text, starts its fade again
    const statusSeq = useRef({ status, n: 0 });
    if (statusSeq.current.status !== status) {
      statusSeq.current = { status, n: statusSeq.current.n + 1 };
    }
    // about another instrument: not this one
    const statusRic = useRef(ric);
    if (statusRic.current !== ric) {
      statusRic.current = ric;
      if (status) setStatus(undefined);
    }
    const notifications = useTradingNotifications();
    const notify = useCallback(
      (event: TradingOrderEvent) => {
        if (notifyEnabled && notifications.provided)
          notifications.notify({ source: PRICE_LADDER_SOURCE, ...event });
      },
      [notifications, notifyEnabled],
    );
    const callbacks = useRef({ onError, onOrderEvent, notify });
    callbacks.current = { onError, onOrderEvent, notify };

    const fail = useCallback((err: unknown, action: PriceLadderAction) => {
      const error = toRpcError(err, rpcNames[action.type]);
      setStatus({ text: `${error.reason}: ${error.text}`, kind: "error" });
      callbacks.current.onError?.(error, action);
      callbacks.current.notify(rpcRejectEvent(error, actionEvent(action)));
    }, []);

    const { dataSource } = own;
    const { connectionState, staleProps } = useStaleData({
      lastUpdate: `${ric}:${version}`,
      staleAfterMs: loaded ? staleAfterMs : undefined,
    });
    const fmt = useCallback(
      (p: number) => formatPrice(p, priceFormat ?? {}),
      [priceFormat],
    );

    const handleTrade = useCallback(
      async ({ side, price, quantity }: LadderTradeIntent) => {
        if (!ric || !account) return;
        const request: CreateOrderRequest = {
          account,
          ric,
          side,
          ordType: OrdType.Limit,
          quantity,
          price,
          timeInForce,
          clOrdId: newClOrdId(clOrdIdPrefix),
        };
        try {
          const response = await sendTradingRpc(
            dataSource,
            "createOrder",
            request,
            { connectionState },
          );
          setStatus({
            text: `${side === Side.Buy ? "Buy" : "Sell"} ${formatQuantity(quantity)} ${ric} at ${fmt(price)} ${statusWord(response.status)} (${response.orderId})`,
            kind: "info",
          });
          callbacks.current.onOrderEvent?.({
            type: "create",
            request,
            response,
          });
          callbacks.current.notify({
            ...actionEvent({ type: "create", request }),
            kind: orderEventKindForStatus(response.status) ?? "ack",
            orderId: response.orderId,
            status: response.status,
          });
        } catch (err) {
          fail(err, { type: "create", request });
        }
      },
      [
        ric,
        account,
        timeInForce,
        clOrdIdPrefix,
        dataSource,
        fail,
        fmt,
        connectionState,
      ],
    );

    const handleCancelOrders = useCallback(
      async (orders: OwnOrder[]) => {
        await Promise.all(
          orders.map(async (order) => {
            try {
              const response = await sendTradingRpc(
                dataSource,
                "cancelOrder",
                { orderId: order.orderId },
                { connectionState },
              );
              callbacks.current.onOrderEvent?.({
                type: "cancel",
                order,
                response,
              });
            } catch (err) {
              fail(err, { type: "cancel", order });
            }
          }),
        );
      },
      [dataSource, fail, connectionState],
    );

    const handleAmendOrders = useCallback(
      async (orders: OwnOrder[], price: number) => {
        await Promise.all(
          orders.map(async (order) => {
            try {
              const response = await sendTradingRpc(
                dataSource,
                "amendOrder",
                { orderId: order.orderId, price },
                { connectionState },
              );
              setStatus({
                text: `${order.side === Side.Buy ? "Buy" : "Sell"} ${formatQuantity(order.leavesQty)} ${order.ric} moved to ${fmt(price)}${response.status === OrdStatus.Rejected ? ": rejected" : ""} (${order.orderId})`,
                kind: "info",
              });
              callbacks.current.onOrderEvent?.({
                type: "amend",
                order,
                price,
                response,
              });
            } catch (err) {
              fail(err, { type: "amend", order, price });
            }
          }),
        );
      },
      [dataSource, fail, fmt, connectionState],
    );

    const handleCancelAll = useCallback(async () => {
      if (!ric) return;
      try {
        const response = await sendTradingRpc(
          dataSource,
          "cancelAll",
          { ric, ...(account ? { account } : {}) },
          { connectionState },
        );
        setStatus({
          text: `Cancelled ${response.orderIds.length} ${ric} order${response.orderIds.length === 1 ? "" : "s"}`,
          kind: "info",
        });
        callbacks.current.onOrderEvent?.({
          type: "cancelAll",
          ric,
          account,
          response,
        });
      } catch (err) {
        fail(err, { type: "cancelAll", ric, account });
      }
    }, [ric, account, dataSource, fail, connectionState]);

    const askCancelAll = useCallback(() => {
      if (ric) setConfirmingCancelAll({ ric, account });
    }, [ric, account]);
    const keepOrders = useCallback(() => setConfirmingCancelAll(undefined), []);
    // never confirm for an instrument the prompt didn't name
    if (
      confirmingCancelAll &&
      (confirmingCancelAll.ric !== ric ||
        confirmingCancelAll.account !== account)
    ) {
      setConfirmingCancelAll(undefined);
    }

    // a stable element, so the memoized ladder toolbar skips tick renders
    const toolbarStart = useMemo(
      () =>
        showLinkGroupSelector ? (
          <PanelLinkGroupSelector value={linkGroup} onChange={setLinkGroup} />
        ) : (
          props.toolbarStart
        ),
      [showLinkGroupSelector, linkGroup, setLinkGroup, props.toolbarStart],
    );

    const phase = instrument?.phase;
    const inactive = isInactivePhase(phase);
    const blockedReason = connectionBlockedReason(connectionState);
    const canTrade =
      tradingEnabled && !!account && !!ric && !inactive && !blockedReason;
    const disabledReason = !account
      ? "No account: view only"
      : blockedReason
        ? blockedReason
        : inactive && phase
          ? tradingPhaseText[phase]
          : undefined;

    return (
      <>
        <PriceLadderView
          {...props}
          {...staleProps}
          className={cx(props.className, staleProps.className)}
          data-connection-state={connectionState}
          asks={asks}
          bids={bids}
          compact={compactProp ?? savedCompact}
          onCompactChange={handleCompactChange}
          data-phase={phase}
          disabledReason={disabledReason}
          last={instrument?.last || undefined}
          lotSize={instrument?.lotSize || 1}
          onAmendOrders={handleAmendOrders}
          cancelAllCount={cancellable.count}
          onCancelAll={askCancelAll}
          onCancelOrders={handleCancelOrders}
          onTrade={handleTrade}
          onQueuePanelChange={handleQueuePanelChange}
          onShowQueueChange={handleShowQueueChange}
          ownOrders={own.byPrice}
          queues={enableQueue ? queue.queues : undefined}
          queueUnavailableReason={queueUnavailableReason}
          showQueue={showQueue}
          priceFormat={priceFormat}
          ref={ref}
          referencePrice={
            instrument?.close || instrument?.refPrice || undefined
          }
          data-link-group={linkGroup}
          ric={ric}
          showVolume={showVolume}
          status={
            status ? (
              // a new message starts its fade again
              <span
                key={statusSeq.current.n}
                className="tradingPriceLadder-statusText"
              >
                {status.text}
              </span>
            ) : undefined
          }
          statusKind={status?.kind}
          tickSchedule={tickSchedule}
          toolbarStart={toolbarStart}
          tradedVolume={tradedVolume}
          tradingEnabled={canTrade}
        />
        {confirmingCancelAll ? (
          <CancelAllPrompt
            {...confirmingCancelAll}
            onCancel={keepOrders}
            onConfirm={() => {
              keepOrders();
              void handleCancelAll();
            }}
            summary={cancellable}
          />
        ) : null}
      </>
    );
  },
);
