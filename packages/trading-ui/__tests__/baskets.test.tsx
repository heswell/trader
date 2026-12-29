import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { BasketCheckState, BasketStatus, Side } from "@heswell/trading-schemas";
import {
  createTradingTestData,
  ManualClock,
  setCurrentUser,
} from "@heswell/trading-test-data";
import { createTradingLocalServer } from "@heswell/trading-test-data/react";
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  type Basket,
  type BasketLine,
  Baskets,
  basketSections,
  basketSummary,
  basketTotals,
  formatBps,
  lineCheckLabel,
  lineCounts,
  lineStatusLabel,
  parseNotional,
  parseWeight,
  OrderBlotter,
  sendDuration,
  sentLines,
  sentSummary,
  slippageCostUsd,
  sortBasketLines,
  TradingDataProvider,
} from "../src";

afterEach(cleanup);

const line = (over: Partial<BasketLine>): BasketLine => ({
  key: `B|${over.ric ?? "X.L"}`,
  basketId: "B",
  ric: "X.L",
  indexWeightPct: 1,
  weightPct: 1,
  leftOut: false,
  added: false,
  edited: false,
  quantity: 100,
  price: 10,
  valueUsd: 1_000,
  lotSize: 1,
  strategy: "",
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
  slippageBps: 0,
  text: "",
  ...over,
});

const basket = (over: Partial<Basket>): Basket =>
  ({
    basketId: "B",
    name: "UK 100 buy",
    side: Side.Buy,
    notional: 10_000_000,
    status: BasketStatus.Draft,
    lineCount: 97,
    leftOutCount: 0,
    lastUpdate: 0,
    sentAt: 0,
    ...over,
  }) as Basket;

describe("basket model", () => {
  test("lines over a limit first, then near one, then by index weight", () => {
    const sorted = sortBasketLines([
      line({ ric: "A.L", indexWeightPct: 5 }),
      line({
        ric: "B.L",
        indexWeightPct: 1,
        checkState: BasketCheckState.Blocked,
      }),
      line({ ric: "C.L", indexWeightPct: 4, weightPct: 9, edited: true }),
      line({
        ric: "D.L",
        indexWeightPct: 2,
        checkState: BasketCheckState.Warning,
      }),
      line({ ric: "E.L", indexWeightPct: 0, added: true, weightPct: 3 }),
    ]);
    // an edited weight (C.L) keeps its place: order follows the index weight
    expect(sorted.map((l) => l.ric)).toEqual([
      "B.L",
      "D.L",
      "A.L",
      "C.L",
      "E.L",
    ]);
  });

  test("the Check column", () => {
    expect(
      lineCheckLabel(
        line({
          checkState: BasketCheckState.Blocked,
          maxQty: 100_000,
          checkText: "Order quantity 109,146 over 100,000",
        }),
      ),
    ).toEqual({
      label: "Over limit of 100,000",
      tone: "error",
      title: "Order quantity 109,146 over 100,000",
    });
    expect(
      lineCheckLabel(
        line({ checkState: BasketCheckState.Blocked, maxQty: 5 }),
        {
          compact: true,
        },
      ).label,
    ).toBe("Over limit");
    expect(
      lineCheckLabel(
        line({
          checkState: BasketCheckState.Warning,
          checkText: "VOD.L is halted: rejected when sent",
        }),
      ).label,
    ).toBe("Halted");
    expect(lineCheckLabel(line({ capQty: 50_000 })).label).toBe(
      "Cut to 50,000",
    );
    expect(lineCheckLabel(line({ leftOut: true })).label).toBe("Left out");
    expect(
      lineCheckLabel(line({ checkState: BasketCheckState.Ok })).label,
    ).toBe("OK");
    expect(lineCheckLabel(line({})).label).toBe("–");
  });

  test("totals leave out what is left out", () => {
    const totals = basketTotals({ notional: 10_000 }, [
      line({
        valueUsd: 4_000,
        weightPct: 40,
        checkState: BasketCheckState.Blocked,
      }),
      line({
        valueUsd: 5_900,
        weightPct: 60,
        checkState: BasketCheckState.Warning,
      }),
      line({ valueUsd: 2_000, weightPct: 20, leftOut: true }),
    ]);
    expect(totals).toEqual({
      names: 2,
      over: 1,
      near: 1,
      weightPct: 100,
      valueUsd: 9_900,
      cashUsd: 100,
    });
  });

  test("input and labels", () => {
    expect(parseNotional("10m")).toBe(10_000_000);
    expect(parseNotional("750k")).toBe(750_000);
    expect(parseNotional("2,500,000")).toBe(2_500_000);
    expect(parseWeight("4.25%")).toBe(4.25);
    expect(parseWeight("101")).toBeNaN();
    expect(parseWeight("x")).toBeNaN();
    expect(sendDuration(97)).toBe("about 2 seconds");
    expect(sendDuration(10)).toBe("about a second");
    expect(basketSummary(basket({ leftOutCount: 1 }))).toBe(
      "Buy · 96 names · 10.0m USD",
    );
    const sections = basketSections([
      basket({ basketId: "1", status: BasketStatus.Done, lastUpdate: 3 }),
      basket({ basketId: "2", status: BasketStatus.Working, lastUpdate: 2 }),
      basket({ basketId: "3", status: BasketStatus.Sending, lastUpdate: 4 }),
      basket({ basketId: "4", lastUpdate: 1 }),
    ]);
    expect(sections.drafts.map((b) => b.basketId)).toEqual(["4"]);
    expect(sections.working.map((b) => b.basketId)).toEqual(["3", "2"]);
    expect(sections.done.map((b) => b.basketId)).toEqual(["1"]);
  });
});

describe("a sent basket", () => {
  test("rejected lines first, then by weight; lines left out before sending are not listed", () => {
    const sent = sentLines([
      line({
        ric: "A.L",
        weightPct: 5,
        attempt: 1,
        lineStatus: "PARTIALLY_FILLED",
      }),
      line({ ric: "B.L", weightPct: 1, attempt: 1, lineStatus: "REJECTED" }),
      line({ ric: "C.L", weightPct: 9, leftOut: true, lineStatus: "NOT_SENT" }),
      line({ ric: "D.L", weightPct: 3, attempt: 1, lineStatus: "FILLED" }),
    ]);
    expect(sent.map((l) => l.ric)).toEqual(["B.L", "A.L", "D.L"]);
    expect(lineCounts(sent)).toEqual({
      all: 3,
      working: 1,
      filled: 1,
      rejected: 1,
    });
  });

  test("statuses, slippage and the sent line", () => {
    expect(
      lineStatusLabel({
        lineStatus: "REJECTED",
        leftOut: false,
        text: "INSTRUMENT_HALTED: TSCO.L is halted",
      }),
    ).toBe("Rejected: halted");
    expect(
      lineStatusLabel({ lineStatus: "REJECTED", leftOut: true, text: "" }),
    ).toBe("Left out");
    expect(
      lineStatusLabel({ lineStatus: "PENDING", leftOut: false, text: "" }),
    ).toBe("Waiting to send");
    expect(
      lineStatusLabel({ lineStatus: "FILLED", leftOut: false, text: "" }),
    ).toBeUndefined();
    expect(formatBps(1.94)).toBe("+1.9");
    expect(formatBps(-3.7)).toBe("−3.7");
    expect(
      slippageCostUsd({ filledValueUsd: 4_690_000, slippageBps: 1.9 }),
    ).toBeCloseTo(891.1);
    expect(
      sentSummary({
        account: "ACC-EU-01",
        strategy: "VWAP",
        endTime: "16:30",
        sentAt: 0,
        sentBy: "carol",
      }),
    ).toBe("ACC-EU-01 · VWAP until 16:30");
  });
});

describe("Baskets (local data)", () => {
  setCurrentUser({ name: "admin", authorizations: [] });
  // 10:00 on a trading day, the session open: VWAP runs to the 16:30 close
  const testData = createTradingTestData({
    seed: 7,
    exchange: {
      activeInstruments: 5,
      // live books for every UK 100 name, as on the servers
      basketBooks: "UK100",
      sessionOpen: "08:00",
      sessionClose: "16:30",
    },
    oms: { flowRate: 0 },
    manualClock: new ManualClock(Date.UTC(2026, 11, 15, 10)),
  });
  testData.advance(1_000);
  const localServer = createTradingLocalServer(testData, "baskets-test");
  afterAll(() => testData.dispose());
  // 97 rows a render: the default 1 s wait is too short on a busy machine
  beforeAll(() => configure({ asyncUtilTimeout: 5_000 }));
  afterAll(() => configure({ asyncUtilTimeout: 1_000 }));

  const Wrapper = ({ children }: { children: ReactNode }) => (
    <TradingDataProvider mode="local" localServer={localServer}>
      {children}
    </TradingDataProvider>
  );
  const tick = (ms = 100) => act(() => testData.advance(ms));

  test("New basket, a weight edited, a name left out, then F9 and F9 sends it", async () => {
    const view = render(<Baskets />, { wrapper: Wrapper });
    expect((await screen.findAllByText(/No baskets yet/)).length).toBe(2);

    // New basket: UK 100, 2m by shorthand, Enter creates
    fireEvent.click(screen.getAllByRole("button", { name: "New basket" })[0]);
    const dialog = await screen.findByRole("dialog", { name: "New basket" });
    await waitFor(() =>
      expect(
        within(dialog).getByRole("radio", { name: /UK 100/ }),
      ).toBeTruthy(),
    );
    fireEvent.click(within(dialog).getByRole("radio", { name: /UK 100/ }));
    const notional = within(dialog).getByLabelText("Notional, USD");
    fireEvent.change(notional, { target: { value: "2m" } });
    expect(within(dialog).getByText("2,000,000 USD")).toBeTruthy();
    fireEvent.keyDown(notional, { key: "Enter" });

    // the draft: selected, its lines sized
    await waitFor(() => {
      tick();
      expect(screen.getByRole("button", { name: /UK 100 buy/ })).toBeTruthy();
      expect(screen.getAllByLabelText(/^Weight of /).length).toBeGreaterThan(
        50,
      );
    });

    // a weight typed and committed with Enter: marked edited, others unmoved
    const weights = screen.getAllByLabelText(
      /^Weight of /,
    ) as HTMLInputElement[];
    const first = weights[0];
    const ric = first.getAttribute("data-ric") as string;
    const secondBefore = weights[1].value;
    fireEvent.focus(first);
    fireEvent.change(first, { target: { value: "1.5" } });
    fireEvent.keyDown(first, { key: "Enter" });
    await waitFor(() => {
      tick();
      const cell = screen.getByLabelText(`Weight of ${ric}, %`).closest("td");
      expect(cell?.hasAttribute("data-edited")).toBe(true);
      expect(
        (screen.getByLabelText(`Weight of ${ric}, %`) as HTMLInputElement)
          .value,
      ).toBe("1.50");
    });
    expect(
      (screen.getAllByLabelText(/^Weight of /)[1] as HTMLInputElement).value,
    ).toBe(secondBefore);
    expect(screen.getByText(/Weights add up to/)).toBeTruthy();

    // Esc reverts typing
    const again = screen.getByLabelText(
      `Weight of ${ric}, %`,
    ) as HTMLInputElement;
    fireEvent.change(again, { target: { value: "9" } });
    fireEvent.keyDown(again, { key: "Escape" });
    expect(again.value).toBe("1.50");

    // Delete leaves a name out
    const other = screen.getAllByLabelText(
      /^Weight of /,
    )[1] as HTMLInputElement;
    const otherRic = other.getAttribute("data-ric") as string;
    fireEvent.keyDown(other, { key: "Delete" });
    await waitFor(() => {
      tick();
      const row = screen.getByRole("row", { name: otherRic });
      expect(row.hasAttribute("data-left-out")).toBe(true);
      expect(within(row).getByText(/Left out/)).toBeTruthy();
    });

    // keep the rest as cash
    fireEvent.click(screen.getByRole("button", { name: "Keep as cash" }));
    expect(screen.queryByText(/Weights add up to/)).toBeNull();

    // F9: Check and send, focus on Keep editing; F9 again sends
    fireEvent.keyDown(screen.getByLabelText(`Weight of ${ric}, %`), {
      key: "F9",
    });
    const check = await screen.findByRole("dialog", {
      name: /^Buy UK 100 buy\?/,
    });
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("Keep editing"),
    );
    const sendButton = await waitFor(() => {
      tick();
      const button = within(check).getByRole("button", {
        name: /^Send \d+ orders$/,
      }) as HTMLButtonElement;
      expect(button.disabled).toBe(false);
      return button;
    });
    const orders = Number(/\d+/.exec(sendButton.textContent ?? "")?.[0]);
    expect(orders).toBeGreaterThan(50);
    fireEvent.keyDown(document.activeElement as Element, { key: "F9" });

    // the send is answered (the dialog closes), then the orders go out.
    // Waited for in act, not waitFor: waitFor's MutationObserver, while the
    // grid is replaced by the sent basket, crashes bun 1.3 under happy-dom.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByRole("dialog")).toBeNull();
    tick(500);
    expect(screen.getByRole("region", { name: "Working" })).toBeTruthy();
    const [sent] = testData.omsService.baskets.exportState().baskets;
    expect(sent.status).not.toBe(BasketStatus.Draft);
    expect(sent.lines.filter((l) => l.leftOut)).toHaveLength(1);
    view.unmount();
  }, 20_000);

  test("the panel: one basket picked from a list, fewer columns, Open in Baskets", async () => {
    const created = testData.omsService.baskets.create(
      { name: "admin", authorizations: [] },
      { definitionId: "UK100", side: Side.Sell, notional: 1_000_000 },
    );
    if (!created.ok) throw Error(created.text);
    tick();
    const opened: string[] = [];
    render(<Baskets onOpenPage={(id) => opened.push(id)} panel />, {
      wrapper: Wrapper,
    });
    // the draft is shown first; the sent basket is in the picker
    const picker = await screen.findByRole("combobox", { name: "Basket" });
    await waitFor(() => {
      tick();
      expect(picker.textContent).toContain("UK 100 · Draft");
      expect(screen.getAllByLabelText(/^Weight of /).length).toBeGreaterThan(
        50,
      );
    });
    const headers = screen
      .getAllByRole("columnheader")
      .map((h) => h.textContent);
    expect(headers).toEqual([
      "RIC",
      "Weight %",
      "Quantity",
      "Value USD",
      "Check",
    ]);
    expect(screen.queryByLabelText("Notional, USD")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open in Baskets" }));
    expect(opened).toEqual([created.value.basketId]);
  });
  test("a working basket: rejected first, Leave out, Show in Orders, Cancel the rest", async () => {
    const admin = { name: "admin", authorizations: [] };
    const created = testData.omsService.baskets.create(admin, {
      definitionId: "UK100",
      side: Side.Buy,
      notional: 2_000_000,
      name: "Working test",
    });
    if (!created.ok) throw Error(created.text);
    const { basketId } = created.value;
    // the largest line is halted before it is sent: a warning, so confirmed
    const [halted] = testData.omsService.baskets
      .get(basketId)
      ?.lines.filter((l) => l.quantity > 0)
      .sort((a, b) => b.weightPct - a.weightPct)
      .map((l) => l.ric) ?? [""];
    testData.sim.haltInstrument(halted);
    const sent = testData.omsService.baskets.send(admin, {
      basketId,
      confirmed: true,
    });
    if (!sent.ok) throw Error(sent.text);
    tick(3_000);

    const shown: string[] = [];
    render(
      <Baskets
        defaultBasketId={basketId}
        onShowInOrders={(id, name) => shown.push(`${id} ${name}`)}
      />,
      { wrapper: Wrapper },
    );
    const table = await screen.findByRole("table", { name: "Basket orders" });
    await waitFor(() => {
      tick();
      const [first] = within(table).getAllByRole("row").slice(1);
      expect(first.getAttribute("aria-label")).toBe(halted);
      expect(first.textContent).toContain("Rejected: halted");
      expect(screen.getByRole("radio", { name: "Rejected 1" })).toBeTruthy();
    });
    expect(
      screen.getByText(/· VWAP to the close · sent \d\d:\d\d by admin$/),
    ).toBeTruthy();

    // Leave out: no longer rejected, and no longer part of the progress
    fireEvent.click(
      screen.getByRole("button", { name: `Leave out ${halted}` }),
    );
    await waitFor(() => {
      tick();
      expect(screen.getByRole("radio", { name: "Rejected 0" })).toBeTruthy();
    });
    expect(
      within(table).getByRole("row", { name: halted }).textContent,
    ).toContain("Left out");

    fireEvent.click(screen.getByRole("button", { name: "Show in Orders" }));
    expect(shown).toEqual([`${basketId} Working test`]);

    // Cancel the rest asks first, as Cancel all does
    fireEvent.click(screen.getByRole("button", { name: "Cancel the rest" }));
    const prompt = await screen.findByRole("dialog", {
      name: /Cancel the rest of Working test\?/,
    });
    fireEvent.click(
      within(prompt).getByRole("button", { name: "Cancel the rest" }),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    tick(1_000);
    expect(testData.omsService.baskets.get(basketId)?.status).toBe(
      BasketStatus.Cancelled,
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Cancel the rest" }),
      ).toBeNull(),
    );
    // 97 rows re-render on every tick: slower than bun's 5 s default
  }, 20_000);

  test("Delete asks first; a sent basket has it only once finished", async () => {
    const admin = { name: "admin", authorizations: [] };
    const make = (name: string) => {
      const created = testData.omsService.baskets.create(admin, {
        definitionId: "UK100",
        side: Side.Buy,
        notional: 1_000_000,
        name,
      });
      if (!created.ok) throw Error(created.text);
      return created.value.basketId;
    };
    const kept = make("Kept draft");
    const doomed = make("Doomed draft");
    tick();
    const settle = () =>
      act(() => new Promise((resolve) => setTimeout(resolve, 80)));
    render(<Baskets defaultBasketId={doomed} />, { wrapper: Wrapper });
    const ask = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
      const prompt = await screen.findByRole("dialog", {
        name: /Delete Doomed draft\?/,
      });
      expect(prompt.textContent).toContain("Nothing has been sent");
      return within(prompt);
    };
    await waitFor(() => {
      tick();
      expect(screen.getByDisplayValue("Doomed draft")).toBeTruthy();
    });

    // the safe button has the focus, and keeps it
    const first = await ask();
    await settle();
    const keep = first.getByRole("button", { name: "Keep basket" });
    expect(document.activeElement).toBe(keep);
    fireEvent.click(keep);
    expect(testData.omsService.baskets.get(doomed)).toBeDefined();

    const second = await ask();
    fireEvent.click(second.getByRole("button", { name: "Delete basket" }));
    await settle();
    tick();
    await settle();
    expect(testData.omsService.baskets.get(doomed)).toBeUndefined();
    expect(testData.omsService.baskets.get(kept)).toBeDefined();
    expect(screen.queryByText("Doomed draft")).toBeNull();
    // the keyboard stays in the list, on the basket now shown
    const focused = document.activeElement;
    expect(focused?.getAttribute("data-basket-id")).toBeTruthy();
    expect(focused?.getAttribute("aria-pressed")).toBe("true");

    // working: no Delete. Finished: Delete
    const sent = testData.omsService.baskets.send(admin, {
      basketId: kept,
      confirmed: true,
    });
    if (!sent.ok) throw Error(sent.text);
    cleanup();
    render(<Baskets defaultBasketId={kept} />, { wrapper: Wrapper });
    await screen.findByRole("button", { name: "Cancel the rest" });
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    testData.omsService.baskets.cancel(admin, kept);
    tick(1_000);
    await settle();
    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
  }, 20_000);

  test("the panel's working layout: four columns, Show in Orders in the footer", async () => {
    const [basket] = testData.omsService.baskets
      .exportState()
      .baskets.filter((b) => b.name === "Working test");
    const shown: string[] = [];
    render(
      <Baskets
        defaultBasketId={basket.basketId}
        onShowInOrders={(id) => shown.push(id)}
        panel
        persistKey="working-panel"
      />,
      { wrapper: Wrapper },
    );
    const picker = await screen.findByRole("combobox", { name: "Basket" });
    await waitFor(() => {
      tick();
      expect(picker.textContent).toContain("Working test · Cancelled");
    });
    expect(
      screen.getAllByRole("columnheader").map((h) => h.textContent),
    ).toEqual(["RIC", "Status", "Filled", "Slip bps"]);
    expect(screen.getByText("Rejected")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show in Orders" }));
    expect(shown).toEqual([basket.basketId]);
  }, 20_000);

  test("Orders shows one basket's orders with Show in Orders' basketId", async () => {
    const [basket] = testData.omsService.baskets
      .exportState()
      .baskets.filter((b) => b.name === "Working test");
    const orders = basket.lines.filter((l) => l.orderId);
    expect(orders.length).toBeGreaterThan(50);
    const cleared: boolean[] = [];
    render(
      <OrderBlotter
        basketId={basket.basketId}
        basketLabel="Working test"
        defaultTab="all"
        onBasketClear={() => cleared.push(true)}
        showChildOrders={false}
      />,
      { wrapper: Wrapper },
    );
    await waitFor(() => {
      tick();
      expect(screen.getByText(`${orders.length} orders`)).toBeTruthy();
    });
    expect(screen.getByText("Working test").closest("span")?.textContent).toBe(
      "Basket Working test",
    );
    fireEvent.click(screen.getByRole("button", { name: "Show every order" }));
    expect(cleared).toEqual([true]);
  }, 20_000);
});
