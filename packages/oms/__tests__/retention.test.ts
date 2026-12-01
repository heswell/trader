import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FileStore,
  MemoryStore,
  type PersistenceStore,
} from "@heswell/trading-persistence/server";
import { OrdStatus, OrdType, Side } from "@heswell/trading-schemas";
import type { ChildOrder, Fill, ParentOrder } from "../src/engine/OmsEngine";
import { TableSink } from "../src/modules/oms/TableSink";
import {
  archiveRecords,
  loadPersistenceConfig,
  type RetentionPolicy,
  retentionPolicy,
  selectExpired,
  TradingPersistence,
} from "../src/persistence";
import { AAPL, BookSide, setup } from "./fixture";
import { observe, T0, trade } from "./persistenceFixture";

const MINUTE = 60_000;
const DAY = 86_400_000;
const POLICY: RetentionPolicy = {
  userOrdersMs: 30 * DAY,
  simOrdersMs: 60 * MINUTE,
  maxFinishedOrders: 0,
};

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "trader-retention-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const parent = (
  orderId: string,
  trader: string,
  lastUpdate: number,
  status: OrdStatus = OrdStatus.Filled,
) => ({ orderId, trader, lastUpdate, state: { status } }) as ParentOrder;
const child = (of: ParentOrder, status: OrdStatus = OrdStatus.Filled, n = 1) =>
  ({
    orderId: `${of.orderId}-${n}`,
    parentOrderId: of.orderId,
    trader: of.trader,
    state: { status },
  }) as ChildOrder;
const fill = (execId: string, orderId: string, trader: string, time = 0) =>
  ({ execId, orderId, trader, timestamp: time }) as Fill;
const ids = (rows: readonly { orderId: string }[]) =>
  rows.map((r) => r.orderId).sort();

describe("selectExpired", () => {
  const now = 100 * DAY;

  test("users' and simulated orders have their own age limits", () => {
    const parents = [
      parent("user-old", "alice", now - 30 * DAY),
      parent("user", "alice", now - 30 * DAY + 1),
      parent("sim-old", "simclient", now - 60 * MINUTE),
      parent("sim", "simclient", now - 60 * MINUTE + 1),
      parent("working", "simclient", 0, OrdStatus.PartiallyFilled),
    ];
    const children = parents.map((p) => child(p, p.state.status));
    const fills = parents.map((p) => fill(p.orderId, p.orderId, p.trader));
    const expired = selectExpired({ parents, children, fills }, POLICY, now);
    expect(ids(expired.parents)).toEqual(["sim-old", "user-old"]);
    expect(ids(expired.children)).toEqual(["sim-old-1", "user-old-1"]);
    expect(ids(expired.fills)).toEqual(["sim-old", "user-old"]);
  });

  test("an order stays whole while a child is working or kept", () => {
    const a = parent("a", "simclient", 0);
    const b = parent("b", "simclient", 0);
    const children = [
      child(a),
      child(a, OrdStatus.PendingCancel, 2),
      child(b),
      child(b, OrdStatus.Filled, 2),
    ];
    const rows = { parents: [a, b], children, fills: [] };
    const policy = { ...POLICY, maxFinishedOrders: 1 };
    expect(ids(selectExpired(rows, policy, now).parents)).toEqual(["b"]);
    const keep = (c: ChildOrder) => c.orderId === "b-2";
    expect(selectExpired(rows, policy, now, keep).parents).toEqual([]);
  });

  test("over the cap, simulated orders go before users', oldest first", () => {
    const parents = [
      parent("u1", "alice", now - 50),
      parent("s1", "simclient", now - 10),
      parent("u2", "bob", now - 40),
      parent("s2", "simclient", now - 20),
      parent("live", "alice", 0, OrdStatus.New),
    ];
    const removed = (maxFinishedOrders: number) =>
      ids(
        selectExpired(
          { parents, children: [], fills: [] },
          { userOrdersMs: 0, simOrdersMs: 0, maxFinishedOrders },
          now,
        ).parents,
      );
    expect(removed(0)).toEqual([]);
    expect(removed(4)).toEqual([]);
    expect(removed(3)).toEqual(["s2"]);
    expect(removed(2)).toEqual(["s1", "s2"]);
    expect(removed(1)).toEqual(["s1", "s2", "u1"]);
  });

  test("a settlement fill, with no order, goes by its own age", () => {
    const fills = [
      fill("old", "", "", now - 30 * DAY),
      fill("new", "", "", now - DAY),
    ];
    const expired = selectExpired(
      { parents: [], children: [], fills },
      POLICY,
      now,
    );
    expect(expired.fills.map((f) => f.execId)).toEqual(["old"]);
  });

  test("only users' rows are archived, together, by the day they finished", () => {
    const day1 = Date.UTC(2026, 10, 1, 23, 59);
    const user = parent("u", "alice", day1 + DAY);
    const sim = parent("s", "simclient", day1);
    const days = archiveRecords({
      parents: [user, sim],
      children: [child(user), child(sim)],
      fills: [
        fill("f", "u", "alice", day1),
        fill("g", "s", "simclient", day1),
        fill("settle", "", "", day1),
      ],
    });
    expect([...days.keys()].sort()).toEqual(["2026-11-01", "2026-11-02"]);
    expect(days.get("2026-11-02")?.map((r) => r.type)).toEqual([
      "parentOrder",
      "childOrder",
      "fill",
    ]);
    expect(days.get("2026-11-01")).toHaveLength(1);
  });
});

const boot = (
  store: PersistenceStore,
  {
    retention,
    time = T0,
    ...options
  }: {
    retention?: RetentionPolicy;
    time?: number;
    snapshotIntervalMs?: number;
  } = {},
) => {
  const removed: string[] = [];
  const env = setup({ time });
  env.engine.observe({
    removed: (keys) =>
      removed.push(...keys.parentOrders, ...keys.childOrders, ...keys.fills),
  });
  const log: string[] = [];
  const persistence = new TradingPersistence({
    store,
    sim: env.sim,
    engine: env.engine,
    retention,
    log: (m) => log.push(m),
    ...options,
  });
  return {
    ...env,
    persistence,
    plog: log,
    removed,
    report: persistence.recover(),
  };
};
type Env = ReturnType<typeof boot>;

/** Die without a shutdown snapshot (the OS would release the lock). */
const crash = (env: Env) => {
  env.engine.flushJournal();
  env.persistence.stop();
  env.sim.setJournal(undefined);
  env.engine.setJournal(undefined);
  env.persistence.store.close();
};

const archived = (dir: string) =>
  existsSync(join(dir, "archive"))
    ? readdirSync(join(dir, "archive")).flatMap((name) =>
        readFileSync(join(dir, "archive", name), "utf8")
          .trimEnd()
          .split("\n")
          .map((line) => JSON.parse(line)),
      )
    : [];

/** Everything that must not depend on the removed orders. */
const lasting = (env: Env) => {
  const { oms, books, live, tradeCount } = observe(env as never);
  const working = new Set(env.engine.liveOrders().map((o) => o.orderId));
  return {
    books,
    live,
    tradeCount,
    orderSeq: oms.orderSeq,
    positions: oms.positions,
    working: oms.parents.filter((p) => working.has(p.orderId)),
    workingChildren: oms.children.filter((c) => working.has(c.parentOrderId)),
    workingFills: oms.fills.filter((f) => working.has(f.orderId)),
  };
};

const REMOVE_ALL: RetentionPolicy = {
  userOrdersMs: 1,
  simOrdersMs: 1,
  maxFinishedOrders: 0,
};

describe("retention in a running server", () => {
  test("removes finished orders everywhere, and nothing else changes", () => {
    const dir = tempDir();
    const env = boot(new FileStore(dir), { retention: REMOVE_ALL });
    const orders = trade(env as never);
    const before = lasting(env);
    expect(before.working.length).toBe(2);
    const finished = [orders.filled, orders.cancelled];
    const gone = [...env.engine.children.values()].filter((c) =>
      finished.includes(c.parentOrderId),
    );
    env.clock.advance(10);
    env.persistence.snapshot();

    expect(lasting(env)).toEqual(before);
    for (const id of finished) {
      expect(env.engine.getOrder(id)).toBeUndefined();
      expect(env.removed).toContain(id);
    }
    expect(env.engine.children.size).toBe(2);
    const saved = env.sim.gateway.exportState();
    for (const c of gone) {
      expect(saved.clOrdIds).not.toContain(`${c.account}\0${c.orderId}`);
      expect(env.sim.gateway.getOrder(c.exchangeOrderId ?? "")).toBe(
        undefined as never,
      );
    }
    expect(saved.clOrdIds).toHaveLength(2);

    // still linked: the archived fills belong to archived orders
    const rows = archived(dir);
    const of = (type: string) =>
      rows.filter((r) => r.type === type).map((r) => r.row);
    expect(ids(of("parentOrder"))).toEqual([...finished].sort());
    expect(ids(of("childOrder"))).toEqual(ids(gone));
    expect(of("fill").every((f) => f.orderId === orders.filled)).toBe(true);
    expect(of("fill").length).toBeGreaterThan(0);

    // a restart keeps all of it, and the working orders still trade
    env.persistence.close();
    const next = boot(new FileStore(dir), { retention: REMOVE_ALL });
    expect(next.report.reconcile?.discrepancies).toEqual([]);
    expect(next.report.expiredExchangeOrders).toEqual([]);
    expect(lasting(next)).toEqual(before);
    next.rest(AAPL, BookSide.SELL, 171, 200);
    expect(next.status(orders.partial)?.status).toBe(OrdStatus.Filled);
    expect(next.engine.getPosition("ACC-US-01", AAPL)?.quantity).toBe(300);
    const id = next.create({ price: 165 });
    expect([...finished, ...ids(before.working)]).not.toContain(id);
    expect(next.status(id)?.status).toBe(OrdStatus.New);
    expect(archived(dir)).toHaveLength(rows.length);
    next.persistence.close();
  });

  test("after a crash between removing and saving, nothing is lost", () => {
    const dir = tempDir();
    const store = new FileStore(dir);
    const env = boot(store, { retention: REMOVE_ALL });
    trade(env as never);
    const before = lasting(env);
    env.clock.advance(10);
    store.snapshot = () => {
      throw Error("disk full");
    };
    expect(() => env.persistence.snapshot()).toThrow("disk full");
    const first = archived(dir);
    expect(first.length).toBeGreaterThan(0);
    crash(env);

    const next = boot(new FileStore(dir), {
      retention: REMOVE_ALL,
      time: T0 + 10,
    });
    expect(next.report.reconcile?.discrepancies).toEqual([]);
    // trade ids skip to the end of their reserved block after a crash
    expect(lasting(next)).toEqual({
      ...before,
      tradeCount: next.report.tradeSeq,
    });
    expect(next.report.tradeSeq).toBeGreaterThanOrEqual(before.tradeCount);
    // archived again: the same records, so readers drop repeats by id
    const key = (r: { type: string; row: Fill }) =>
      `${r.type} ${r.row.execId ?? r.row.orderId}`;
    expect(new Set(archived(dir).map(key))).toEqual(new Set(first.map(key)));
    next.persistence.close();
  });

  test("nothing is removed if it can't be archived", () => {
    const dir = tempDir();
    const store = new FileStore(dir);
    const env = boot(store, { retention: REMOVE_ALL });
    trade(env as never);
    env.clock.advance(10);
    const before = observe(env as never).oms;
    store.archive = () => {
      throw Error("disk full");
    };
    env.persistence.snapshot();
    expect(observe(env as never).oms).toEqual(before);
    expect(env.plog.join("\n")).toContain("none were removed");
    env.persistence.close();
    const next = boot(new FileStore(dir));
    expect(next.engine.parents.size).toBe(before.parents.length);
    next.persistence.close();
  });

  test("a removed order's clOrdId can be used again", () => {
    const env = boot(new MemoryStore(), { retention: REMOVE_ALL });
    env.rest(AAPL, BookSide.SELL, 171, 500);
    const order = {
      clOrdId: "mine",
      ordType: OrdType.Market,
      quantity: 100,
      side: Side.Buy,
    };
    const create = () =>
      env.engine.createOrder(
        { account: "ACC-US-01", ric: AAPL, ...order },
        { user: "alice" },
      );
    expect(create().ok).toBe(true);
    expect(create().ok).toBe(false);
    env.clock.advance(10);
    env.persistence.snapshot();
    const again = create();
    expect(again.ok && again.value).toBeTruthy();
    expect(env.engine.getPosition("ACC-US-01", AAPL)?.quantity).toBe(200);
    env.persistence.close();
  });

  test("a failed periodic snapshot is logged, and the next one works", async () => {
    const store = new MemoryStore();
    const env = boot(store, { snapshotIntervalMs: 5 });
    const { snapshots } = env.persistence;
    let failures = 0;
    store.snapshot = () => {
      failures++;
      // back to the class's own method
      delete (store as Partial<MemoryStore>).snapshot;
      throw RangeError("Out of memory");
    };
    env.persistence.start();
    for (let i = 0; i < 100 && env.persistence.snapshots === snapshots; i++)
      await Bun.sleep(5);
    expect(failures).toBe(1);
    expect(env.persistence.snapshots).toBeGreaterThan(snapshots);
    expect(env.plog.join("\n")).toContain("snapshot failed, will try again");
    env.persistence.close();
  });
});

describe("the first start with retention", () => {
  const before = (dir: string) => {
    const env = boot(new FileStore(dir));
    trade(env as never);
    const state = { lasting: lasting(env), all: observe(env as never).oms };
    env.persistence.close();
    return state;
  };

  test("backs up the data once, then trims it", () => {
    const dir = tempDir();
    const saved = before(dir);
    const later = { retention: POLICY, time: T0 + 40 * DAY };
    const env = boot(new FileStore(dir), later);
    expect(env.engine.parents.size).toBeLessThanOrEqual(
      saved.all.parents.length,
    );
    expect(lasting(env).positions.map((p) => p.quantity)).toEqual(
      saved.lasting.positions.map((p) => p.quantity),
    );
    expect(env.plog.join("\n")).toContain("retention is new to this data");
    env.persistence.close();
    const backups = readdirSync(join(dir, "backups"));
    expect(backups).toHaveLength(1);

    boot(new FileStore(dir), later).persistence.close();
    expect(readdirSync(join(dir, "backups"))).toEqual(backups);

    // the backup is a data dir of its own, with everything in it
    const copy = new FileStore(join(dir, "backups", backups[0]));
    const oms = copy.load().snapshot?.data.oms as typeof saved.all;
    expect(oms.parents).toEqual(saved.all.parents);
    expect(oms.fills).toEqual(saved.all.fills);
    copy.close();
  });

  test("doesn't start, or trim anything, if the backup fails", () => {
    const dir = tempDir();
    before(dir);
    writeFileSync(join(dir, "backups"), "in the way");
    const files = () => readdirSync(dir).filter((f) => f !== "LOCK");
    const names = files();
    const store = new FileStore(dir);
    expect(() =>
      boot(store, { retention: REMOVE_ALL, time: T0 + DAY }),
    ).toThrow();
    store.close();
    expect(files()).toEqual(names);
  });

  test("without a policy nothing is backed up or removed", () => {
    const dir = tempDir();
    const saved = before(dir);
    const env = boot(new FileStore(dir));
    expect(observe(env as never).oms).toEqual(saved.all);
    env.persistence.close();
    expect(existsSync(join(dir, "backups"))).toBe(false);
  });
});

test("removed rows leave the Vuu tables, attached or not", () => {
  const sink = new TableSink();
  sink.fill({ execId: "E1" });
  sink.fill({ execId: "E2" });
  sink.parentOrder({ orderId: "O-1" });
  sink.removed({ parentOrders: ["O-1"], childOrders: ["none"], fills: ["E1"] });
  const attach = (name: "fills" | "parentOrders", key: string) => {
    const rows = new Set<string>();
    sink.attach(name, {
      columnMap: { [key]: 0 },
      columns: [key],
      insert: (row) => rows.add(String(row[0])),
      updateByKey: () => undefined,
      rowIndexAtKey: (k) => (rows.has(k) ? 0 : -1),
      delete: (k) => rows.delete(k),
    });
    return rows;
  };
  const fills = attach("fills", "execId");
  expect([...fills]).toEqual(["E2"]);
  expect([...attach("parentOrders", "orderId")]).toEqual([]);
  sink.removed({ parentOrders: [], childOrders: [], fills: ["E2", "E3"] });
  expect([...fills]).toEqual([]);
});

test("retention config: off by default, env in days, minutes and orders", () => {
  expect(retentionPolicy(loadPersistenceConfig(undefined, {}))).toBeUndefined();
  expect(
    retentionPolicy(
      loadPersistenceConfig(undefined, {
        TRADER_PERSISTENCE_KEEP_USER_ORDERS_DAYS: "30",
        TRADER_PERSISTENCE_KEEP_SIM_ORDERS_MINUTES: "60",
        PERSISTENCE_KEEP_FINISHED_ORDERS: "50000",
      }),
    ),
  ).toEqual({
    userOrdersMs: 30 * DAY,
    simOrdersMs: 60 * MINUTE,
    maxFinishedOrders: 50_000,
  });
  expect(() =>
    loadPersistenceConfig(undefined, {
      PERSISTENCE_KEEP_FINISHED_ORDERS: "-1",
    }),
  ).toThrow("keepFinishedOrders");
});
