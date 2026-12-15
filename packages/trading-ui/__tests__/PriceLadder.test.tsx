import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import {
  OrdStatus,
  OrdType,
  Side,
  stepTicks,
  tickScheduleOf,
  TimeInForce,
} from "@heswell/trading-schemas";
import {
  createTradingTestData,
  setCurrentUser,
} from "@heswell/trading-test-data";
import { createTradingLocalServer } from "@heswell/trading-test-data/react";
import { AuthenticationProvider, type User } from "@vuu-ui/core";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  centreIndex,
  compactLadderRows,
  ladderPrices,
  ladderReferencePrice,
  insideMarketOffScreen,
  type LadderQueue,
  type LadderQueues,
  needsRecentre,
  priceLandmark,
  RECENTRE_DWELL_MS,
  type OwnOrder,
  type OwnOrdersAtPrice,
  ownOrdersKey,
  MID_DWELL_MS,
  OPEN_GAP_MAX_ROWS,
  PriceLadder,
  type PriceLadderOrderEvent,
  PriceLadderView,
  TradingDataProvider,
  type TradingRpcError,
} from "../src";

afterEach(cleanup);

describe("ladderPrices", () => {
  const schedule = tickScheduleOf({ tickSize: 0.5 });
  test("one row per tick, highest first, centred", () => {
    const prices = ladderPrices(100, schedule, 5);
    expect(prices).toEqual([101, 100.5, 100, 99.5, 99]);
    expect(prices[centreIndex(prices.length)]).toBe(100);
  });

  test("follows tick bands", () => {
    const banded = tickScheduleOf({
      tickSize: 0.01,
      tickBands: "0:0.01;10:0.05",
    });
    expect(ladderPrices(10, banded, 5)).toEqual([10.1, 10.05, 10, 9.99, 9.98]);
  });

  test("reference price is the mid rounded down to a tick, else last / fallback", () => {
    expect(ladderReferencePrice(schedule, { bestBid: 100, bestAsk: 101 })).toBe(
      100.5,
    );
    expect(
      ladderReferencePrice(schedule, { bestBid: 100, bestAsk: 100.5 }),
    ).toBe(100);
    expect(ladderReferencePrice(schedule, { last: 99.5 })).toBe(99.5);
    expect(ladderReferencePrice(schedule, { fallback: 98 })).toBe(98);
    expect(ladderReferencePrice(schedule, {})).toBeUndefined();
  });

  test("recentres only when the reference is more than 2 ticks from the centre row", () => {
    const prices = ladderPrices(100, schedule, 9); // 102 .. 98
    expect(needsRecentre(prices, 100.5)).toBe(false);
    expect(needsRecentre(prices, 101)).toBe(false);
    expect(needsRecentre(prices, 99)).toBe(false);
    expect(needsRecentre(prices, 101.5)).toBe(true);
    expect(needsRecentre(prices, 98.5)).toBe(true);
    // a short ladder narrows the band to fit
    const short = ladderPrices(100, schedule, 3); // 100.5 .. 99.5
    expect(needsRecentre(short, 100.5)).toBe(false);
    expect(needsRecentre(short, 101)).toBe(true);
  });

  test("the inside market is off-screen when the bid or offer is outside the rows", () => {
    const prices = ladderPrices(100, schedule, 9); // 102 .. 98
    expect(insideMarketOffScreen(prices, 100, 99.5, 100.5)).toBe(false);
    // offer on the top row is still in view
    expect(insideMarketOffScreen(prices, 101.5, 101, 102)).toBe(false);
    expect(insideMarketOffScreen(prices, 102, 101.5, 102.5)).toBe(true);
    expect(insideMarketOffScreen(prices, 98, 97.5, 98.5)).toBe(true);
    // or within a margin of the edge
    expect(insideMarketOffScreen(prices, 101.5, 101, 102, 1)).toBe(true);
    // no book: the reference alone
    expect(insideMarketOffScreen(prices, 103)).toBe(true);
  });

  test("landmark prices every 5 and 10 ticks, band-aware", () => {
    expect(priceLandmark(100, schedule)).toBe("major"); // 200 ticks
    expect(priceLandmark(102.5, schedule)).toBe("minor"); // 205
    expect(priceLandmark(101, schedule)).toBeUndefined();
    const banded = tickScheduleOf({
      tickSize: 0.01,
      tickBands: "0:0.01;10:0.05",
    });
    expect(priceLandmark(9.9, banded)).toBe("major");
    expect(priceLandmark(9.95, banded)).toBe("minor");
    expect(priceLandmark(10.5, banded)).toBe("major");
    expect(priceLandmark(10.25, banded)).toBe("minor");
    expect(priceLandmark(10.05, banded)).toBeUndefined();
  });
});

describe("compactLadderRows", () => {
  const schedule = tickScheduleOf({ tickSize: 0.5 });
  test("counts ticks across a tick band", () => {
    const banded = tickScheduleOf({
      tickSize: 0.01,
      tickBands: "0:0.01;10:0.05",
    });
    // 9.98 9.99 10 10.05 10.1
    expect(compactLadderRows(banded, { levels: [9.98, 10.1] })).toEqual([
      { kind: "price", price: 10.1 },
      { kind: "gap", high: 10.1, low: 9.98, ticks: 4 },
      { kind: "price", price: 9.98 },
    ]);
  });

  test("a very wide gap opens from both ends", () => {
    const rows = compactLadderRows(schedule, {
      levels: [100, 200],
      open: { high: 200, low: 100 },
    });
    expect(rows.filter((r) => r.kind === "price")).toHaveLength(
      OPEN_GAP_MAX_ROWS + 2,
    );
    expect(rows.filter((r) => r.kind === "gap")).toHaveLength(1);
  });
});

const schedule = tickScheduleOf({ tickSize: 0.5 });
const bids = [
  { price: 100, size: 500 },
  { price: 99.5, size: 1_200 },
  { price: 99, size: 300 },
];
const asks = [
  { price: 101, size: 400 },
  { price: 101.5, size: 900 },
];
const ownOrder = (overrides: Partial<OwnOrder>): OwnOrder => ({
  orderId: "O-1",
  clOrdId: "C-1",
  account: "ACC-US-01",
  ric: "TEST.L",
  side: Side.Buy,
  price: 99.5,
  quantity: 200,
  leavesQty: 200,
  cumQty: 0,
  status: OrdStatus.New,
  ...overrides,
});
const ownMap = (orders: OwnOrder[]) => {
  const map = new Map<string, OwnOrdersAtPrice>();
  for (const o of orders) {
    const key = ownOrdersKey(o.side, o.price);
    const entry = map.get(key) ?? {
      side: o.side,
      price: o.price,
      quantity: 0,
      orders: [],
    };
    entry.quantity += o.leavesQty;
    entry.orders.push(o);
    map.set(key, entry);
  }
  return map;
};

const grid = () => screen.getByRole("grid");
const row = (price: number) =>
  grid().querySelector<HTMLElement>(`tr[data-price="${price}"]`);
const cell = (price: number, col: string) =>
  row(price)?.querySelector<HTMLElement>(`[data-col="${col}"]`) ?? null;
const activeCell = () => {
  const id = grid().getAttribute("aria-activedescendant");
  return id ? document.getElementById(id) : null;
};

describe("PriceLadderView", () => {
  test("renders a tick ladder centred on the mid with best bid / ask and LTP", () => {
    render(
      <PriceLadderView
        ric="TEST.L"
        tickSchedule={schedule}
        bids={bids}
        asks={asks}
        last={100}
        rowCount={11}
      />,
    );
    const rows = grid().querySelectorAll("tbody tr:not([aria-hidden])");
    expect(rows).toHaveLength(11);
    // centre row is the mid (100.5) rounded to tick
    expect((rows[5] as HTMLElement).dataset.price).toBe("100.5");
    expect(row(100)?.dataset.bestBid).toBe("true");
    expect(row(101)?.dataset.bestAsk).toBe("true");
    expect(row(100)?.dataset.ltp).toBe("true");
    expect(row(100.5)?.dataset.spread).toBe("true");
    expect(cell(99.5, "bid")?.textContent).toContain("1,200");
    expect(cell(101.5, "ask")?.textContent).toContain("900");
    expect(screen.getByRole("columnheader", { name: "My bids" })).toBeTruthy();
    expect(grid().getAttribute("aria-describedby")).toBeTruthy();
  });

  test("click-to-trade asks for confirmation in confirm mode", () => {
    const onTrade = mock();
    render(
      <PriceLadderView
        tickSchedule={schedule}
        bids={bids}
        asks={asks}
        rowCount={11}
        defaultQuantity={300}
        onTrade={onTrade}
      />,
    );
    fireEvent.click(cell(99.5, "bid") as HTMLElement);
    expect(onTrade).not.toHaveBeenCalled();
    const confirm = screen.getByRole("group", { name: "Confirm order" });
    expect(confirm.textContent).toContain("Buy 300");
    fireEvent.click(screen.getByRole("button", { name: "Buy" }));
    expect(onTrade).toHaveBeenCalledWith({
      side: Side.Buy,
      price: 99.5,
      quantity: 300,
    });
    expect(screen.queryByRole("group", { name: "Confirm order" })).toBeNull();
  });

  test("one-click mode trades immediately on the ask column", () => {
    const onTrade = mock();
    render(
      <PriceLadderView
        tickSchedule={schedule}
        bids={bids}
        asks={asks}
        rowCount={11}
        defaultTradeMode="one-click"
        onTrade={onTrade}
      />,
    );
    fireEvent.click(cell(101.5, "ask") as HTMLElement);
    expect(onTrade).toHaveBeenCalledWith({
      side: Side.Sell,
      price: 101.5,
      quantity: 100,
    });
  });

  test("keyboard: arrows move the cursor, B / S trade, Enter confirms, C centres", () => {
    const onTrade = mock();
    render(
      <PriceLadderView
        tickSchedule={schedule}
        bids={bids}
        asks={asks}
        rowCount={11}
        onTrade={onTrade}
      />,
    );
    const g = grid();
    fireEvent.focus(g);
    expect(activeCell()?.closest("tr")?.dataset.price).toBe("100.5");
    fireEvent.keyDown(g, { key: "ArrowDown" });
    fireEvent.keyDown(g, { key: "ArrowDown" });
    expect(activeCell()?.closest("tr")?.dataset.price).toBe("99.5");
    expect(activeCell()?.dataset.col).toBe("price");
    fireEvent.keyDown(g, { key: "ArrowLeft" });
    expect(activeCell()?.dataset.col).toBe("bid");
    fireEvent.keyDown(g, { key: "b" });
    expect(screen.getByRole("group", { name: "Confirm order" })).toBeTruthy();
    fireEvent.keyDown(g, { key: "Enter" });
    expect(onTrade).toHaveBeenLastCalledWith({
      side: Side.Buy,
      price: 99.5,
      quantity: 100,
    });
    fireEvent.keyDown(g, { key: "s" });
    fireEvent.keyDown(g, { key: "Escape" });
    expect(onTrade).toHaveBeenCalledTimes(1);
    // scrolling turns Follow off; C re-centres and follows again; the switch
    // turns it back on too
    const followOn = () => screen.getByRole("radio", { name: "On" });
    const follow = () => ({
      checked: followOn().getAttribute("aria-checked") === "true",
    });
    expect(follow().checked).toBe(true);
    for (let i = 0; i < 8; i++) fireEvent.keyDown(g, { key: "ArrowUp" });
    expect(follow().checked).toBe(false);
    fireEvent.keyDown(g, { key: "c" });
    expect(activeCell()?.closest("tr")?.dataset.price).toBe("100.5");
    expect(follow().checked).toBe(true);
    for (let i = 0; i < 8; i++) fireEvent.keyDown(g, { key: "ArrowUp" });
    expect(follow().checked).toBe(false);
    fireEvent.click(followOn());
    expect(follow().checked).toBe(true);
  });

  test("follows past a 2-tick band after a dwell, at once when the market would leave the view, holds under the pointer, and shows an off-screen market when Follow is off", async () => {
    const dwell = () =>
      act(() => new Promise((r) => setTimeout(r, RECENTRE_DWELL_MS + 50)));
    const book = (bid: number, ask: number) => ({
      bids: [{ price: bid, size: 100 }],
      asks: [{ price: ask, size: 100 }],
    });
    const view = (bid: number, ask: number) => (
      <PriceLadderView
        tickSchedule={schedule}
        rowCount={11}
        {...book(bid, ask)}
      />
    );
    const { rerender } = render(view(100, 101));
    const centreRow = () =>
      grid().querySelectorAll<HTMLElement>("tbody tr:not([aria-hidden])")[5]
        ?.dataset.price;
    expect(centreRow()).toBe("100.5");
    // mid 101: one tick off the centre row, the ladder stays put
    rerender(view(100.5, 101.5));
    expect(centreRow()).toBe("100.5");
    // mid 102: three ticks off; the ladder waits in case it comes back
    rerender(view(101.5, 102.5));
    expect(centreRow()).toBe("100.5");
    // it came back within the dwell: no move
    rerender(view(100.5, 101.5));
    await dwell();
    expect(centreRow()).toBe("100.5");
    // it stays out: after the dwell, mid goes back on the centre row
    rerender(view(101.5, 102.5));
    await dwell();
    expect(centreRow()).toBe("102");
    // the offer leaves the top of the view: follows at once, sliding the
    // rows by the 5 ticks moved rather than swapping numbers
    rerender(view(104, 105));
    expect(centreRow()).toBe("104.5");
    const firstRow = grid().querySelector("tbody tr") as HTMLElement;
    const [slide] = firstRow.getAnimations();
    expect(slide).toBeTruthy();
    expect(
      (slide.effect as KeyframeEffect).getKeyframes()[0]?.transform,
    ).toMatch(/^translateY\(-\d+(\.\d+)?px\)$/);
    // held while the pointer is over the prices, catches up when it leaves
    const body = grid().querySelector("tbody") as HTMLElement;
    fireEvent.pointerEnter(body);
    rerender(view(107, 108));
    expect(centreRow()).toBe("104.5");
    fireEvent.pointerLeave(body);
    expect(centreRow()).toBe("107.5");
    // Follow off: the market walks off the top, the edge strip says where it is
    fireEvent.click(screen.getByRole("radio", { name: "Off" }));
    rerender(view(111, 112));
    expect(centreRow()).toBe("107.5");
    const edge = screen.getByRole("button", { name: /Best bid .* above/ });
    fireEvent.click(edge);
    expect(centreRow()).toBe("111.5");
    expect(
      screen.getByRole("radio", { name: "On" }).getAttribute("aria-checked") ===
        "true",
    ).toBe(true);
    expect(screen.queryByRole("button", { name: /Best bid/ })).toBeNull();
  });

  test("my orders beyond the rows are marked at the edge, and a click goes there", () => {
    const orders = [
      ownOrder({ orderId: "O-1", side: Side.Sell, price: 110 }),
      ownOrder({ orderId: "O-2", side: Side.Sell, price: 110 }),
      ownOrder({ orderId: "O-3", side: Side.Buy, price: 90 }),
      ownOrder({ orderId: "O-4", side: Side.Buy, price: 85 }),
    ];
    render(
      <PriceLadderView
        tickSchedule={schedule}
        bids={bids}
        asks={asks}
        rowCount={11}
        ownOrders={ownMap(orders)}
      />,
    );
    expect(row(110)).toBeNull();
    const above = screen.getByRole("button", {
      name: "My offers (2) at 110.00 above",
    });
    expect(
      screen.getByRole("button", {
        name: "My bids (2), nearest 90.00 below",
      }),
    ).toBeTruthy();
    fireEvent.click(above);
    expect(cell(110, "ownSell")?.textContent).toBe("400 (2)");
    expect(
      screen.getByRole("radio", { name: "On" }).getAttribute("aria-checked") ===
        "true",
    ).toBe(false);
    expect(screen.queryByRole("button", { name: /My offers/ })).toBeNull();
    // the bids are further below now
    expect(
      screen.getByRole("button", { name: "My bids (2), nearest 90.00 below" }),
    ).toBeTruthy();
  });

  test("one order beyond the rows; none inside them", () => {
    render(
      <PriceLadderView
        tickSchedule={schedule}
        bids={bids}
        asks={asks}
        rowCount={11}
        ownOrders={ownMap([
          ownOrder({ orderId: "O-1", side: Side.Sell, price: 110 }),
          ownOrder({ orderId: "O-2", side: Side.Buy, price: 99.5 }),
        ])}
      />,
    );
    expect(
      screen.getByRole("button", { name: "My offer at 110.00 above" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /below/ })).toBeNull();
  });

  const rowAt = (container: HTMLElement, price: number) =>
    container.querySelector<HTMLElement>(`tr[data-price="${price}"]`);

  test("marks the mid on its price, or on the edge between two prices", () => {
    const props = {
      ric: "TEST.L",
      tickSchedule: schedule,
      priceFormat: { priceDecimals: 2 },
      rowCount: 9,
    };
    const { container, rerender } = render(
      <PriceLadderView {...props} bids={bids} asks={asks} />,
    );
    // 100 / 101, two ticks: the mid is a price
    expect(rowAt(container, 100.5)?.dataset.mid).toBe("on");
    expect(screen.getByText("mid 100.50")).toBeTruthy();
    // 100 / 100.5, one tick: between the two
    rerender(
      <PriceLadderView
        {...props}
        bids={bids}
        asks={[{ price: 100.5, size: 10 }, ...asks]}
      />,
    );
    expect(rowAt(container, 100.5)?.dataset.mid).toBe("below");
    expect(container.querySelectorAll("[data-mid]")).toHaveLength(1);
    expect(screen.getByText("mid 100.250")).toBeTruthy();
    // one side only: no mid
    rerender(<PriceLadderView {...props} bids={bids} asks={[]} />);
    expect(container.querySelectorAll("[data-mid]")).toHaveLength(0);
  });

  test("the mid line ignores a jump that comes straight back, and follows one that lasts", async () => {
    const view = (bid: number, ask: number) => (
      <PriceLadderView
        ric="TEST.L"
        tickSchedule={schedule}
        rowCount={21}
        bids={[{ price: bid, size: 10 }]}
        asks={[{ price: ask, size: 10 }]}
      />
    );
    const marked = () =>
      [...container.querySelectorAll<HTMLElement>("[data-mid]")].map(
        (row) => `${row.dataset.price} ${row.dataset.mid}`,
      );
    const { container, rerender } = render(view(98, 102));
    expect(marked()).toEqual(["100 on"]);
    const line = container.querySelector(
      ".tradingPriceLadder-midLine",
    ) as HTMLElement;
    const before = line.style.transform;
    // mid 100.5 and back
    rerender(view(99, 102));
    expect(marked()).toEqual(["100 on"]);
    rerender(view(98, 102));
    await act(() => new Promise((r) => setTimeout(r, MID_DWELL_MS + 50)));
    expect(marked()).toEqual(["100 on"]);
    // and for good
    rerender(view(99, 102));
    await act(() => new Promise((r) => setTimeout(r, MID_DWELL_MS + 50)));
    expect(marked()).toEqual(["100.5 on"]);
    // one line, which moves rather than being redrawn elsewhere
    expect(
      container.querySelectorAll(".tradingPriceLadder-midLine"),
    ).toHaveLength(1);
    expect(
      container.querySelector(".tradingPriceLadder-midLine") === line,
    ).toBe(true);
    expect(line.style.transform).not.toBe(before);
    // a re-centre takes the mid with it: no wait
    rerender(view(98.5, 102.5));
    expect(marked()).toEqual(["100.5 on"]);
    rerender(view(99, 103));
    expect(marked()).toEqual(["100.5 on"]);
    // On again, while already on: centres now
    fireEvent.click(screen.getByRole("radio", { name: "On" }));
    expect(marked()).toEqual(["101 on"]);
    // the bid trades through the line: at once
    rerender(view(101, 102));
    expect(marked()).toEqual(["101.5 on"]);
  });

  test("my order keeps its market quantity when its price is beyond the depth levels", () => {
    const mine = ownOrder({
      side: Side.Sell,
      price: 103,
      quantity: 300,
      leavesQty: 300,
    });
    const own = (order: OwnOrder) =>
      new Map([
        [
          ownOrdersKey(Side.Sell, 103),
          { side: Side.Sell, price: 103, quantity: 300, orders: [order] },
        ],
      ]);
    const view = (levels: typeof asks, order = mine, queues?: LadderQueues) => (
      <PriceLadderView
        tickSchedule={schedule}
        rowCount={15}
        bids={bids}
        asks={levels}
        ownOrders={own(order)}
        queues={queues}
      />
    );
    const askCell = () =>
      rowAt(container, 103)?.querySelector("[data-col=ask]");
    const { container, rerender } = render(
      view([...asks, { price: 103, size: 800 }]),
    );
    expect(askCell()?.textContent).toBe("800");
    // pushed out of the published levels: at least mine is there
    rerender(view(asks));
    expect(askCell()?.textContent).toBe("300+");
    expect(askCell()?.getAttribute("aria-label")).toContain("300 or more");
    // the order-by-order book knows the whole level
    rerender(
      view(
        asks,
        mine,
        new Map([
          [
            ownOrdersKey(Side.Sell, 103),
            { side: Side.Sell, price: 103, orders: [], total: 800 },
          ],
        ]),
      ),
    );
    expect(askCell()?.textContent).toBe("800");
    // not acknowledged yet: not in the market
    rerender(view(asks, { ...mine, status: OrdStatus.PendingNew }));
    expect(askCell()?.textContent).toBe("");
  });

  test("a level that has gone from the depth isn't kept by a lagging queue", () => {
    const queues: LadderQueues = new Map([
      [
        ownOrdersKey(Side.Sell, 101),
        {
          side: Side.Sell,
          price: 101,
          total: 400,
          orders: [{ size: 400, own: false, orderId: "x" }],
        } as unknown as LadderQueue,
      ],
    ]);
    const view = (levels: typeof asks) => (
      <PriceLadderView
        tickSchedule={schedule}
        rowCount={15}
        bids={[{ price: 100, size: 500 }]}
        asks={levels}
        queues={queues}
        defaultShowQueue
      />
    );
    const askCell = () =>
      rowAt(container, 101)?.querySelector("[data-col=ask]");
    const segments = () =>
      askCell()?.querySelectorAll(".tradingPriceLadder-segment").length;
    const { container, rerender } = render(
      view([
        { price: 101, size: 400 },
        { price: 102, size: 300 },
      ]),
    );
    expect(askCell()?.textContent).toBe("400");
    expect(segments()).toBe(1);
    // lifted: the depth says so before the order-by-order book does
    rerender(view([{ price: 102, size: 300 }]));
    expect(askCell()?.textContent).toBe("");
    expect(segments()).toBe(0);
  });

  describe("compact rows", () => {
    const sparseBids = [
      { price: 100, size: 500 },
      { price: 98, size: 300 },
    ];
    const compactView = (props: Record<string, unknown> = {}) => (
      <PriceLadderView
        ric="TEST.L"
        tickSchedule={schedule}
        priceFormat={{ priceDecimals: 2 }}
        bids={sparseBids}
        asks={asks}
        defaultCompact
        {...props}
      />
    );
    const shown = (container: HTMLElement) =>
      [...container.querySelectorAll<HTMLElement>("tbody > tr")].map((row) =>
        row.dataset.price !== undefined
          ? Number(row.dataset.price)
          : (row.textContent ?? ""),
      );

    test("is in the view menu, off by default", async () => {
      const onCompactChange = mock((_: boolean) => undefined);
      const { container } = render(
        compactView({ defaultCompact: false, onCompactChange }),
      );
      expect(container.querySelectorAll("[data-kind=spread]")).toHaveLength(0);
      fireEvent.click(screen.getByRole("button", { name: "View options" }));
      const item = await screen.findByRole("menuitemcheckbox", {
        name: /Compact rows/,
      });
      expect(item.getAttribute("aria-checked")).toBe("false");
      fireEvent.click(item);
      expect(onCompactChange).toHaveBeenCalledWith(true);
      expect(container.querySelector("[data-kind=spread]")).toBeTruthy();
    });

    test("only prices with orders, mine included, with gaps and the spread marked", () => {
      const mine = ownOrder({ price: 97 });
      const { container } = render(
        compactView({
          last: 99,
          ownOrders: new Map([
            [
              ownOrdersKey(Side.Buy, 97),
              { side: Side.Buy, price: 97, quantity: 200, orders: [mine] },
            ],
          ]),
        }),
      );
      expect(shown(container)).toEqual([
        101.5,
        101,
        "spread 2 ticks · mid 100.50",
        100,
        // the last trade was at a price in here
        "▶ 99.003 ticks",
        98,
        "1 tick",
        97,
      ]);
      // the spread row has the mid line
      expect(container.querySelector("[data-mid]")).toBeNull();
    });

    test("a click opens a gap without trading; it closes when the pointer leaves", () => {
      const onTrade = mock((_: unknown) => undefined);
      const { container } = render(
        compactView({
          onTrade,
          defaultTradeMode: "one-click",
          defaultQuantity: 100,
        }),
      );
      const body = container.querySelector("tbody") as HTMLElement;
      fireEvent.pointerEnter(body);
      fireEvent.click(
        container.querySelector("[data-kind=gap] td") as HTMLElement,
      );
      expect(shown(container)).toEqual([
        101.5,
        101,
        "spread 2 ticks · mid 100.50",
        100,
        99.5,
        99,
        98.5,
        98,
      ]);
      expect(rowAt(container, 99)?.dataset.open).toBe("true");
      const bidCell = () =>
        rowAt(container, 99)?.querySelector("[data-col=bid]") as HTMLElement;
      // the second click of a double click on the gap must not trade
      fireEvent.click(bidCell(), { detail: 2 });
      expect(onTrade).not.toHaveBeenCalled();
      fireEvent.click(bidCell(), { detail: 1 });
      expect(onTrade).toHaveBeenCalledWith({
        side: Side.Buy,
        price: 99,
        quantity: 100,
      });
      fireEvent.pointerLeave(body);
      expect(rowAt(container, 99)).toBeNull();
    });

    test("keyboard: moves by row, B on a gap says how, Enter opens it", () => {
      const onTrade = mock((_: unknown) => undefined);
      const { container } = render(
        compactView({
          onTrade,
          defaultTradeMode: "one-click",
          defaultQuantity: 100,
        }),
      );
      const grid = screen.getByRole("grid");
      fireEvent.focus(grid);
      const cursorRow = () =>
        container.querySelector<HTMLElement>("[data-cursor-row]");
      expect(cursorRow()?.dataset.kind).toBe("spread");
      fireEvent.keyDown(grid, { key: "ArrowDown" });
      expect(cursorRow()?.dataset.price).toBe("100");
      fireEvent.keyDown(grid, { key: "ArrowDown" });
      expect(cursorRow()?.dataset.kind).toBe("gap");
      fireEvent.keyDown(grid, { key: "b" });
      expect(onTrade).not.toHaveBeenCalled();
      expect(
        screen.getByText("Open the gap (Enter) to pick a price"),
      ).toBeTruthy();
      fireEvent.keyDown(grid, { key: "Enter" });
      expect(cursorRow()?.dataset.price).toBe("99.5");
      fireEvent.keyDown(grid, { key: "b" });
      expect(onTrade).toHaveBeenCalledWith({
        side: Side.Buy,
        price: 99.5,
        quantity: 100,
      });
      // leaving the gap closes it
      fireEvent.keyDown(grid, { key: "ArrowUp" });
      expect(cursorRow()?.dataset.price).toBe("100");
      expect(rowAt(container, 99.5)).toBeNull();
    });

    test("rows hold still under the pointer, and catch up when it leaves", () => {
      const { container, rerender } = render(compactView());
      const body = container.querySelector("tbody") as HTMLElement;
      const before = shown(container);
      fireEvent.pointerEnter(body);
      const more = [...sparseBids, { price: 99, size: 50 }].sort(
        (a, b) => b.price - a.price,
      );
      rerender(compactView({ bids: more }));
      expect(rowAt(container, 99)).toBeNull();
      expect(shown(container)).toHaveLength(before.length);
      expect(screen.getByText("3 ticks · +1 level")).toBeTruthy();
      fireEvent.pointerLeave(body);
      expect(rowAt(container, 99)).toBeTruthy();
    });

    test("an instrument change replaces the rows even under the pointer", () => {
      const { container, rerender } = render(compactView());
      fireEvent.pointerEnter(container.querySelector("tbody") as HTMLElement);
      rerender(
        compactView({
          ric: "OTHER.L",
          bids: [{ price: 50, size: 1 }],
          asks: [{ price: 50.5, size: 1 }],
        }),
      );
      expect(shown(container)).toEqual([
        50.5,
        "spread 1 tick · mid 50.250",
        50,
      ]);
    });
  });

  test("Delete cancels own orders at the cursor level; M + arrows + Enter amends", () => {
    const onCancelOrders = mock();
    const onAmendOrders = mock();
    const orders = [
      ownOrder({ orderId: "O-1" }),
      ownOrder({ orderId: "O-2", quantity: 100, leavesQty: 100 }),
      ownOrder({ orderId: "O-3", status: OrdStatus.PendingNew }),
    ];
    render(
      <PriceLadderView
        tickSchedule={schedule}
        bids={bids}
        asks={asks}
        rowCount={11}
        ownOrders={ownMap(orders)}
        onCancelOrders={onCancelOrders}
        onAmendOrders={onAmendOrders}
      />,
    );
    expect(cell(99.5, "ownBuy")?.textContent).toBe("500 (3)");
    const g = grid();
    fireEvent.focus(g);
    fireEvent.keyDown(g, { key: "ArrowDown" });
    fireEvent.keyDown(g, { key: "ArrowDown" });
    fireEvent.keyDown(g, { key: "Delete" });
    // pending orders aren't cancellable yet
    expect(onCancelOrders).toHaveBeenCalledWith([orders[0], orders[1]], 99.5);

    fireEvent.keyDown(g, { key: "m" });
    expect(row(99.5)?.dataset.moving).toBe("true");
    fireEvent.keyDown(g, { key: "ArrowDown" });
    expect(row(99)?.dataset.dropTarget).toBe("true");
    expect(
      screen.getByText(/Moving buy orders from 99\.50 to 99\.00/),
    ).toBeTruthy();
    fireEvent.keyDown(g, { key: "Enter" });
    expect(onAmendOrders).toHaveBeenCalledWith([orders[0], orders[1]], 99);
  });

  test("double-click and drag own orders", () => {
    const onCancelOrders = mock();
    const onAmendOrders = mock();
    const order = ownOrder({ side: Side.Sell, price: 101.5 });
    render(
      <PriceLadderView
        tickSchedule={schedule}
        bids={bids}
        asks={asks}
        rowCount={11}
        ownOrders={ownMap([order])}
        onCancelOrders={onCancelOrders}
        onAmendOrders={onAmendOrders}
      />,
    );
    fireEvent.doubleClick(cell(101.5, "ownSell") as HTMLElement);
    expect(onCancelOrders).toHaveBeenCalledWith([order], 101.5);
    fireEvent.pointerDown(cell(101.5, "ownSell") as HTMLElement, {
      button: 0,
    });
    fireEvent.pointerOver(cell(102, "ownSell") as HTMLElement);
    fireEvent.pointerUp(cell(102, "ownSell") as HTMLElement);
    expect(onAmendOrders).toHaveBeenCalledWith([order], 102);
  });

  test("disabled trading shows the reason and ignores trade clicks", () => {
    const onTrade = mock();
    render(
      <PriceLadderView
        tickSchedule={schedule}
        bids={bids}
        asks={asks}
        rowCount={11}
        defaultTradeMode="one-click"
        tradingEnabled={false}
        disabledReason="Trading halted"
        onTrade={onTrade}
      />,
    );
    fireEvent.click(cell(100, "bid") as HTMLElement);
    expect(onTrade).not.toHaveBeenCalled();
    expect(screen.getByText("Trading halted")).toBeTruthy();
  });

  test("shows a prompt without an instrument", () => {
    render(<PriceLadderView />);
    expect(screen.getByText("Select an instrument")).toBeTruthy();
  });
});

describe("PriceLadder (local data)", () => {
  setCurrentUser({ name: "admin", authorizations: [] });
  const testData = createTradingTestData({
    seed: 21,
    exchange: { activeInstruments: 5 },
    oms: { flowRate: 0 },
    manualClock: true,
  });
  testData.advance(2_000);
  const localServer = createTradingLocalServer(testData, "price-ladder-test");
  const book = testData.sim.books[0];
  afterAll(() => testData.dispose());

  const Wrapper = ({ children }: { children: ReactNode }) => (
    <TradingDataProvider mode="local" localServer={localServer}>
      {children}
    </TradingDataProvider>
  );
  /** Let the engines publish while waiting. */
  const tick = () => act(() => testData.advance(100));

  test("trades, cancels and amends through OMS RPCs", async () => {
    const events: PriceLadderOrderEvent[] = [];
    render(
      <PriceLadder
        ric={book.ric}
        account="ACC-US-01"
        rowCount={41}
        defaultTradeMode="one-click"
        defaultQuantity={400}
        defaultAutoCentre={false}
        onOrderEvent={(e) => events.push(e)}
      />,
      { wrapper: Wrapper },
    );
    await waitFor(() => {
      tick();
      expect(grid().querySelector('[data-best-bid="true"]')).toBeTruthy();
    });
    const price = stepTicks(book.topOfBook().bid, book.schedule, -3);
    fireEvent.click(cell(price, "bid") as HTMLElement);
    await waitFor(() => expect(events.map((e) => e.type)).toEqual(["create"]));
    const created = events[0] as Extract<
      PriceLadderOrderEvent,
      { type: "create" }
    >;
    expect(created.request).toMatchObject({
      account: "ACC-US-01",
      ric: book.ric,
      side: "BUY",
      price,
      quantity: 400,
    });
    expect(created.request.clOrdId).toMatch(/^LDR-/);
    await waitFor(() => {
      tick();
      expect(cell(price, "ownBuy")?.textContent).toBe("400");
    });
    const statusLine = () =>
      document.querySelector(".tradingPriceLadder-status")?.textContent ?? "";
    // what was done, not just an order id and a status
    expect(statusLine()).toMatch(
      new RegExp(
        `^Buy 400 ${book.ric.replace(".", "\\.")} at \\S+ (accepted|sent) \\(O-`,
      ),
    );

    // keyboard move one tick down = amendOrder
    const g = grid();
    const target = stepTicks(price, book.schedule, -1);
    fireEvent.focus(g);
    fireEvent.click(cell(price, "ownBuy") as HTMLElement);
    fireEvent.keyDown(g, { key: "m" });
    fireEvent.keyDown(g, { key: "ArrowDown" });
    fireEvent.keyDown(g, { key: "Enter" });
    await waitFor(() => expect(events.at(-1)?.type).toBe("amend"));
    await waitFor(() => {
      tick();
      expect(cell(target, "ownBuy")?.textContent).toBe("400");
      expect(cell(price, "ownBuy")?.textContent).toBe("");
    });
    expect(statusLine()).toMatch(/^Buy 400 \S+ moved to \S+ \(O-/);

    // Delete at the cursor = cancelOrder
    fireEvent.click(cell(target, "ownBuy") as HTMLElement);
    fireEvent.keyDown(g, { key: "Delete" });
    await waitFor(() => expect(events.at(-1)?.type).toBe("cancel"));
    await waitFor(() => {
      tick();
      expect(cell(target, "ownBuy")?.textContent).toBe("");
    });
  });

  test("cancel all and rejected orders surface through callbacks", async () => {
    const events: PriceLadderOrderEvent[] = [];
    const errors: TradingRpcError[] = [];
    render(
      <AuthenticationProvider mode="local" user={{ userName: "admin" } as User}>
        <PriceLadder
          ric={book.ric}
          account="ACC-US-01"
          rowCount={41}
          defaultTradeMode="one-click"
          defaultAutoCentre={false}
          defaultQuantity={1_000_000}
          onOrderEvent={(e) => events.push(e)}
          onError={(e) => errors.push(e)}
        />
      </AuthenticationProvider>,
      { wrapper: Wrapper },
    );
    await waitFor(() => {
      tick();
      expect(grid().querySelector('[data-best-ask="true"]')).toBeTruthy();
    });
    const price = stepTicks(book.topOfBook().ask, book.schedule, 3);
    fireEvent.click(cell(price, "ask") as HTMLElement);
    await waitFor(() => expect(errors).toHaveLength(1));
    expect(errors[0].rpcName).toBe("createOrder");
    expect(errors[0].reason).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain(errors[0].reason);

    const resting = stepTicks(book.topOfBook().bid, book.schedule, -4);
    act(() => {
      testData.rpc("createOrder", {
        account: "ACC-US-01",
        ric: book.ric,
        side: "BUY",
        ordType: "LIMIT",
        quantity: 100,
        price: resting,
        clOrdId: "ladder-test-ca",
      });
    });
    await waitFor(() => {
      tick();
      expect(cell(resting, "ownBuy")?.textContent).toBe("100");
    });
    // someone else's order on the account, and a stop the ladder doesn't
    // show: cancelAll cancels both, so they count
    const other = testData.omsService.engine.createOrder(
      {
        account: "ACC-US-01",
        ric: book.ric,
        side: Side.Buy,
        ordType: OrdType.Stop,
        quantity: 100,
        stopPrice: stepTicks(book.topOfBook().ask, book.schedule, 50),
        timeInForce: TimeInForce.Day,
      },
      { user: "someone-else" },
    );
    expect(other.ok).toBe(true);
    const button = await waitFor(() => {
      tick();
      return screen.getByRole("button", { name: "Cancel all (2)" });
    });
    const cancelled = () => events.some((e) => e.type === "cancelAll");

    fireEvent.click(button);
    const dialog = await waitFor(() => screen.getByRole("dialog"));
    expect(dialog.textContent).toContain(
      `all 2 working orders in ${book.ric} on account ACC-US-01`,
    );
    expect(dialog.textContent).toContain("1 was placed by someone else.");
    expect(dialog.textContent).not.toContain("every instrument");
    fireEvent.click(screen.getByRole("button", { name: "Keep orders" }));
    await waitFor(() =>
      expect(screen.queryAllByRole("dialog")).toHaveLength(0),
    );
    expect(cancelled()).toBe(false);

    fireEvent.click(button);
    fireEvent.click(
      await waitFor(() =>
        screen.getByRole("button", { name: "Cancel 2 orders" }),
      ),
    );
    await waitFor(() => expect(cancelled()).toBe(true));
    const event = events.find((e) => e.type === "cancelAll");
    expect(event?.type === "cancelAll" && event.response.orderIds).toHaveLength(
      2,
    );
  });

  test("is view-only without an account", async () => {
    render(<PriceLadder ric={book.ric} rowCount={21} />, { wrapper: Wrapper });
    await waitFor(() => {
      tick();
      expect(screen.getByText("No account: view only")).toBeTruthy();
    });
  });
});
