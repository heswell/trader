import { isStopOrdType, type OrdType, RpcName } from "@heswell/trading-schemas";
import { Button, ToggleButton, ToggleButtonGroup } from "@salt-ds/core";
import { useComponentCssInjection } from "@salt-ds/styles";
import { useWindow } from "@salt-ds/window";
import {
  ContextPanelProvider,
  SlotContextPanelProvider,
  useContextPanel,
} from "@vuu-ui/core";
import type { DataSource } from "@vuu-ui/vuu-data-types";
import { ContextMenuProvider } from "@vuu-ui/vuu-context-menu";
import type {
  ContextMenuItemDescriptor,
  MenuActionHandler,
  MenuBuilder,
} from "@vuu-ui/vuu-context-menu";
import { Table } from "@vuu-ui/vuu-table";
import { SplitPane } from "@vuu-ui/vuu-ui-controls";
import type { TableRowSelectHandler } from "@vuu-ui/vuu-table-types";
import cx from "clsx";
import {
  createContext,
  forwardRef,
  type HTMLAttributes,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type OrderEdits,
  type OrderEditSession,
  openOrderEditSession,
  StaleOrderEditError,
} from "../../data/editSessionAmend";
import type { TradingConnectionState } from "../../connection/useTradingConnectionStatus";
import { sendTradingRpc, TradingRpcError } from "../../data/tradingRpc";
import { useDataSourceRows } from "../../data/useDataSourceRows";
import { useInstrumentLinkBus } from "../../instrument-context/InstrumentContext";
import { andFilters, filterString } from "../../utils/filters";
import { useTableSelectedKeys } from "../../data/useTableSelectedKeys";
import { useTradingDataSource } from "../../data/useTradingDataSource";
import { useTradingNotifications } from "../../notifications/TradingNotificationsProvider";
import { rpcRejectEvent } from "../../notifications/tradingOrderEvents";
import { isOrderAmendable, isOrderCancellable } from "../../utils/orderStatus";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  InstrumentLookupProvider,
  useInstrumentLookup,
} from "../InstrumentLookup";
import {
  channelLinkMenuItem,
  handleChannelLinkAction,
  useChannelRowMarkers,
} from "../ChannelRowMarkers";
import {
  LinkedInstrumentsFooter,
  linkedInstruments,
  useLinkedRicFilter,
} from "../LinkedInstrumentsFooter";
import { ExportCsvButton } from "../ExportCsvButton";
import { OrderBookView } from "../OrderBookView";
import { useStaleData } from "../StaleIndicator/useStaleData";
import { registerTradingCellRenderers } from "../TradingCellRenderers";
import {
  CHILD_ORDER_COLUMNS,
  childOrdersTableConfig,
  ORDER_BLOTTER_COLUMNS,
  ORDER_BLOTTER_TABS,
  type OrderBlotterTab,
  orderBlotterTableConfig,
  orderBlotterTabFilter,
} from "./orderBlotterConfig";
import {
  OrderBlotterContext,
  type OrderRowActions,
  registerOrderActionsRenderer,
} from "./OrderBlotterContext";

import { CancelAllPrompt } from "./CancelAllPrompt";
import orderBlotterCss from "./OrderBlotter.css";
import { useWorkingOrderSummary } from "./useWorkingOrderSummary";

registerTradingCellRenderers();
registerOrderActionsRenderer();

const classBase = "tradingOrderBlotter";

/** Depth ladder: bids and asks stepping away from the touch. */
const OrderBookIcon = () => (
  <svg
    aria-hidden="true"
    fill="currentColor"
    height={14}
    viewBox="0 0 16 16"
    width={14}
  >
    <rect height="2" rx="0.5" width="6" x="1" y="3" />
    <rect height="2" rx="0.5" width="4" x="3" y="7" />
    <rect height="2" rx="0.5" width="2" x="5" y="11" />
    <rect height="2" rx="0.5" width="3" x="9" y="3" />
    <rect height="2" rx="0.5" width="5" x="9" y="7" />
    <rect height="2" rx="0.5" width="6" x="9" y="11" />
  </svg>
);
const SOURCE = "OrderBlotter";

export interface OrderBlotterProps
  extends Omit<HTMLAttributes<HTMLDivElement>, "onSelect" | "onError"> {
  /** Initial filter tab. Default "working". */
  defaultTab?: OrderBlotterTab;
  /** Show the child (street) orders of the selected order. Default true. */
  showChildOrders?: boolean;
  /**
   * Called when an order row is selected, with the order's ric (undefined on
   * deselect). Selection stays local: the blotter publishes nothing to a
   * link channel.
   */
  onOrderSelect?: (orderId: string | undefined, ric?: string) => void;
  /** Called with RPC failures (also shown in the status line). */
  onError?: (error: TradingRpcError) => void;
  /**
   * Report failed cancel / amend requests to the
   * TradingNotificationsProvider, if there is one. Default true.
   */
  notify?: boolean;
  /**
   * Amend through the server edit session instead of the amendOrder RPC:
   * opening the amend dialog begins the session (snapshotting the order),
   * Amend applies editCell + endEditSession, Close discards it. If the order
   * changed in between the save is refused as stale. Default false.
   */
  useEditSession?: boolean;
  /**
   * Hide amend / cancel controls, e.g. for users without trading-execute
   * (the OMS rejects their requests anyway). Default false.
   */
  readOnly?: boolean;
  /**
   * Offer the Order book button: the selected order's L2 depth and L3
   * queue position, in the shell's context panel (a dialog outside a
   * portal shell). The panel follows the selection. Default true.
   */
  showOrderBook?: boolean;
  /**
   * Show only one basket's orders (Show in Orders on a basket), with a
   * chip saying so in the toolbar.
   */
  basketId?: string;
  /** The basket's name, for the chip. Default the basketId. */
  basketLabel?: string;
  /** Called from the chip's close button: show every order again. */
  onBasketClear?: () => void;
}

/** The order the blotter's order book panel shows. */
const OrderBookOrderContext = createContext<string | undefined>(undefined);

/** Panel content: the book of whichever order is selected in the blotter. */
const BlotterOrderBook = () => {
  const orderId = useContext(OrderBookOrderContext);
  return <OrderBookView orderId={orderId} />;
};

const describe = (err: unknown) =>
  err instanceof StaleOrderEditError
    ? `Order ${err.orderIds.join(", ")} changed since you started editing; check it and amend again`
    : err instanceof TradingRpcError
      ? `${err.reason}: ${err.text}`
      : String(err);

/**
 * The edit session behind the amend dialog: begun when the dialog opens for
 * `orderId`, discarded when it closes. Returns submit(edits). After a stale
 * refusal the session is replaced by a fresh snapshot, so a second Amend
 * re-applies the user's values to the current order.
 */
const useAmendEditSession = (
  dataSource: DataSource,
  orderId: string | undefined,
  enabled: boolean,
  connectionState: TradingConnectionState,
) => {
  const pendingRef = useRef<Promise<OrderEditSession> | undefined>(undefined);
  // Re-begun when the connection comes back (a restart drops the session).
  const begin = useCallback(() => {
    const pending = openOrderEditSession(dataSource, { connectionState });
    pending.catch(() => undefined); // reported by submit
    pendingRef.current = pending;
    return pending;
  }, [dataSource, connectionState]);

  useEffect(() => {
    if (!enabled || !orderId) return;
    begin();
    return () => {
      const pending = pendingRef.current;
      pendingRef.current = undefined;
      pending?.then((session) => session.discard()).catch(() => undefined);
    };
  }, [begin, enabled, orderId]);

  return useCallback(
    async (edits: OrderEdits) => {
      if (!orderId) return;
      const pending = pendingRef.current ?? begin();
      let session: OrderEditSession;
      try {
        session = await pending;
      } catch (err) {
        pendingRef.current = undefined;
        throw err;
      }
      try {
        await session.amend(orderId, edits);
        await session.save();
        pendingRef.current = undefined;
      } catch (err) {
        if (err instanceof StaleOrderEditError) {
          pendingRef.current = undefined;
          await session.discard().catch(() => undefined);
          begin();
        }
        throw err;
      }
    },
    [begin, orderId],
  );
};

interface OrderBlotterInnerProps extends OrderBlotterProps {
  /** The focused (last selected) order changed. */
  onFocusedOrderChange: (orderId: string | undefined) => void;
}

const OrderBlotterInner = forwardRef<HTMLDivElement, OrderBlotterInnerProps>(
  function OrderBlotterInner(
    {
      basketId,
      basketLabel,
      className,
      defaultTab = "working",
      onBasketClear,
      notify: notifyEnabled = true,
      onError,
      onOrderSelect,
      readOnly = false,
      showChildOrders = true,
      showOrderBook = true,
      useEditSession = false,
      onFocusedOrderChange,
      ...htmlAttributes
    },
    ref,
  ) {
    const targetWindow = useWindow();
    useComponentCssInjection({
      testId: "trading-order-blotter",
      css: orderBlotterCss,
      window: targetWindow,
    });
    const notifications = useTradingNotifications();
    const [tab, setTab] = useState<OrderBlotterTab>(defaultTab);
    const [message, setMessage] = useState<{ text: string; error: boolean }>();
    const [amending, setAmending] = useState<string>();
    const [focusedOrderId, setFocusedOrderId] = useState<string>();
    const [confirmingCancelAll, setConfirmingCancelAll] = useState(false);
    const workingOrders = useWorkingOrderSummary();
    const markers = useChannelRowMarkers(orderBlotterTableConfig);
    const [filterRic, setFilterRic] = useLinkedRicFilter(markers.linkedRics);

    const { connectionState, staleProps } = useStaleData();
    const connected = connectionState === "connected";
    const dataSource = useTradingDataSource("parentOrders", {
      columns: [...ORDER_BLOTTER_COLUMNS, "quantity", "version"],
      filterSpec: { filter: orderBlotterTabFilter(defaultTab) },
    });
    // mirror of the table's rows: resolves ranges and row lookups
    const mirror = useTradingDataSource("parentOrders", {
      columns: [
        "orderId",
        "status",
        "quantity",
        "price",
        "cumQty",
        "ric",
        "ordType",
        "stopPrice",
        "triggeredAt",
      ],
      filterSpec: { filter: orderBlotterTabFilter(defaultTab) },
    });
    const { rows: records, size: rowCount } = useDataSourceRows(mirror, {
      rowCount: 500,
    });
    const orderedKeys = useMemo(() => records.map((r) => r.$key), [records]);
    const { selectedKeys, onSelectionChange, clear } =
      useTableSelectedKeys(orderedKeys);
    const byKey = useMemo(
      () => new Map(records.map((r) => [r.$key, r])),
      [records],
    );
    const byKeyRef = useRef(byKey);
    byKeyRef.current = byKey;

    useEffect(() => {
      const filter = andFilters(
        orderBlotterTabFilter(tab),
        filterRic ? `ric = ${filterString(filterRic)}` : "",
        basketId ? `basketId = ${filterString(basketId)}` : "",
      );
      dataSource.filter = { filter };
      mirror.filter = { filter };
      clear();
    }, [tab, filterRic, basketId, dataSource, mirror, clear]);

    const fail = useCallback(
      (err: unknown, orderId?: string) => {
        setMessage({ text: describe(err), error: true });
        if (err instanceof TradingRpcError) onError?.(err);
        if (notifyEnabled && notifications.provided) {
          const order = orderId ? byKeyRef.current.get(orderId) : undefined;
          notifications.notify(
            rpcRejectEvent(err, {
              orderId,
              ric: order?.ric === undefined ? undefined : String(order.ric),
              source: SOURCE,
            }),
          );
        }
      },
      [onError, notifyEnabled, notifications],
    );

    const cancelIds = useCallback(
      async (orderIds: string[]) => {
        const results = await Promise.allSettled(
          orderIds.map((orderId) =>
            sendTradingRpc(
              dataSource,
              RpcName.CancelOrder,
              { orderId },
              { connectionState },
            ),
          ),
        );
        const failed = results.filter(
          (r): r is PromiseRejectedResult => r.status === "rejected",
        );
        const firstFailed = results.findIndex((r) => r.status === "rejected");
        if (failed.length) fail(failed[0].reason, orderIds[firstFailed]);
        else
          setMessage({
            text: `Cancel sent for ${orderIds.length} order(s)`,
            error: false,
          });
      },
      [dataSource, fail, connectionState],
    );

    const actions = useMemo<OrderRowActions>(
      () => ({
        amend: (orderId) => setAmending(orderId),
        cancel: (orderId) => void cancelIds([orderId]),
      }),
      [cancelIds],
    );

    const cancellableSelected = useMemo(
      () =>
        [...selectedKeys].filter((key) => {
          const r = byKey.get(key);
          return r && isOrderCancellable(String(r.status));
        }),
      [selectedKeys, byKey],
    );

    const cancelAll = useCallback(async () => {
      try {
        const { orderIds } = await sendTradingRpc(
          dataSource,
          RpcName.CancelAll,
          {},
          { connectionState },
        );
        setMessage({
          text: `Cancel all sent for ${orderIds.length} order(s)`,
          error: false,
        });
      } catch (err) {
        fail(err);
      }
    }, [dataSource, fail, connectionState]);

    const handleSelect = useCallback<TableRowSelectHandler>(
      (row) => {
        if (!row) {
          setFocusedOrderId(undefined);
          onFocusedOrderChange(undefined);
          onOrderSelect?.(undefined);
          return;
        }
        const orderId = String(row.orderId);
        setFocusedOrderId(orderId);
        onFocusedOrderChange(orderId);
        onOrderSelect?.(orderId, String(row.ric));
      },
      [onFocusedOrderChange, onOrderSelect],
    );
    const showContextPanel = useContextPanel();
    const openOrderBook = useCallback(
      () => showContextPanel(<BlotterOrderBook />, "Order book"),
      [showContextPanel],
    );
    const stableHandleSelect = useStableCallback(handleSelect);

    // --- row context menu (client side): order actions, then "Link <ric> to"
    const bus = useInstrumentLinkBus();
    const lookup = useInstrumentLookup();
    const menuBuilder = useCallback<MenuBuilder>(
      (location, options) => {
        if (location !== "grid") return [];
        const dataRow = (options as { dataRow?: Record<string, unknown> })
          .dataRow;
        if (!dataRow?.orderId || !dataRow.ric) return [];
        const orderId = String(dataRow.orderId);
        const ric = String(dataRow.ric);
        const status = String(dataRow.status);
        const items: ContextMenuItemDescriptor[] = [];
        if (!readOnly && isOrderAmendable(status))
          items.push({
            id: "order-amend",
            label: "Amend…",
            options: { orderId },
          });
        if (!readOnly && isOrderCancellable(status))
          items.push({
            id: "order-cancel",
            label: "Cancel order",
            options: { orderId },
          });
        if (showOrderBook)
          items.push({
            id: "order-book",
            label: "Order book",
            options: { orderId },
          });
        items.push(
          channelLinkMenuItem(
            lookup.get(ric) ?? { ric },
            markers,
            items.length > 0,
          ),
        );
        return items;
      },
      [lookup, markers, readOnly, showOrderBook],
    );
    const menuActionHandler = useCallback<MenuActionHandler>(
      (id, options) => {
        const orderId = (options as { orderId?: string } | undefined)?.orderId;
        if (id === "order-amend" && orderId) actions.amend(orderId);
        else if (id === "order-cancel" && orderId) actions.cancel(orderId);
        else if (id === "order-book" && orderId) {
          setFocusedOrderId(orderId);
          onFocusedOrderChange(orderId);
          openOrderBook();
        } else
          return handleChannelLinkAction(
            id,
            options,
            bus,
            markers.channels,
            SOURCE,
          );
        return true;
      },
      [actions, bus, markers.channels, onFocusedOrderChange, openOrderBook],
    );

    const amendTarget = amending
      ? records.find((r) => r.orderId === amending)
      : undefined;

    const amendInSession = useAmendEditSession(
      dataSource,
      amending,
      useEditSession,
      connectionState,
    );

    const submitAmend = useCallback(
      async (edits: OrderEdits) => {
        if (!amending) return;
        try {
          if (useEditSession) {
            await amendInSession(edits);
          } else {
            await sendTradingRpc(
              dataSource,
              RpcName.AmendOrder,
              { orderId: amending, ...edits },
              { connectionState },
            );
          }
          setMessage({ text: `Amend sent for ${amending}`, error: false });
          setAmending(undefined);
        } catch (err) {
          fail(err, amending);
        }
      },
      [
        amendInSession,
        amending,
        connectionState,
        dataSource,
        fail,
        useEditSession,
      ],
    );

    return (
      <div
        {...htmlAttributes}
        className={cx(classBase, className)}
        data-connection-state={connectionState}
        data-testid="trading-order-blotter"
        ref={ref}
      >
        {markers.colorStyle}
        <div className={`${classBase}-toolbar`}>
          <ToggleButtonGroup
            aria-label="Order status"
            className={`${classBase}-status`}
            onChange={(e: SyntheticEvent<HTMLButtonElement>) =>
              setTab(e.currentTarget.value as OrderBlotterTab)
            }
            value={tab}
          >
            {ORDER_BLOTTER_TABS.map(({ id, label, description }) => (
              <ToggleButton key={id} title={description} value={id}>
                {label}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
          {basketId ? (
            <span className={`${classBase}-basket`}>
              <span>
                Basket <b>{basketLabel || basketId}</b>
              </span>
              {onBasketClear ? (
                <button
                  aria-label="Show every order"
                  className={`${classBase}-basketClear`}
                  onClick={onBasketClear}
                  title="Show every order"
                  type="button"
                >
                  ✕
                </button>
              ) : null}
            </span>
          ) : null}
          <span className={`${classBase}-spacer`} />
          <ExportCsvButton
            dataSource={dataSource}
            disabled={rowCount === 0}
            fileName="orders.csv"
            table="parentOrders"
            tableConfig={markers.tableConfig}
          />
          {showOrderBook ? (
            <Button
              appearance="bordered"
              aria-label="Show order book"
              className={`${classBase}-orderBook`}
              onClick={openOrderBook}
              sentiment="neutral"
              title="Depth and queue position of the selected order"
            >
              <OrderBookIcon />
              <span className={`${classBase}-wideLabel`}>Order book</span>
            </Button>
          ) : null}
          {readOnly ? null : (
            <>
              <Button
                appearance="bordered"
                aria-label={`Cancel selected (${cancellableSelected.length})`}
                disabled={!connected || cancellableSelected.length === 0}
                onClick={() => void cancelIds(cancellableSelected)}
                sentiment="negative"
              >
                <span className={`${classBase}-wideLabel`}>
                  Cancel selected ({cancellableSelected.length})
                </span>
                <span className={`${classBase}-narrowLabel`}>
                  Cancel {cancellableSelected.length}
                </span>
              </Button>
              <Button
                appearance="solid"
                disabled={!connected || workingOrders.count === 0}
                onClick={() => setConfirmingCancelAll(true)}
                sentiment="negative"
              >
                Cancel all
              </Button>
            </>
          )}
        </div>
        <SplitPane className={`${classBase}-split`} direction="column">
          <OrderBlotterContext.Provider value={readOnly ? undefined : actions}>
            <div
              {...staleProps}
              className={cx(`${classBase}-table`, staleProps.className)}
            >
              <ContextMenuProvider
                menuActionHandler={menuActionHandler}
                menuBuilder={menuBuilder}
              >
                <Table
                  config={markers.tableConfig}
                  rowSelectionBorder
                  dataSource={dataSource}
                  onSelect={stableHandleSelect}
                  onSelectionChange={onSelectionChange}
                  selectionModel="extended"
                />
              </ContextMenuProvider>
            </div>
          </OrderBlotterContext.Provider>
          {showChildOrders ? (
            <ChildOrders parentOrderId={focusedOrderId} />
          ) : null}
        </SplitPane>
        {message ? (
          <div
            aria-live="polite"
            className={`${classBase}-message`}
            data-error={message.error}
            role={message.error ? "alert" : "status"}
          >
            {message.text}
          </div>
        ) : null}
        <LinkedInstrumentsFooter
          activeChannel={markers.activeChannel}
          filterRic={filterRic}
          instruments={linkedInstruments(markers)}
          onFilterRic={setFilterRic}
          summary={`${rowCount} ${rowCount === 1 ? "order" : "orders"}`}
        />
        {confirmingCancelAll ? (
          <CancelAllPrompt
            onCancel={() => setConfirmingCancelAll(false)}
            onConfirm={() => {
              setConfirmingCancelAll(false);
              void cancelAll();
            }}
            summary={workingOrders}
          />
        ) : null}
        {amending ? (
          <AmendDialog
            onCancel={() => setAmending(undefined)}
            onSubmit={submitAmend}
            order={amendTarget}
            orderId={amending}
          />
        ) : null}
      </div>
    );
  },
);

const ChildOrders = ({ parentOrderId }: { parentOrderId?: string }) => {
  const dataSource = useTradingDataSource("childOrders", {
    columns: [...CHILD_ORDER_COLUMNS],
    filterSpec: { filter: 'parentOrderId = "-"' },
  });
  useEffect(() => {
    dataSource.filter = {
      filter: `parentOrderId = ${filterString(parentOrderId ?? "-")}`,
    };
  }, [dataSource, parentOrderId]);
  return (
    <div className={`${classBase}-children`}>
      <div className={`${classBase}-children-title`}>
        {parentOrderId
          ? `Child orders of ${parentOrderId}`
          : "Select an order to see its child orders"}
      </div>
      <Table config={childOrdersTableConfig} dataSource={dataSource} />
    </div>
  );
};

const AmendDialog = ({
  onCancel,
  onSubmit,
  order,
  orderId,
}: {
  onCancel: () => void;
  onSubmit: (edits: OrderEdits) => void;
  order?: Record<string, unknown>;
  orderId: string;
}) => {
  const [quantity, setQuantity] = useState(String(order?.quantity ?? ""));
  const [price, setPrice] = useState(String(order?.price ?? ""));
  const [stopPrice, setStopPrice] = useState(String(order?.stopPrice ?? ""));
  const priced = Number(order?.price) > 0;
  // The stop can be moved until it triggers; after that it is a plain order.
  const stopAmendable =
    isStopOrdType(String(order?.ordType) as OrdType) &&
    !(Number(order?.triggeredAt) > 0) &&
    Number(order?.stopPrice) > 0;
  const canAmend = order ? isOrderAmendable(String(order.status)) : false;
  return (
    <form
      aria-label={`Amend order ${orderId}`}
      className={`${classBase}-dialog`}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({
          quantity: quantity === "" ? undefined : Number(quantity),
          price: priced && price !== "" ? Number(price) : undefined,
          // Only a changed stop: it can't be amended once triggered.
          stopPrice:
            stopAmendable &&
            stopPrice !== "" &&
            Number(stopPrice) !== Number(order?.stopPrice)
              ? Number(stopPrice)
              : undefined,
        });
      }}
    >
      <strong>Amend {orderId}</strong>
      <label>
        Quantity
        <input
          min={0}
          onChange={(e) => setQuantity(e.target.value)}
          type="number"
          value={quantity}
        />
      </label>
      {stopAmendable ? (
        <label>
          Stop price
          <input
            onChange={(e) => setStopPrice(e.target.value)}
            step="any"
            type="number"
            value={stopPrice}
          />
        </label>
      ) : null}
      {priced ? (
        <label>
          {stopAmendable ? "Limit price" : "Price"}
          <input
            onChange={(e) => setPrice(e.target.value)}
            step="any"
            type="number"
            value={price}
          />
        </label>
      ) : null}
      <span>
        <button disabled={!canAmend} type="submit">
          Amend
        </button>
        <button onClick={onCancel} type="button">
          Close
        </button>
      </span>
    </form>
  );
};

/**
 * Order blotter on `parentOrders`: status badge, fill progress, tick-formatted
 * avg price, filter tabs, per-row amend / cancel (enabled only for NEW,
 * PARTIALLY_FILLED, REPLACED), multi-select cancel, Cancel all and a child
 * orders panel. Selecting a row sets the selected instrument. Order book
 * opens the selected order's depth and queue position (OrderBookView) in the
 * shell's context panel.
 */
export const OrderBlotter = forwardRef<HTMLDivElement, OrderBlotterProps>(
  function OrderBlotter(props, ref) {
    const [orderBookOrderId, setOrderBookOrderId] = useState<string>();
    // The order book is portalled into the shell's context panel from
    // SlotContextPanelProvider (or shown in ContextPanelProvider's dialog
    // when there is no shell), both below the order context, so the panel
    // follows the selection and sees the blotter's data providers.
    return (
      <InstrumentLookupProvider>
        <OrderBookOrderContext.Provider value={orderBookOrderId}>
          <ContextPanelProvider>
            <SlotContextPanelProvider>
              <OrderBlotterInner
                {...props}
                onFocusedOrderChange={setOrderBookOrderId}
                ref={ref}
              />
            </SlotContextPanelProvider>
          </ContextPanelProvider>
        </OrderBookOrderContext.Provider>
      </InstrumentLookupProvider>
    );
  },
);
