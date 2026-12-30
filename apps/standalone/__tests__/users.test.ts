import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { tradingRemoteModules } from "@heswell/trading-features/src/remoteModules";
import {
  portalRolesOf,
  SEEDED_USERS,
  type SeededUser,
} from "@heswell/trading-features/src/seededUsers";
import {
  createTradingTestData,
  setCurrentUser,
  type TradingTestData,
} from "@heswell/trading-test-data";
import type { ModuleDataSource } from "@heswell/vuu-data-engine-local";
import { describeUser, findUser, USER_GROUPS } from "../src/users";

/** What each user can do: the role table in docs/standalone.md. */
const EXPECTED: Record<
  string,
  { accounts: string[] | "all"; bots: boolean; desk: boolean; trade: boolean }
> = {
  alice: { accounts: ["ACC-US-01"], bots: false, desk: false, trade: true },
  bob: { accounts: ["ACC-US-02"], bots: false, desk: false, trade: true },
  carol: { accounts: ["ACC-EU-01"], bots: false, desk: false, trade: true },
  dave: { accounts: ["ACC-EU-02"], bots: false, desk: false, trade: false },
  erin: {
    accounts: ["ACC-ASIA-01", "ACC-ASIA-02", "ACC-ASIA-03"],
    bots: false,
    desk: false,
    trade: true,
  },
  sam: { accounts: "all", bots: false, desk: true, trade: false },
  admin: { accounts: "all", bots: true, desk: true, trade: false },
};

let td: TradingTestData;
beforeAll(() => {
  // as bootstrap.tsx
  td = createTradingTestData({
    manualClock: true,
    exchange: { activeInstruments: 5, permissionMode: "strict" },
    oms: { flowRate: 0, permissionMode: "strict" },
  });
  td.advance(1_000);
});
afterAll(() => {
  setCurrentUser(undefined);
  td.dispose();
});

const engineUser = ({ roles, username }: SeededUser) => ({
  authorizations: [...roles],
  name: username,
});

const column = async (
  module: { createDataSource: (table: never) => unknown },
  table: string,
  name: string,
) => {
  const ds = module.createDataSource(table as never) as ModuleDataSource;
  const values = new Map<number, string>();
  await ds.subscribe({ range: { from: 0, to: 500 } }, (message) => {
    if (message.type === "viewport-update")
      for (const row of message.rows ?? [])
        values.set(row[0], String(row[ds.columnMap[name]]));
  });
  await new Promise((done) => setTimeout(done, 20));
  ds.unsubscribe();
  return [...values.values()].sort();
};

test("every seeded user is covered, and in one group", () => {
  const names = SEEDED_USERS.map((u) => u.username).sort();
  expect(Object.keys(EXPECTED).sort()).toEqual(names);
  expect(
    USER_GROUPS.flatMap(({ users }) => users.map((u) => u.username)).sort(),
  ).toEqual(names);
});

describe.each(Object.entries(EXPECTED))("%s", (username, expected) => {
  const user = findUser(username) as SeededUser;

  test("modules", () => {
    const names = tradingRemoteModules({
      accessRoles: portalRolesOf(user),
      mfUrl: () => "/features",
    }).map((m) => m.name);
    expect(names).toContain("TradingWatchlist");
    expect(names.includes("TradingLadder")).toBe(expected.trade);
    expect(names.includes("TradingTicket")).toBe(expected.trade);
    expect(names.includes("TradingSupervisor")).toBe(expected.desk);
    expect(names.includes("SimulatorBots")).toBe(expected.bots);
    expect(names.includes("ServerMetrics")).toBe(expected.bots);
  });

  test("rows", async () => {
    setCurrentUser(engineUser(user));
    const accounts = await column(td.oms, "accounts", "account");
    if (expected.accounts === "all")
      expect(accounts.length).toBe(td.oms.getTable("accounts").data.length);
    else expect(accounts).toEqual(expected.accounts);
    const books = await column(td.exchange, "simBooks", "ric");
    expect(books.length > 0).toBe(expected.bots);
  });

  test("actions", () => {
    const me = engineUser(user);
    const { ric } = td.sim.books[0];
    const order = (account: string) =>
      td.rpc(
        "createOrder",
        { account, ric, side: "BUY", ordType: "MARKET", quantity: 1 },
        me,
      ).type;
    const refusedIf = (refused: boolean) =>
      refused ? "ERROR_RESULT" : "SUCCESS_RESULT";
    const own =
      expected.accounts === "all" ? "ACC-US-01" : expected.accounts[0];
    expect(order(own)).toBe(refusedIf(!expected.trade));
    // someone else's account
    expect(order(own === "ACC-US-02" ? "ACC-US-01" : "ACC-US-02")).toBe(
      "ERROR_RESULT",
    );
    const entityId = "ACC-EU-02";
    expect(td.rpc("killSwitch", { entityId, reason: "test" }, me).type).toBe(
      refusedIf(!expected.desk),
    );
    if (expected.desk) td.rpc("releaseKillSwitch", { entityId }, me);
    expect(td.rpc("setVolatility", { ric, volatility: 0.3 }, me).type).toBe(
      refusedIf(!expected.bots),
    );
  });
});

test("the sign-in page describes enabled accounts only", () => {
  expect(describeUser(findUser("erin") as SeededUser)).toEqual({
    accounts: "ACC-ASIA-01, ACC-ASIA-02",
    detail: "Asia Flow, Asia Prop",
  });
});
