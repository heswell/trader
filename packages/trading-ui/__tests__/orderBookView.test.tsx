import { afterAll, afterEach, describe, expect, test } from "bun:test";
import {
  AlgoStrategy,
  isWorkingStatus,
  OrdType,
  Side,
  TimeInForce,
} from "@heswell/trading-schemas";
import {
  createTradingTestData,
  setCurrentUser,
} from "@heswell/trading-test-data";
import { createTradingLocalServer } from "@heswell/trading-test-data/react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  OrderBlotter,
  OrderBookView,
  orderTypeLabel,
  restsAtLimit,
  TradingDataProvider,
  useBookQueue,
  useOrderBook,
} from "../src";

afterEach(cleanup);

/**
 * Exchange config for a test about one order: only its own book. The local
 * defaults list futures and options too, whose books (and their index's
 * constituents') make 39 to simulate on every step, whatever
 * `activeInstruments` says. The book's seeded path is the same either way.
 */
const ONE_BOOK = {
  activeInstruments: 1,
  futures: "",
  options: "",
  timeScale: 10,
};

describe("stop orders in the order book", () => {
  const fmt = (p: number) => p.toFixed(2);
  test("labels: Lmt, Stp, Stp + Lmt, else the type", () => {
    expect(orderTypeLabel({ ordType: OrdType.Limit, price: 99.4 }, fmt)).toBe(
      "Lmt 99.40",
    );
    expect(
      orderTypeLabel({ ordType: OrdType.Stop, stopPrice: 99.5 }, fmt),
    ).toBe("Stp 99.50");
    expect(
      orderTypeLabel(
        { ordType: OrdType.StopLimit, stopPrice: 99.5, price: 99.4 },
        fmt,
      ),
    ).toBe("Stp 99.50 Lmt 99.40");
    expect(orderTypeLabel({ ordType: OrdType.Market }, fmt)).toBe("MARKET");
  });

  test("a STOP_LIMIT rests at its limit only once triggered", () => {
    expect(restsAtLimit({ ordType: OrdType.Limit, triggeredAt: 0 })).toBe(true);
    expect(restsAtLimit({ ordType: OrdType.StopLimit, triggeredAt: 0 })).toBe(
      false,
    );
    expect(
      restsAtLimit({ ordType: OrdType.StopLimit, triggeredAt: 1_700_000 }),
    ).toBe(true);
    expect(
      restsAtLimit({ ordType: OrdType.Stop, triggeredAt: 1_700_000 }),
    ).toBe(false);
    expect(restsAtLimit({ ordType: OrdType.Market })).toBe(false);
  });
});

describe("OrderBookView (local data)", () => {
  setCurrentUser({ name: "admin", authorizations: [] });
  const testData = createTradingTestData({
    seed: 21,
    exchange: { activeInstruments: 5, timeScale: 10 },
    oms: { flowRate: 0 },
    manualClock: true,
  });
  testData.advance(2_000);
  const localServer = createTradingLocalServer(testData, "order-book-test");
  const book = testData.sim.books[0];
  afterAll(() => testData.dispose());

  const Wrapper = ({ children }: { children: ReactNode }) => (
    <TradingDataProvider mode="local" localServer={localServer}>
      {children}
    </TradingDataProvider>
  );
  const tick = () => act(() => testData.advance(100));

  /**
   * A limit buy that stays resting: well below the book (inside the 10%
   * collar). At the best bid it fills within a few ticks, and how many ticks
   * a test takes depends on how busy the machine is.
   */
  const restingBuy = () => {
    const price = Math.floor(book.topOfBook().bid * 0.95);
    const result = testData.omsService.engine.createOrder(
      {
        account: "ACC-US-01",
        ric: book.ric,
        side: Side.Buy,
        ordType: OrdType.Limit,
        quantity: 300,
        price,
        timeInForce: TimeInForce.Day,
      },
      { user: "admin" },
    );
    if (!result.ok) throw Error(`order rejected: ${result.reason}`);
    return { orderId: result.value.orderId, price };
  };

  test("shows the order's level in L2 and its place in the L3 queue", async () => {
    restingBuy(); // another order at the same price, ahead in the queue
    const { orderId } = restingBuy();
    const view = render(<OrderBookView orderId={orderId} />, {
      wrapper: Wrapper,
    });
    await waitFor(() => {
      tick();
      expect(view.container.querySelector("tr[data-own]")).toBeTruthy();
    });
    const path = screen.getByRole("navigation", { name: "Drill path" });
    expect(path.textContent).toContain(orderId);
    expect(path.textContent).toMatch(/L3 · #\d+ of \d+/);

    // L2: the level holding the order is marked and selected
    const own = view.container.querySelector<HTMLElement>(
      ".tradingOrderBookView-level[data-own]",
    );
    expect(own?.getAttribute("aria-pressed")).toBe("true");
    expect(own?.getAttribute("aria-label")).toMatch(/includes this order/);

    // L3: the order is last in the queue (it joined the back) and labelled
    const rows = [
      ...view.container.querySelectorAll(
        ".tradingOrderBookView-queueTable tbody tr",
      ),
    ];
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.at(-1)?.hasAttribute("data-own")).toBe(true);
    expect(rows.at(-1)?.textContent).toMatch(/Yours · /);
    const position = screen.getByText("Position").nextElementSibling;
    expect(position?.textContent).toBe(`#${rows.length} of ${rows.length}`);

    // the resting child order chip shows the same position
    const chip = screen.getByRole("button", { pressed: true, name: /ahead/ });
    expect(chip.textContent).toContain(`#${rows.length} of ${rows.length}`);
  });

  test("clicking another level shows its queue", async () => {
    const { orderId } = restingBuy();
    const view = render(<OrderBookView orderId={orderId} />, {
      wrapper: Wrapper,
    });
    await waitFor(() => {
      tick();
      expect(view.container.querySelector("tr[data-own]")).toBeTruthy();
    });
    // A book update still on its way can render with the click, so the row
    // then shows another price: click again until the book has settled.
    await waitFor(() => {
      const ask = screen.getAllByRole("button", {
        name: /^Ask .*Show queue$/,
      })[0];
      fireEvent.click(ask);
      expect(ask.getAttribute("aria-pressed")).toBe("true");
    });
    expect(
      screen.getByRole("region", { name: /^Level 3 · Queue at Ask / }),
    ).toBeTruthy();
    expect(
      screen.getByText("This order has nothing resting at this level"),
    ).toBeTruthy();
  });

  test("each side keeps its row count however many levels the book has", async () => {
    const { orderId } = restingBuy();
    const view = render(<OrderBookView levels={8} orderId={orderId} />, {
      wrapper: Wrapper,
    });
    await waitFor(() => {
      tick();
      expect(view.container.querySelector("tr[data-own]")).toBeTruthy();
    });
    const count = (selector: string) =>
      view.container.querySelectorAll(selector).length;
    for (let i = 0; i < 20; i++) {
      tick();
      const asks = count('.tradingOrderBookView-level[data-side="SELL"]');
      const bids = count('.tradingOrderBookView-level[data-side="BUY"]');
      expect(asks).toBeLessThan(8); // the test book is thinner than 8 levels
      expect(count(".tradingOrderBookView-level")).toBe(16);
      expect(count(".tradingOrderBookView-level-empty")).toBe(16 - asks - bids);
    }
  });

  test("Reset level returns from a picked level to the order's level", async () => {
    const { orderId } = restingBuy();
    const view = render(<OrderBookView orderId={orderId} />, {
      wrapper: Wrapper,
    });
    await waitFor(() => {
      tick();
      expect(view.container.querySelector("tr[data-own]")).toBeTruthy();
    });
    const reset = () =>
      view.container.querySelector<HTMLButtonElement>(
        ".tradingOrderBookView-reset",
      );
    // the default level: nothing to reset
    expect(reset()?.hidden).toBe(true);

    fireEvent.click(
      screen.getAllByRole("button", { name: /^Ask .*Show queue$/ })[0],
    );
    expect(
      screen.getByRole("region", { name: /^Level 3 · Queue at Ask / }),
    ).toBeTruthy();
    expect(reset()?.hidden).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Reset level" }));
    expect(
      screen.getByRole("region", { name: /^Level 3 · Queue at Bid / }),
    ).toBeTruthy();
    // the order still rests, so its row is back with the level
    expect(view.container.querySelector("tr[data-own]")).toBeTruthy();
    expect(reset()?.hidden).toBe(true);
  });

  test("without an order it asks for one", () => {
    render(<OrderBookView />, { wrapper: Wrapper });
    expect(screen.getByText("Select an order to see its book")).toBeTruthy();
  });

  test("the blotter's Order book button opens the panel (a dialog outside a shell)", async () => {
    render(<OrderBlotter />, { wrapper: Wrapper });
    fireEvent.click(screen.getByRole("button", { name: "Show order book" }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    expect(screen.getByRole("dialog").textContent).toContain(
      "Select an order to see its book",
    );
  });
});

describe("OrderBookView with a long-running algo order", () => {
  test("shows the live slices of an order with hundreds of finished children", async () => {
    setCurrentUser({ name: "admin", authorizations: [] });
    const testData = createTradingTestData({
      seed: 21,
      exchange: ONE_BOOK,
      oms: { flowRate: 0 },
      manualClock: true,
    });
    try {
      testData.advance(5_000);
      const engine = testData.omsService.engine;
      const result = engine.createOrder(
        {
          account: "ACC-US-01",
          ric: testData.sim.books[0].ric,
          side: Side.Buy,
          ordType: OrdType.Market,
          quantity: 4_000,
          timeInForce: TimeInForce.Day,
          strategy: AlgoStrategy.Vwap,
          durationMins: 30,
        },
        { user: "admin" },
      );
      if (!result.ok) throw Error(`order rejected: ${result.text}`);
      const { orderId } = result.value;
      // the VWAP re-places its slices several times a second
      testData.advance(5 * 60_000);
      const children = () =>
        [...engine.children.values()].filter(
          (c) => c.parentOrderId === orderId,
        );
      expect(children().length).toBeGreaterThan(500);

      const localServer = createTradingLocalServer(testData, "order-book-algo");
      const view = render(<OrderBookView orderId={orderId} />, {
        wrapper: ({ children }: { children: ReactNode }) => (
          <TradingDataProvider mode="local" localServer={localServer}>
            {children}
          </TradingDataProvider>
        ),
      });
      await waitFor(() => {
        act(() => testData.advance(100));
        expect(
          view.container.querySelector(".tradingOrderBookView-level"),
        ).toBeTruthy();
      });
      let resting = 0;
      let shown = 0;
      for (let i = 0; i < 40; i++) {
        await act(async () => {
          testData.advance(250);
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
        const live = children().some(
          (c) => isWorkingStatus(c.state.status) && c.exchangeOrderId,
        );
        if (!live) continue;
        resting++;
        if (view.container.querySelector(".tradingOrderBookView-chip")) shown++;
      }
      expect(resting).toBeGreaterThan(0);
      expect(shown).toBe(resting);
    } finally {
      testData.dispose();
    }
  }, 60_000);
});

describe("OrderBookView queue activity (local data, bookEvents on)", () => {
  setCurrentUser({ name: "admin", authorizations: [] });
  const testData = createTradingTestData({
    seed: 21,
    exchange: { ...ONE_BOOK, bookEvents: 1 },
    oms: { flowRate: 0 },
    manualClock: true,
  });
  testData.advance(2_000);
  const localServer = createTradingLocalServer(testData, "order-book-events");
  const book = testData.sim.books[0];
  afterAll(() => testData.dispose());

  const Wrapper = ({ children }: { children: ReactNode }) => (
    <TradingDataProvider mode="local" localServer={localServer}>
      {children}
    </TradingDataProvider>
  );
  /** One market step, then time for its updates to arrive and render. */
  const step = () =>
    act(async () => {
      testData.advance(100);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  /**
   * Step until `check` passes. Bounded by steps, not by time as waitFor is:
   * a busy machine takes longer over a step, but needs no more of them.
   */
  const stepUntil = async (check: () => void, maxSteps = 50) => {
    for (let i = 1; ; i++) {
      await step();
      try {
        check();
        return;
      } catch (error) {
        if (i === maxSteps) throw error;
      }
    }
  };

  const engine = testData.omsService.engine;
  const createOrder = (side: Side, quantity: number, price: number) => {
    const result = engine.createOrder(
      {
        account: "ACC-US-01",
        ric: book.ric,
        side,
        ordType: OrdType.Limit,
        quantity,
        price,
        timeInForce: TimeInForce.Day,
      },
      { user: "admin" },
    );
    if (!result.ok) throw Error(`order rejected: ${result.reason}`);
    return result.value;
  };
  const cancelOrder = (orderId: string) => {
    const result = engine.cancelOrder({ orderId }, { user: "admin" });
    if (!result.ok) throw Error(`cancel rejected: ${result.reason}`);
  };
  /**
   * A price where a buy stays resting: well below the book (inside the 10%
   * collar). At the best bid it fills after some number of market steps.
   */
  const restingPrice = () => Math.floor(book.topOfBook().bid * 0.95);

  test("a working child shows fills and cancels ahead of it", async () => {
    // The orders ahead are the test's own, so it decides when they go. The
    // bots' orders ahead at the best bid can all go before the view starts
    // counting, and then the followed order fills and leaves the view.
    const price = restingPrice();
    const first = createOrder(Side.Buy, 500, price);
    const second = createOrder(Side.Buy, 700, price);
    const third = createOrder(Side.Buy, 50_000, price);
    const { orderId } = createOrder(Side.Buy, 300, price);
    const view = render(<OrderBookView orderId={orderId} />, {
      wrapper: Wrapper,
    });
    const activity = () =>
      view.container.querySelector(".tradingOrderBookView-activity")
        ?.textContent ?? "";
    // the tape opens once the marker gives it a start seq
    await stepUntil(() =>
      expect(activity()).toBe("0 filled · 0 cancelled ahead"),
    );
    cancelOrder(first.orderId);
    await stepUntil(() =>
      expect(activity()).toBe("0 filled · 500 cancelled ahead"),
    );

    // the tape's start seq moves on every second (re-opening its viewport)
    // without a resync, which would mark the counts "≥"
    const until = Date.now() + 2_500;
    while (Date.now() < until) {
      await step();
      expect(activity()).toBe("0 filled · 500 cancelled ahead");
    }
    cancelOrder(second.orderId);
    await stepUntil(() =>
      expect(activity()).toBe("0 filled · 1,200 cancelled ahead"),
    );

    // sell through every better bid and 400 into the queue. The rest of the
    // third order keeps the followed one from filling.
    const better = book.book
      .snapshot()
      .bids.filter((level) => level.price > price)
      .flatMap((level) => level.orders)
      .reduce((sum, order) => sum + order.size, 0);
    const maxQuantity = 50_000; // the account's order limit
    for (let left = better + 400; left > 0; left -= maxQuantity) {
      createOrder(Side.Sell, Math.min(left, maxQuantity), price);
    }
    await stepUntil(() => {
      // the bots may sell into it too
      const cumQty = engine.parents.get(third.orderId)?.state.cumQty ?? 0;
      expect(cumQty).toBeGreaterThanOrEqual(400);
      expect(activity()).toBe(
        `${cumQty.toLocaleString("en-US")} filled · 1,200 cancelled ahead`,
      );
    });
  }, 30_000);

  test("the tape is read only while a child order rests", async () => {
    const { orderId } = createOrder(Side.Buy, 100, restingPrice());
    const hook = renderHook(() => useOrderBook(orderId, { eventLingerMs: 0 }), {
      wrapper: Wrapper,
    });
    await stepUntil(() => {
      expect(hook.result.current.ownOrderIds.size).toBe(1);
      expect(hook.result.current.l3Source).toBe("events");
    });
    cancelOrder(orderId);
    await stepUntil(() => {
      expect(hook.result.current.ownOrderIds.size).toBe(0);
      expect(hook.result.current.l3Source).toBe("snapshot");
    });
  });

  test("a book larger than maxOrders is truncated by the marker's count", async () => {
    const full = renderHook(() => useBookQueue(book.ric, { events: true }), {
      wrapper: Wrapper,
    });
    const cut = renderHook(
      () => useBookQueue(book.ric, { events: true, maxOrders: 5 }),
      { wrapper: Wrapper },
    );
    await stepUntil(() => {
      const { orderCount, restingOrders, truncated } = full.result.current;
      expect(restingOrders).toBeGreaterThan(5);
      expect(orderCount).toBe(restingOrders);
      expect(truncated).toBe(false);
      expect(cut.result.current.restingOrders).toBe(restingOrders);
    });
    const { orderCount, truncated, source } = cut.result.current;
    expect(truncated).toBe(true);
    expect(orderCount).toBeLessThanOrEqual(5);
    // a partial snapshot never matches its marker: no tape
    expect(source).toBe("snapshot");
  });
});
