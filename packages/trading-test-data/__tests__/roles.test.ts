import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { simAdminDenied } from "@heswell/exchange-sim/engine";
import { OmsNotificationModule } from "@heswell/oms";
import type { ModuleDataSource } from "@heswell/vuu-data-engine-local";
import {
  createTradingTestData,
  setCurrentUser,
  type TradingTestData,
} from "../src";
import { collector, tick } from "./helpers";

const ALICE = {
  name: "alice",
  authorizations: ["trading-view", "trading-execute"],
};
const CAROL = { ...ALICE, name: "carol" };
const SAM = {
  name: "sam",
  authorizations: ["trading-view", "trading-supervisor"],
};
const ADMIN = {
  name: "admin",
  authorizations: ["trading-view", "trading-supervisor", "sim-admin"],
};
const NO_ROLES = { name: "anyone", authorizations: [] };

const create = (permissionMode: "auto" | "strict") =>
  createTradingTestData({
    seed: 1,
    manualClock: true,
    exchange: { activeInstruments: 5, permissionMode },
    oms: { flowRate: 0, permissionMode },
  });

let td: TradingTestData;
beforeEach(() => {
  td = create("strict");
  td.advance(1_000);
});
afterEach(() => {
  setCurrentUser(undefined);
  td.dispose();
});

type User = typeof ALICE;

/** The rows `user` gets, by the name of the `column`. */
const rowsFor = async (
  user: User,
  module: { createDataSource: (table: never) => unknown },
  table: string,
  column: string,
) => {
  setCurrentUser(user);
  const ds = module.createDataSource(table as never) as ModuleDataSource;
  const c = collector();
  await ds.subscribe({ range: { from: 0, to: 500 } }, c.callback);
  await tick();
  const values = c.rows().map((row) => row[ds.columnMap[column]]);
  ds.unsubscribe();
  return values;
};

describe("simulator controls (as ExchangeAdminRpcHandler)", () => {
  const halt = (from: TradingTestData, user: User) =>
    from.rpc("haltInstrument", { ric: from.sim.books[0].ric }, user);

  test("are refused without sim-admin, with the server's message", () => {
    for (const user of [ALICE, SAM])
      expect(halt(td, user)).toEqual({
        type: "ERROR_RESULT",
        errorMessage: simAdminDenied(user),
      });
    expect(halt(td, ADMIN).type).toBe("SUCCESS_RESULT");
  });

  test("auto mode allows a user with no trading roles", () => {
    const auto = create("auto");
    expect(halt(auto, NO_ROLES).type).toBe("SUCCESS_RESULT");
    expect(halt(auto, ALICE).type).toBe("ERROR_RESULT");
    auto.dispose();
  });
});

describe("simulator tables", () => {
  test("simBooks has rows for sim admins only", async () => {
    for (const user of [ALICE, SAM]) {
      expect(await rowsFor(user, td.exchange, "simBooks", "ric")).toEqual([]);
    }
    expect(
      (await rowsFor(ADMIN, td.exchange, "simBooks", "ric")).length,
    ).toBeGreaterThan(0);
  });

  test("market data has rows for everyone", async () => {
    expect(
      (await rowsFor(ALICE, td.exchange, "prices", "ric")).length,
    ).toBeGreaterThan(0);
  });
});

describe("notifications", () => {
  /** alice's order over her account's largest quantity: rejected. */
  const reject = () =>
    td.rpc(
      "createOrder",
      {
        account: "ACC-US-01",
        ric: td.sim.books[0].ric,
        side: "BUY",
        ordType: "MARKET",
        quantity: 50_001,
      },
      ALICE,
    );
  const accountsSeen = (user: User) =>
    rowsFor(user, td.notifications, "notifications", "account");

  const serverTableDef = () =>
    (
      OmsNotificationModule(td.omsService) as unknown as {
        tableDefs: {
          columns: { dataType: string; name: string }[];
          keyField: string;
          name: string;
        }[];
      }
    ).tableDefs[0];

  test("the table matches the trading server's", () => {
    const { columns, key, table } =
      td.notifications.getTable("notifications").schema;
    const server = serverTableDef();
    expect(
      columns.map(({ name, serverDataType }) => [name, serverDataType]),
    ).toEqual(server.columns.map((c) => [c.name, c.dataType]));
    expect(key).toBe(server.keyField);
    expect(table).toEqual({ module: "NOTIFICATIONS", table: server.name });
  });

  test("a rejected order reaches its account's users only", async () => {
    reject();
    expect(await accountsSeen(ALICE)).toEqual(["ACC-US-01"]);
    expect(await accountsSeen(CAROL)).toEqual([]);
    expect(await accountsSeen(SAM)).toEqual(["ACC-US-01"]);
  });

  test("rows are deleted once expired", () => {
    reject();
    const table = td.notifications.getTable("notifications");
    const { expiryTime, id } = table.map;
    const live = String(table.data[0][id]);
    // (advancing the market by the 15 minutes a reject lasts takes minutes)
    const expired = [...table.data[0]];
    expired[id] = "expired";
    expired[expiryTime] = 1;
    table.insert(expired);
    td.advance(100);
    expect(table.data.map((row) => String(row[id]))).toEqual([live]);
  });
});
