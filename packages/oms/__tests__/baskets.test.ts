import { describe, expect, test } from "bun:test";
import {
  type BasketDefinition,
  createExchangeSimulator,
  ManualClock,
} from "@heswell/exchange-sim";
import {
  AlgoStrategy,
  BasketStatus,
  basketLineKey,
  RejectReason,
  Side,
} from "@heswell/trading-schemas";
import {
  handleBasketEditCell,
  handleBasketRpc,
} from "../src/baskets/basketRpc";
import { DEFAULT_BASKET_STRATEGY } from "../src/baskets/BasketService";
import { createOms } from "../src/engine/OmsService";
import { TradingRole } from "../src/permissions/access";

const NOW = Date.UTC(2026, 11, 15, 10);
const alice = { name: "alice", authorizations: [TradingRole.Execute] };
const bob = { name: "bob", authorizations: [TradingRole.Execute] };

/** Rows written to baskets / basketLines, by key (deleted rows removed). */
const captureRows = (oms: ReturnType<typeof createOms>) => {
  const rows = {
    baskets: new Map<string, Record<string, unknown>>(),
    basketLines: new Map<string, Record<string, unknown>>(),
  };
  oms.tables.basket = (row) => {
    const key = String(row.basketId);
    rows.baskets.set(key, { ...rows.baskets.get(key), ...row });
  };
  oms.tables.basketLine = (row) => {
    const key = String(row.key);
    rows.basketLines.set(key, { ...rows.basketLines.get(key), ...row });
  };
  const deleteRow = oms.tables.deleteRow;
  oms.tables.deleteRow = (name, key) => {
    if (name === "baskets" || name === "basketLines") rows[name].delete(key);
    else deleteRow(name, key);
  };
  return rows;
};

const setup = (
  basketBooks = "UK100",
  trim: (d: readonly BasketDefinition[]) => readonly BasketDefinition[] = (d) =>
    d,
) => {
  const clock = new ManualClock(NOW);
  const sim = createExchangeSimulator({
    clock: clock.now,
    config: { activeInstruments: 2, mmRate: 0, takerRate: 0, basketBooks },
  });
  const oms = createOms(sim.gateway, {
    clock: clock.now,
    config: { flowRate: 0, clientBots: "" },
    rics: [],
    log: () => {},
    basketDefinitions: () => trim(sim.basketDefinitions),
  });
  const rows = captureRows(oms);
  const definition = (id: string) =>
    sim.basketDefinitions.find((d) => d.id === id) as BasketDefinition;
  return { clock, sim, oms, rows, definition };
};

const ok = (result: { type: string }) => {
  if (result.type !== "SUCCESS_RESULT") {
    throw Error(JSON.stringify(result));
  }
  return (result as unknown as { data: { basketId: string } }).data;
};

const create = (
  oms: ReturnType<typeof createOms>,
  params: Record<string, unknown> = {},
  user = alice,
) =>
  ok(
    handleBasketRpc(
      oms,
      "createBasket",
      {
        definitionId: "UK100",
        side: Side.Buy,
        notional: 10_000_000,
        ...params,
      },
      user,
    ),
  ).basketId;

const totalValue = (rows: ReturnType<typeof setup>["rows"], id: string) =>
  [...rows.basketLines.values()]
    .filter((r) => r.basketId === id && !r.leftOut)
    .reduce((sum, r) => sum + Number(r.valueUsd), 0);

describe("basket drafts", () => {
  test("createBasket: a draft at the index weights, VWAP, sized to the notional", () => {
    const { oms, rows, definition } = setup();
    const id = create(oms);
    const basket = rows.baskets.get(id);
    expect(basket).toMatchObject({
      name: "UK 100",
      definitionId: "UK100",
      owner: "alice",
      side: Side.Buy,
      notional: 10_000_000,
      strategy: AlgoStrategy.Vwap,
      status: BasketStatus.Draft,
      currency: "GBX",
      lineCount: definition("UK100").constituents.length,
      leftOutCount: 0,
      changedCount: 0,
    });
    expect(DEFAULT_BASKET_STRATEGY).toBe(AlgoStrategy.Vwap);
    expect(Number(basket?.weightPct)).toBeCloseTo(100, 2);
    expect(String(basket?.account)).not.toBe("");
    const value = totalValue(rows, id);
    expect(value).toBeLessThanOrEqual(10_000_000);
    expect(value).toBeGreaterThan(9_900_000);
    expect(Number(basket?.cashUsd)).toBeCloseTo(10_000_000 - value, 4);
    const first = definition("UK100").constituents[0];
    expect(rows.basketLines.get(basketLineKey(id, first.ric))).toMatchObject({
      basketId: id,
      ric: first.ric,
      owner: "alice",
      status: BasketStatus.Draft,
      leftOut: false,
      added: false,
      edited: false,
      strategy: "",
    });
  });

  test("an unknown definition, a hidden account or a bad endTime is refused", () => {
    const { oms } = setup();
    const refused = (params: Record<string, unknown>) =>
      handleBasketRpc(
        oms,
        "createBasket",
        { definitionId: "UK100", side: Side.Buy, notional: 1e6, ...params },
        alice,
      );
    expect(refused({ definitionId: "FTSE" })).toMatchObject({
      type: "ERROR_RESULT",
      errorMessage: expect.stringContaining("no basket definition FTSE"),
    });
    expect(refused({ notional: 0 }).type).toBe("ERROR_RESULT");
    expect(refused({ endTime: "25:00" }).type).toBe("ERROR_RESULT");
    const viewer = { name: "viewer", authorizations: [TradingRole.View] };
    expect(
      handleBasketRpc(
        oms,
        "createBasket",
        {
          definitionId: "UK100",
          side: Side.Buy,
          notional: 1e6,
          account: "ACC-1",
        },
        viewer,
      ),
    ).toMatchObject({
      type: "ERROR_RESULT",
      errorMessage: expect.stringContaining(RejectReason.PermissionDenied),
    });
  });

  test("quantities round down to the board lot and never exceed the notional", () => {
    const { oms, rows, sim } = setup("HK80");
    const id = create(oms, { definitionId: "HK80", notional: 2_000_000 });
    const lines = [...rows.basketLines.values()].filter(
      (r) => r.basketId === id,
    );
    expect(lines.some((r) => Number(r.lotSize) > 1)).toBe(true);
    for (const line of lines) {
      const lot = sim.gateway.getInstrument(String(line.ric))?.lotSize ?? 1;
      expect(Number(line.quantity) % lot).toBe(0);
    }
    expect(totalValue(rows, id)).toBeLessThanOrEqual(2_000_000);
  });

  test("weights over 100% are sized as their share: still within the notional", () => {
    const { oms, rows, definition } = setup();
    const id = create(oms);
    for (const { ric } of definition("UK100").constituents.slice(0, 5)) {
      ok(
        handleBasketEditCell(
          oms,
          "basketLines",
          { key: basketLineKey(id, ric), column: "weightPct", data: 20 },
          alice,
        ),
      );
    }
    expect(Number(rows.baskets.get(id)?.weightPct)).toBeGreaterThan(100);
    expect(totalValue(rows, id)).toBeLessThanOrEqual(10_000_000);
  });

  test("one weight changes, the others stay; Scale the rest; Reset to index", () => {
    const { oms, rows, definition } = setup();
    const id = create(oms);
    const [a, b, c] = definition("UK100").constituents;
    const key = (ric: string) => basketLineKey(id, ric);
    const weight = (ric: string) =>
      Number(rows.basketLines.get(key(ric))?.weightPct);
    const bBefore = weight(b.ric);

    ok(
      handleBasketEditCell(
        oms,
        "basketLines",
        { key: key(a.ric), column: "weightPct", data: 1 },
        alice,
      ),
    );
    ok(
      handleBasketEditCell(
        oms,
        "basketLines",
        { key: key(c.ric), column: "leftOut", data: true },
        alice,
      ),
    );
    expect(weight(a.ric)).toBe(1);
    expect(weight(b.ric)).toBe(bBefore);
    expect(rows.basketLines.get(key(a.ric))?.edited).toBe(true);
    expect(rows.basketLines.get(key(c.ric))?.quantity).toBe(0);
    expect(rows.baskets.get(id)).toMatchObject({
      changedCount: 2,
      leftOutCount: 1,
    });
    expect(Number(rows.baskets.get(id)?.weightPct)).toBeLessThan(100);

    ok(handleBasketRpc(oms, "scaleBasketWeights", { basketId: id }, alice));
    expect(Number(rows.baskets.get(id)?.weightPct)).toBeCloseTo(100, 1);
    expect(weight(a.ric)).toBe(1);
    expect(weight(b.ric)).toBeGreaterThan(bBefore);
    expect(totalValue(rows, id)).toBeLessThanOrEqual(10_000_000);

    ok(handleBasketRpc(oms, "resetBasketWeights", { basketId: id }, alice));
    expect(weight(a.ric)).toBeCloseTo(a.weight * 100, 3);
    expect(weight(b.ric)).toBe(bBefore);
    expect(rows.basketLines.get(key(c.ric))?.leftOut).toBe(false);
    expect(rows.baskets.get(id)?.changedCount).toBe(0);
  });

  test("equal weights: every name at the same weight, Index % kept", () => {
    const { oms, rows, definition } = setup();
    const id = create(oms, { weights: "equal" });
    const constituents = definition("UK100").constituents;
    const lines = [...rows.basketLines.values()].filter(
      (r) => r.basketId === id,
    );
    const equal = 100 / constituents.length;
    for (const line of lines) {
      expect(Number(line.weightPct)).toBeCloseTo(equal, 3);
      expect(line.edited).toBe(false);
    }
    const first = constituents[0];
    expect(
      Number(
        rows.basketLines.get(basketLineKey(id, first.ric))?.indexWeightPct,
      ),
    ).toBeCloseTo(first.weight * 100, 3);
    expect(Number(rows.baskets.get(id)?.weightPct)).toBeCloseTo(100, 1);
    expect(totalValue(rows, id)).toBeLessThanOrEqual(10_000_000);
  });

  test("capQty cuts a line to at most that quantity; Reset to index clears it", () => {
    const { oms, rows, definition } = setup();
    const id = create(oms);
    const [a] = definition("UK100").constituents;
    const key = basketLineKey(id, a.ric);
    const before = Number(rows.basketLines.get(key)?.quantity);
    const lot = Number(rows.basketLines.get(key)?.lotSize);
    const cap = Math.floor(before / 2) + 1;
    const cashBefore = Number(rows.baskets.get(id)?.cashUsd);
    ok(
      handleBasketEditCell(
        oms,
        "basketLines",
        { key, column: "capQty", data: cap },
        alice,
      ),
    );
    const cut = Number(rows.basketLines.get(key)?.quantity);
    expect(cut).toBe(Math.floor(cap / lot) * lot);
    expect(rows.basketLines.get(key)?.capQty).toBe(cap);
    expect(Number(rows.baskets.get(id)?.cashUsd)).toBeGreaterThan(cashBefore);
    ok(handleBasketRpc(oms, "resetBasketWeights", { basketId: id }, alice));
    expect(rows.basketLines.get(key)?.capQty).toBe(0);
    expect(Number(rows.basketLines.get(key)?.quantity)).toBe(before);
  });

  test("addBasketLine: a name in the basket's currency, removed again by Reset", () => {
    // the first 10 names only, leaving other UK 100 books to add
    const { oms, rows, sim } = setup("UK100", (defs) =>
      defs.map((d) => ({ ...d, constituents: d.constituents.slice(0, 10) })),
    );
    const id = create(oms);
    const inBasket = new Set(
      [...rows.basketLines.values()].map((r) => String(r.ric)),
    );
    const extra = sim.books
      .map((b) => sim.gateway.getInstrument(b.ric))
      .find(
        (i) =>
          i &&
          i.currency === "GBX" &&
          (i.instrumentType ?? "EQUITY") === "EQUITY" &&
          !inBasket.has(i.ric),
      );
    const usd = sim.books
      .map((b) => sim.gateway.getInstrument(b.ric))
      .find((i) => i && i.currency === "USD");
    expect(usd).toBeDefined();
    if (usd) {
      expect(
        handleBasketRpc(
          oms,
          "addBasketLine",
          { basketId: id, ric: usd.ric, weightPct: 1 },
          alice,
        ),
      ).toMatchObject({
        type: "ERROR_RESULT",
        errorMessage: expect.stringContaining("trades in USD"),
      });
    }
    const first = [...inBasket][0];
    expect(
      handleBasketRpc(
        oms,
        "addBasketLine",
        { basketId: id, ric: first, weightPct: 1 },
        alice,
      ).type,
    ).toBe("ERROR_RESULT");
    expect(extra).toBeDefined();
    if (!extra) return;
    ok(
      handleBasketRpc(
        oms,
        "addBasketLine",
        { basketId: id, ric: extra.ric, weightPct: 2 },
        alice,
      ),
    );
    expect(rows.basketLines.get(basketLineKey(id, extra.ric))).toMatchObject({
      added: true,
      edited: true,
      indexWeightPct: 0,
      weightPct: 2,
    });
    ok(handleBasketRpc(oms, "resetBasketWeights", { basketId: id }, alice));
    expect(rows.basketLines.has(basketLineKey(id, extra.ric))).toBe(false);
  });

  test("a draft is its owner's: others can neither see its id nor change it", () => {
    const { oms, rows, definition } = setup();
    const id = create(oms);
    const ric = definition("UK100").constituents[0].ric;
    for (const result of [
      handleBasketRpc(oms, "scaleBasketWeights", { basketId: id }, bob),
      handleBasketRpc(oms, "deleteBasket", { basketId: id }, bob),
      handleBasketEditCell(
        oms,
        "baskets",
        { key: id, column: "notional", data: 1 },
        bob,
      ),
      handleBasketEditCell(
        oms,
        "basketLines",
        { key: basketLineKey(id, ric), column: "weightPct", data: 5 },
        bob,
      ),
    ]) {
      expect(result).toMatchObject({
        type: "ERROR_RESULT",
        errorMessage: expect.stringContaining(`no basket ${id}`),
      });
    }
    expect(rows.baskets.get(id)?.notional).toBe(10_000_000);
  });

  test("editCell on the basket: notional re-sizes, read-only columns refused", () => {
    const { oms, rows } = setup();
    const id = create(oms);
    ok(
      handleBasketEditCell(
        oms,
        "baskets",
        { key: id, column: "notional", data: 1_000_000 },
        alice,
      ),
    );
    expect(totalValue(rows, id)).toBeLessThanOrEqual(1_000_000);
    expect(totalValue(rows, id)).toBeGreaterThan(900_000);
    ok(
      handleBasketEditCell(
        oms,
        "baskets",
        { key: id, column: "endTime", data: "15:30" },
        alice,
      ),
    );
    ok(
      handleBasketEditCell(
        oms,
        "baskets",
        { key: id, column: "strategy", data: AlgoStrategy.Twap },
        alice,
      ),
    );
    expect(rows.baskets.get(id)).toMatchObject({
      endTime: "15:30",
      strategy: AlgoStrategy.Twap,
    });
    for (const [column, data] of [
      ["status", "SENT"],
      ["owner", "bob"],
      ["notional", -5],
      ["endTime", "9am"],
      ["side", "UP"],
    ] as const) {
      expect(
        handleBasketEditCell(oms, "baskets", { key: id, column, data }, alice)
          .type,
      ).toBe("ERROR_RESULT");
    }
    expect(
      oms.baskets.checkEdit(alice, "baskets", id, "notional", 2_000_000),
    ).toBeUndefined();
    expect(
      oms.baskets.checkEdit(bob, "baskets", id, "notional", 2_000_000),
    ).toContain("no basket");
  });

  test("deleteBasket removes the basket and its lines", () => {
    const { oms, rows } = setup();
    const id = create(oms);
    ok(handleBasketRpc(oms, "deleteBasket", { basketId: id }, alice));
    expect(rows.baskets.has(id)).toBe(false);
    expect([...rows.basketLines.values()].some((r) => r.basketId === id)).toBe(
      false,
    );
    expect(oms.baskets.get(id)).toBeUndefined();
  });

  test("drafts survive a restart, edits and all", () => {
    const a = setup();
    const id = create(a.oms, { name: "Quarter end", side: Side.Sell });
    const [first, second] = a.definition("UK100").constituents;
    ok(
      handleBasketEditCell(
        a.oms,
        "basketLines",
        { key: basketLineKey(id, first.ric), column: "weightPct", data: 3 },
        alice,
      ),
    );
    ok(
      handleBasketEditCell(
        a.oms,
        "basketLines",
        { key: basketLineKey(id, second.ric), column: "leftOut", data: true },
        alice,
      ),
    );
    // through JSON, as the snapshot on disk
    const state = JSON.parse(JSON.stringify(a.oms.engine.exportState()));

    const b = setup();
    b.oms.engine.restoreState(state);
    expect(b.rows.baskets.get(id)).toMatchObject({
      name: "Quarter end",
      side: Side.Sell,
      owner: "alice",
      status: BasketStatus.Draft,
      changedCount: 2,
    });
    expect(b.rows.basketLines.get(basketLineKey(id, first.ric))).toMatchObject({
      weightPct: 3,
      edited: true,
    });
    expect(b.rows.basketLines.get(basketLineKey(id, second.ric))).toMatchObject(
      { leftOut: true, quantity: 0 },
    );
    // ids carry on from where they were
    expect(create(b.oms)).not.toBe(id);
    ok(handleBasketRpc(b.oms, "scaleBasketWeights", { basketId: id }, alice));
  });

  test("every change is journaled", () => {
    const { oms } = setup();
    const batches: { extensions?: Record<string, unknown> }[] = [];
    oms.engine.setJournal((batch) => batches.push(batch));
    const id = create(oms);
    oms.engine.flushJournal();
    expect(id).toBe("BSK-1");
    const saved = batches.at(-1)?.extensions?.baskets as {
      baskets: { basketId: string }[];
    };
    expect(saved.baskets.map((b) => b.basketId)).toEqual([id]);
  });
});
