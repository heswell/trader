import { describe, expect, test } from "bun:test";
import { createExchangeSimulator, ManualClock } from "@heswell/exchange-sim";
import {
  AlgoStrategy,
  BasketCheckState,
  BasketLineStatus,
  BasketStatus,
  OrdStatus,
  RejectReason,
  Side,
} from "@heswell/trading-schemas";
import { handleBasketRpc } from "../src/baskets/basketRpc";
import {
  BASKET_SEND_BURST,
  type BasketState,
} from "../src/baskets/BasketService";
import { createOms } from "../src/engine/OmsService";
import { TradingRole } from "../src/permissions/access";

const NOW = Date.UTC(2026, 11, 15, 10);
const ACCOUNT = "ACC-US-01";
const alice = { name: "alice", authorizations: [TradingRole.Execute] };
const bob = { name: "bob", authorizations: [TradingRole.Execute] };
const sam = {
  name: "sam",
  authorizations: [TradingRole.Supervisor, TradingRole.Execute],
};

/** UK 100 books with market makers quoting, the OMS with no flow. */
const setup = (session = true) => {
  const clock = new ManualClock(NOW);
  const sim = createExchangeSimulator({
    clock: clock.now,
    config: {
      activeInstruments: 2,
      takerRate: 0,
      basketBooks: "UK100",
      // VWAP runs to the close
      ...(session ? { sessionOpen: "08:00", sessionClose: "16:30" } : {}),
    },
  });
  const oms = createOms(sim.gateway, {
    clock: clock.now,
    config: { flowRate: 0, clientBots: "" },
    rics: [],
    log: () => {},
    basketDefinitions: () => sim.basketDefinitions,
  });
  /** Let the market makers quote, stepping the baskets as the timer would. */
  const run = (ms: number) => {
    for (let t = 0; t < ms; t += 100) {
      clock.advance(100);
      sim.step();
      oms.baskets.step();
    }
  };
  run(5_000);
  return { clock, sim, oms, run };
};

type Oms = ReturnType<typeof createOms>;

const data = <T = { basketId: string }>(result: { type: string }) => {
  if (result.type !== "SUCCESS_RESULT") throw Error(JSON.stringify(result));
  return (result as unknown as { data: T }).data;
};

const create = (oms: Oms, params: Record<string, unknown> = {}) =>
  data(
    handleBasketRpc(
      oms,
      "createBasket",
      { definitionId: "UK100", side: Side.Buy, notional: 2_000_000, ...params },
      alice,
    ),
  ).basketId;

const basketOrders = (oms: Oms, basketId: string) =>
  [...oms.engine.parents.values()].filter((o) => o.basketId === basketId);

describe("basket check", () => {
  test("a basket within its limits checks OK and is sent as one order per line", () => {
    const { oms } = setup();
    const id = create(oms);
    const check = data(
      handleBasketRpc(oms, "checkBasket", { basketId: id }, alice),
    );
    expect(check).toMatchObject({ state: BasketCheckState.Ok, messages: [] });
    expect(oms.baskets.get(id)?.checkState).toBe(BasketCheckState.Ok);
    expect(basketOrders(oms, id)).toHaveLength(0);
  });

  test("over a gross limit: refused before the first order, though each line fits", () => {
    const { oms } = setup();
    // every line is well under 1m; the basket adds 2m to the account's gross
    oms.addLimits(`${ACCOUNT}:GROSS_POSITION_NOTIONAL=1500000`);
    const id = create(oms);
    const check = data<{ state: string; messages: string[] }>(
      handleBasketRpc(oms, "checkBasket", { basketId: id }, alice),
    );
    expect(check.state).toBe(BasketCheckState.Blocked);
    expect(check.messages.join()).toContain(
      `Gross position notional of ${ACCOUNT}`,
    );
    expect(
      handleBasketRpc(
        oms,
        "sendBasket",
        { basketId: id, confirmed: true },
        alice,
      ),
    ).toMatchObject({
      type: "ERROR_RESULT",
      errorMessage: expect.stringContaining("over a limit"),
    });
    expect(basketOrders(oms, id)).toHaveLength(0);
    expect(oms.baskets.get(id)?.status).toBe(BasketStatus.Draft);
  });

  test("a line over its own limit is blocked with the quantity to cut to; leaving it out clears it", () => {
    const { oms } = setup();
    oms.addLimits(`${ACCOUNT}:ORDER_NOTIONAL=100000`);
    const id = create(oms);
    const check = data<{
      state: string;
      lines: { ric: string; state: string; maxQty?: number }[];
    }>(handleBasketRpc(oms, "checkBasket", { basketId: id }, alice));
    expect(check.state).toBe(BasketCheckState.Blocked);
    const over = check.lines.filter(
      (l) => l.state === BasketCheckState.Blocked,
    );
    expect(over.length).toBeGreaterThan(0);
    for (const line of over) {
      expect(line.maxQty).toBeGreaterThan(0);
      const basketLine = oms.baskets
        .get(id)
        ?.lines.find((l) => l.ric === line.ric);
      expect(basketLine?.maxQty).toBe(line.maxQty as number);
      expect(line.maxQty as number).toBeLessThan(
        basketLine?.quantity as number,
      );
    }
    for (const { ric } of over) {
      oms.baskets.editCell(
        alice,
        "basketLines",
        `${id}|${ric}`,
        "leftOut",
        true,
      );
    }
    // the edit cleared the last check
    expect(oms.baskets.get(id)?.checkState).toBe(BasketCheckState.None);
    expect(
      data<{ state: string }>(
        handleBasketRpc(oms, "checkBasket", { basketId: id }, alice),
      ).state,
    ).not.toBe(BasketCheckState.Blocked);
  });

  test("algo settings that cannot work block the basket: VWAP with no close", () => {
    const { oms } = setup(false);
    const id = create(oms);
    const check = data<{ state: string; messages: string[] }>(
      handleBasketRpc(oms, "checkBasket", { basketId: id }, alice),
    );
    expect(check.state).toBe(BasketCheckState.Blocked);
    expect(check.messages.join()).toContain("no session close");
    oms.baskets.editCell(alice, "baskets", id, "endTime", "16:00");
    expect(
      data<{ state: string }>(
        handleBasketRpc(oms, "checkBasket", { basketId: id }, alice),
      ).state,
    ).not.toBe(BasketCheckState.Blocked);
  });

  test("a kill switch on the account blocks the basket", () => {
    const { oms } = setup();
    const id = create(oms);
    const killed = oms.limitMonitor.kill(
      { entityId: ACCOUNT, reason: "test" },
      { user: "sam" },
    );
    expect(killed.ok).toBe(true);
    const check = data<{ state: string; messages: string[] }>(
      handleBasketRpc(oms, "checkBasket", { basketId: id }, alice),
    );
    expect(check.state).toBe(BasketCheckState.Blocked);
    expect(check.messages.join()).toContain("trading is stopped");
  });

  test("warnings need confirming: a line under one lot is not sent", () => {
    const { oms } = setup();
    const id = create(oms);
    const ric = oms.baskets.get(id)?.lines.at(-1)?.ric as string;
    oms.baskets.editCell(
      alice,
      "basketLines",
      `${id}|${ric}`,
      "weightPct",
      0.0001,
    );
    expect(
      handleBasketRpc(oms, "sendBasket", { basketId: id }, alice),
    ).toMatchObject({
      type: "ERROR_RESULT",
      errorMessage: expect.stringContaining("confirm to send"),
    });
    data(
      handleBasketRpc(
        oms,
        "sendBasket",
        { basketId: id, confirmed: true },
        alice,
      ),
    );
    const line = oms.baskets.get(id)?.lines.find((l) => l.ric === ric);
    expect(line?.lineStatus).toBe(BasketLineStatus.NotSent);
  });

  test("only the owner checks or sends a draft", () => {
    const { oms } = setup();
    const id = create(oms);
    for (const rpc of ["checkBasket", "sendBasket"] as const) {
      expect(handleBasketRpc(oms, rpc, { basketId: id }, bob)).toMatchObject({
        type: "ERROR_RESULT",
        errorMessage: expect.stringContaining(`no basket ${id}`),
      });
    }
  });
});

describe("basket send", () => {
  test("lines go out at a set pace, tagged with the basket, VWAP to the close", () => {
    const { oms, run } = setup();
    const id = create(oms);
    data(handleBasketRpc(oms, "sendBasket", { basketId: id }, alice));
    const basket = oms.baskets.get(id);
    expect(basket?.status).toBe(BasketStatus.Sending);
    expect(basket?.sentBy).toBe("alice");
    const first = basketOrders(oms, id);
    expect(first).toHaveLength(BASKET_SEND_BURST);
    for (const order of first) {
      expect(order).toMatchObject({
        basketId: id,
        trader: "alice",
        account: ACCOUNT,
        side: Side.Buy,
        strategy: AlgoStrategy.Vwap,
      });
      expect(order.clOrdId).toBe(`${id}.${order.ric}.1`);
    }
    // sent baskets can no longer be edited
    expect(oms.baskets.editCell(alice, "baskets", id, "notional", 1).ok).toBe(
      false,
    );
    run(3_000);
    const lines = basket?.lines.filter((l) => l.quantity > 0) ?? [];
    expect(basketOrders(oms, id)).toHaveLength(lines.length);
    expect(basket?.status).toBe(BasketStatus.Working);
    expect(basket?.lines.every((l) => l.orderId !== "")).toBe(true);
  });

  test("an order rate limit slows the sending down", () => {
    const { oms, run } = setup();
    oms.addLimits(`${ACCOUNT}:ORDER_RATE=10`);
    const id = create(oms);
    data(handleBasketRpc(oms, "sendBasket", { basketId: id }, alice));
    // 80% of 10 a second
    expect(basketOrders(oms, id)).toHaveLength(8);
    run(1_000);
    expect(basketOrders(oms, id).length).toBeLessThanOrEqual(16);
    expect(
      [...oms.engine.parents.values()].filter(
        (o) => o.state.status === OrdStatus.Rejected,
      ),
    ).toHaveLength(0);
  });

  test("DMA lines fill: totals from fills, and the basket is DONE", () => {
    const { oms, run } = setup();
    const id = create(oms, { strategy: AlgoStrategy.Dma });
    data(handleBasketRpc(oms, "sendBasket", { basketId: id }, alice));
    run(4_000);
    const basket = oms.baskets.get(id);
    expect(basket?.status).toBe(BasketStatus.Done);
    const sent = basket?.lines.filter((l) => l.attempt > 0) ?? [];
    expect(sent.every((l) => l.lineStatus === OrdStatus.Filled)).toBe(true);
    for (const line of sent) {
      const order = oms.engine.getOrder(line.orderId);
      expect(line.filledQty).toBe(order?.state.cumQty as number);
      expect(line.avgPx).toBe(order?.state.avgPx as number);
    }
    expect(basket?.sentValueUsd).toBeLessThanOrEqual(2_000_000);
    // a finished basket can be deleted by its owner; its orders stay
    data(handleBasketRpc(oms, "deleteBasket", { basketId: id }, alice));
    expect(basketOrders(oms, id).length).toBe(sent.length);
  });

  test("a rejected line does not stop the others, and is retried with a new clOrdId", () => {
    const { oms, sim, run } = setup();
    const id = create(oms, { strategy: AlgoStrategy.Dma });
    const basket = oms.baskets.get(id);
    // the last line is halted before its turn comes
    const ric = basket?.lines.filter((l) => l.quantity > 0).at(-1)
      ?.ric as string;
    data(handleBasketRpc(oms, "sendBasket", { basketId: id }, alice));
    sim.haltInstrument(ric);
    run(4_000);
    const line = basket?.lines.find((l) => l.ric === ric);
    expect(line?.lineStatus).toBe(OrdStatus.Rejected);
    expect(line?.text).toContain(RejectReason.InstrumentHalted);
    expect(basket?.status).toBe(BasketStatus.Done);
    expect(
      basket?.lines.filter((l) => l.lineStatus === OrdStatus.Filled).length,
    ).toBeGreaterThan(50);

    // bob cannot see alice's account: the basket does not exist for him
    expect(
      handleBasketRpc(oms, "retryBasketLines", { basketId: id }, bob),
    ).toMatchObject({ errorMessage: expect.stringContaining("no basket") });
    sim.resumeInstrument(ric);
    run(500);
    data(
      handleBasketRpc(
        oms,
        "retryBasketLines",
        { basketId: id, rics: ric },
        alice,
      ),
    );
    run(1_000);
    expect(line?.attempt).toBe(2);
    expect(oms.engine.getOrder(line?.orderId as string)?.clOrdId).toBe(
      `${id}.${ric}.2`,
    );
    expect(line?.lineStatus).toBe(OrdStatus.Filled);
    expect(basket?.status).toBe(BasketStatus.Done);
    expect(
      handleBasketRpc(oms, "retryBasketLines", { basketId: id }, alice),
    ).toMatchObject({ errorMessage: expect.stringContaining("no rejected") });
  });

  test("leaveOutBasketLines takes a rejected line out of the basket's progress", () => {
    const { oms, sim, run } = setup();
    const rows = new Map<string, Record<string, unknown>>();
    oms.tables.basket = (row) => {
      const key = row.basketId as string;
      rows.set(key, { ...rows.get(key), ...row });
    };
    const id = create(oms, { strategy: AlgoStrategy.Dma });
    const basket = oms.baskets.get(id);
    const ric = basket?.lines.filter((l) => l.quantity > 0).at(-1)
      ?.ric as string;
    data(handleBasketRpc(oms, "sendBasket", { basketId: id }, alice));
    sim.haltInstrument(ric);
    run(4_000);
    const before = rows.get(id);
    expect(before?.rejectedCount).toBe(1);
    expect(before?.filledPct as number).toBeLessThan(100);

    expect(
      handleBasketRpc(oms, "leaveOutBasketLines", { basketId: id }, bob),
    ).toMatchObject({ errorMessage: expect.stringContaining("no basket") });
    data(
      handleBasketRpc(
        oms,
        "leaveOutBasketLines",
        { basketId: id, rics: ric },
        alice,
      ),
    );
    const after = rows.get(id);
    expect(after?.rejectedCount).toBe(0);
    expect(after?.sentValueUsd as number).toBeLessThan(
      before?.sentValueUsd as number,
    );
    // every line still in the basket filled, so it is 100% done
    expect(after?.filledPct as number).toBeGreaterThan(99);
    expect(basket?.lines.find((l) => l.ric === ric)?.leftOut).toBe(true);
    expect(
      handleBasketRpc(oms, "retryBasketLines", { basketId: id }, alice),
    ).toMatchObject({ errorMessage: expect.stringContaining("no rejected") });
  });

  test("cancelBasket drops unsent lines and cancels working orders", () => {
    const { oms, run } = setup();
    const id = create(oms);
    data(handleBasketRpc(oms, "sendBasket", { basketId: id }, alice));
    // a supervisor on the account may cancel it
    data(handleBasketRpc(oms, "cancelBasket", { basketId: id }, sam));
    run(500);
    const basket = oms.baskets.get(id);
    expect(basket?.status).toBe(BasketStatus.Cancelled);
    const sent = basket?.lines.filter((l) => l.orderId) ?? [];
    expect(sent).toHaveLength(BASKET_SEND_BURST);
    for (const line of sent) {
      expect(oms.engine.getOrder(line.orderId)?.state.status).toBe(
        OrdStatus.Cancelled,
      );
    }
    expect(
      basket?.lines.filter((l) => l.lineStatus === BasketLineStatus.NotSent)
        .length,
    ).toBeGreaterThan(50);
    expect(basketOrders(oms, id)).toHaveLength(BASKET_SEND_BURST);
    expect(
      handleBasketRpc(oms, "cancelBasket", { basketId: id }, alice),
    ).toMatchObject({ errorMessage: expect.stringContaining("finished") });
  });

  test("a restart during sending creates no duplicates", () => {
    const a = setup();
    const id = create(a.oms);
    data(handleBasketRpc(a.oms, "sendBasket", { basketId: id }, alice));
    const state = JSON.parse(JSON.stringify(a.oms.engine.exportState()));
    // as if the OMS stopped after an order was created but before the
    // basket noted it: the line is still PENDING in the saved basket
    const saved = state.extensions.baskets as BasketState;
    const lost = saved.baskets[0].lines.find((l) => l.orderId !== "");
    if (!lost) throw Error("nothing sent");
    Object.assign(lost, {
      lineStatus: BasketLineStatus.Pending,
      orderId: "",
    });

    const b = setup();
    b.oms.engine.restoreState(state);
    expect(b.oms.baskets.get(id)?.status).toBe(BasketStatus.Sending);
    b.run(3_000);
    const lines = b.oms.baskets
      .get(id)
      ?.lines.filter((l) => l.quantity > 0) as {
      ric: string;
      orderId: string;
    }[];
    const orders = basketOrders(b.oms, id);
    expect(orders).toHaveLength(lines.length);
    expect(new Set(orders.map((o) => o.ric)).size).toBe(lines.length);
    const relinked = lines.find((l) => l.ric === lost.ric);
    expect(b.oms.engine.getOrder(relinked?.orderId as string)?.clOrdId).toBe(
      `${id}.${lost.ric}.1`,
    );
  });
});
