import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SEED_ACCOUNTS } from "@heswell/oms/engine";
import {
  createDemoTradingData,
  createTradingTestData,
  DEMO_OMS,
  demoChannels,
  type TradingTestData,
} from "../src";

let td: TradingTestData;
beforeAll(() => {
  // 250 ms steps, as the warm-up takes without a manual clock
  td = createDemoTradingData({
    exchange: { botStepMs: 250 },
    manualClock: true,
    seed: 1,
  });
}, 30_000);
afterAll(() => td.dispose());

/** Rows of a table as objects. */
const rows = (
  table: Parameters<TradingTestData["oms"]["getTable"]>[0],
): Record<string, unknown>[] => {
  const { data, map } = td.oms.getTable(table);
  return data.map((row) =>
    Object.fromEntries(Object.entries(map).map(([name, i]) => [name, row[i]])),
  );
};

describe("the seeded demo", () => {
  test("gives every enabled account positions, a fill and a working order", () => {
    for (const { account, enabled } of SEED_ACCOUNTS) {
      if (!enabled) continue;
      const of = (table: "positions" | "fills" | "parentOrders") =>
        rows(table).filter((row) => row.account === account);
      expect(of("positions").length).toBeGreaterThan(1);
      expect(of("fills").length).toBeGreaterThan(0);
      expect(
        of("parentOrders").filter((row) =>
          ["NEW", "PARTIALLY_FILLED"].includes(String(row.status)),
        ).length,
      ).toBeGreaterThan(0);
    }
  });

  test("no seeded order is rejected, and each belongs to its account's owner", () => {
    const orders = rows("parentOrders");
    expect(orders.filter((row) => row.status === "REJECTED")).toEqual([]);
    const owners = new Map(SEED_ACCOUNTS.map((a) => [a.account, a.owner]));
    for (const order of orders)
      if (owners.has(String(order.account)))
        expect(order.trader).toBe(owners.get(String(order.account)));
  });

  test("the P&L chart has half an hour, ending at the live P&L", () => {
    const history = rows("accountPnlHistory").filter(
      (row) => row.account === "ACC-US-01",
    );
    expect(history.length).toBeGreaterThan(100);
    const first = history[0];
    const last = history.at(-1);
    expect(Number(last?.time) - Number(first.time)).toBeGreaterThan(1_500_000);
    expect(Number(first.totalPnl)).toBeCloseTo(0, 0);
    const gaps = history
      .slice(1)
      .map((row, i) => Number(row.time) - Number(history[i].time));
    expect(Math.max(...gaps)).toBeLessThanOrEqual(20_000);
  });

  test("one position is close to its limit, and none is over", () => {
    const uses = rows("limitUtilisation").map((row) => ({
      key: String(row.limitKey),
      share: Number(row.used) / Number(row.soft),
    }));
    expect(Math.max(...uses.map(({ share }) => share || 0))).toBeLessThan(1);
    const near = uses.filter(({ share }) => share > 0.85);
    expect(near.some(({ key }) => key.startsWith("ACC-US-01"))).toBe(true);
    expect(rows("limitRequests").map((row) => row.status)).toEqual(["PENDING"]);
  });

  test("alice's draft basket passes its check", () => {
    const basket = rows("baskets").find((row) => row.owner === "alice");
    const result = td.rpc(
      "checkBasket",
      { basketId: basket?.basketId },
      { name: "alice", authorizations: ["trading-view", "trading-execute"] },
    );
    expect(result).toMatchObject({
      type: "SUCCESS_RESULT",
      data: { state: "OK" },
    });
  });

  test("the background flow leaves the seeded users' orders alone", () => {
    const own = () =>
      rows("parentOrders").filter(
        (row) => !String(row.account).startsWith("CLIENT-"),
      ).length;
    const before = own();
    const all = rows("parentOrders").length;
    td.advance(5_000);
    expect(own()).toBe(before);
    expect(rows("parentOrders").length).toBeGreaterThan(all);
  });

  test("the channels start on instruments with a live book", () => {
    for (const user of ["alice", "bob", "carol", "dave", "erin", "sam"]) {
      const channels = demoChannels(td, user);
      expect(Object.keys(channels).length).toBeGreaterThanOrEqual(3);
      for (const { ric } of Object.values(channels))
        expect(td.sim.isSimulated(ric)).toBe(true);
    }
    expect(demoChannels(td, "alice").red.ric).toBe("AAPL.OQ");
  });

  test("firm limits and templates are the trading server's", () => {
    const conf = readFileSync(
      resolve(
        import.meta.dir,
        "../../../apps/portal-config/application.trading.conf",
      ),
      "utf8",
    );
    for (const key of ["limits", "limitTemplates"] as const)
      expect(conf).toContain(`oms.${key}="${DEMO_OMS[key]}"`);
  });
});

test("warmUpMs opens with trades and a two-sided book on the real clock", () => {
  const warm = createTradingTestData({
    autoStart: false,
    exchange: { activeInstruments: 3, futures: "", options: "" },
    warmUpMs: 2_000,
  });
  const top = warm.sim.gateway.getTopOfBook(warm.sim.books[0].ric);
  expect(top?.bid).toBeGreaterThan(0);
  expect(top?.ask).toBeGreaterThan(top?.bid ?? 0);
  expect(warm.sim.tradeCount).toBeGreaterThan(0);
  expect(warm.running).toBe(false);
  expect(Math.abs(warm.sim.clock() - Date.now())).toBeLessThan(1_000);
  warm.dispose();
});
