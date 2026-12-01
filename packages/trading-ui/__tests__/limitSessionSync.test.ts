import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { LimitMetric, newCapBreaches } from "@heswell/trading-schemas";
import {
  createTradingTestData,
  setCurrentUser,
} from "@heswell/trading-test-data";
// before vuu-data-editing: vuu-table-extras has an import cycle
import { withSessionAddRowKey } from "../src";
import { EditSession } from "@vuu-ui/vuu-data-editing";
import type { DataSource } from "@vuu-ui/vuu-data-types";
import { Range } from "@vuu-ui/vuu-utils";
import {
  changedLimitValues,
  LimitSessionSync,
  listValueChanges,
  type SetupRow,
  setupLimitValues,
  treeValueChanges,
  filterBlockEdits,
} from "../src/components/Limits/limitSessionSync";

const user = { name: "risk-admin", authorizations: ["trading-supervisor"] };
setCurrentUser(user);
const td = createTradingTestData({
  seed: 5,
  exchange: { activeInstruments: 3 },
  oms: { flowRate: 0 },
  manualClock: true,
});
afterAll(() => td.dispose());

const RANGE = Range(0, 200);
const QTY = "ACC-US-01:ORDER_QTY";

const openSession = async (tableName: "limitSetup" | "limitTree") => {
  const source = td.oms.createDataSource(tableName) as unknown as DataSource;
  await source.subscribe({ range: RANGE }, () => undefined);
  const session = new EditSession({
    dataSource: withSessionAddRowKey(source),
  });
  const ds = await session.begin();
  await ds.subscribe({ range: RANGE }, () => undefined);
  return { session, source };
};

describe("the Tree's and List's edit sessions", () => {
  let list: EditSession;
  let tree: EditSession;
  let sync: LimitSessionSync;
  let rows: Map<string, SetupRow>;
  let added: Map<string, SetupRow>;
  let errors: unknown[];
  let sources: DataSource[];

  beforeEach(async () => {
    setCurrentUser(user);
    const opened = [
      await openSession("limitSetup"),
      await openSession("limitTree"),
    ];
    [list, tree] = opened.map((o) => o.session) as [EditSession, EditSession];
    sources = opened.map((o) => o.source);
    rows = new Map(
      [...td.omsService.limitSetup.rows()].map((r) => [
        String(r.limitKey),
        { ...r } as unknown as SetupRow,
      ]),
    );
    added = new Map();
    errors = [];
    sync = new LimitSessionSync({
      list,
      tree,
      rows: () => rows,
      added,
      onError: (e) => errors.push(e),
    });
  });
  afterEach(async () => {
    await sync.idle();
    sync.stop();
    await list.end(false);
    await tree.end(false);
    for (const source of sources) source.unsubscribe();
  });

  const own = () => Number(rows.get(QTY)?.soft);
  const edit = (value: number | null, previous: number | null = own()) =>
    tree.commit("ACC-US-01", "orderQty", previous, value as number, true);
  const listChanges = () => Object.fromEntries(listValueChanges(list, added));
  const treeChanges = () =>
    Object.fromEntries(treeValueChanges(tree, sync.treeAdded));

  test("an edit, the same cell again, and undo all reach the List", async () => {
    await edit(40_000);
    await sync.idle();
    expect(listChanges()).toEqual({ [QTY]: 40_000 });
    // vuu tells nobody of this one: the cell was edited already
    await edit(30_000, 40_000);
    await sync.idle();
    expect(listChanges()).toEqual({ [QTY]: 30_000 });
    await tree.undoLastChange();
    await sync.idle();
    expect(listChanges()).toEqual({ [QTY]: 40_000 });
    await tree.undoLastChange();
    await sync.idle();
    expect(list.editState).toBe("clean");
    expect(errors).toEqual([]);
  });

  test("clearing a value removes the limit; undo keeps its Warn % edit", async () => {
    await list.commit(
      QTY,
      "warnPct",
      rows.get(QTY)?.warnPct as number,
      70,
      true,
    );
    // a row ticked in the List isn't removed with it
    await list.dataSource?.select?.({
      type: "SELECT_ROW",
      rowKey: "ACC-US-02:ORDER_QTY",
      preserveExistingSelection: false,
    } as never);
    await edit(null);
    await sync.idle();
    expect(listChanges()).toEqual({ [QTY]: null });
    expect(list.changedRowKeys).toEqual([QTY]);
    await tree.undoLastChange();
    await sync.idle();
    expect(list.getRowAction(QTY)).toBe("editCell");
    expect(list.getEditedValues(QTY)).toEqual({ warnPct: 70 });
    expect(list.deleteCount).toBe(0);
    expect(errors).toEqual([]);
  });

  test("a value first set in the Tree adds a limit, cleared removes it", async () => {
    const key = "EQ-US:ORDER_QTY";
    expect(rows.has(key)).toBe(false);
    for (const [previous, value] of [
      [null, 90_000],
      [90_000, 80_000],
    ]) {
      await tree.commit("EQ-US", "orderQty", previous as number, value, true);
      await sync.idle();
      expect(listChanges()).toEqual({ [key]: value });
    }
    expect(added.get(key)).toMatchObject({
      scope: "PER_ORDER",
      warnPct: 80,
      hardPct: 100,
      currency: "",
    });
    await list.commit(key, "warnPct", 80, 60, true);
    await tree.commit("EQ-US", "orderQty", 80_000, null as never, true);
    await sync.idle();
    expect(list.changedRowKeys).toEqual([]);
    await tree.undoLastChange();
    await sync.idle();
    expect(listChanges()).toEqual({ [key]: 80_000 });
    expect(added.get(key)?.warnPct).toBe(60);
    expect(errors).toEqual([]);
  });

  test("the List's edits, removals and new carve-outs reach the Tree", async () => {
    await list.commit(QTY, "soft", own(), 12_000, true);
    const carveOut = {
      limitKey: "ACC-US-01:POSITION_NOTIONAL:BARC.L",
      entityId: "ACC-US-01",
      metric: LimitMetric.PositionNotional,
      scope: "PER_RIC",
      ric: "BARC.L",
      period: rows.get("ACC-US-01:POSITION_NOTIONAL")?.period ?? "INTRADAY",
      currency: "USD",
      warnPct: 80,
      soft: 500_000,
      hardPct: 110,
    };
    expect((await list.addRow(carveOut)).type).toBe("SUCCESS_RESULT");
    added.set(carveOut.limitKey, carveOut);
    await sync.toTree();
    await sync.idle();
    expect(errors).toEqual([]);
    expect(treeChanges()).toEqual(listChanges());
    expect(tree.getRowAction("ACC-US-01:BARC.L")).toBe("addRow");
    // not the user's edits, so Ctrl+Z in the Tree leaves them
    expect(tree.canUndo).toBe(false);

    await list.undoRowChange(carveOut.limitKey, "addRow");
    added.delete(carveOut.limitKey);
    await list.commit(QTY, "soft", own(), own(), true);
    await sync.toTree();
    await sync.idle();
    expect(tree.changedRowKeys).toEqual([]);
    expect(tree.editState).toBe("clean");
    expect(sync.treeAdded.size).toBe(0);
  });

  test("a late Tree copy doesn't undo a newer List edit", async () => {
    const ds = tree.dataSource as DataSource;
    const editCell = ds.editCell;
    let answer = () => {};
    const slow = new Promise<void>((resolve) => {
      answer = resolve;
    });
    ds.editCell = async (...args) => {
      await slow;
      return editCell?.call(ds, ...args) as never;
    };
    void edit(40_000);
    const other = "ACC-US-02:ORDER_QTY";
    await list.commit(
      other,
      "soft",
      rows.get(other)?.soft as number,
      7_000,
      true,
    );
    answer();
    await sync.idle();
    expect(listChanges()).toEqual({ [QTY]: 40_000, [other]: 7_000 });
    await sync.toTree();
    expect(treeChanges()).toEqual(listChanges());
  });

  test("a value the Tree refuses isn't copied", async () => {
    await edit(0);
    await sync.idle();
    expect(tree.invalidCount).toBe(1);
    expect(list.editState).toBe("clean");
    expect(errors).toEqual([]);
  });

  test("undoing a row undoes its limits in both", async () => {
    await edit(40_000);
    await sync.idle();
    await list.commit(
      QTY,
      "warnPct",
      rows.get(QTY)?.warnPct as number,
      70,
      true,
    );
    await sync.undoNode("ACC-US-01");
    await sync.idle();
    expect(tree.changedRowKeys).toEqual([]);
    expect(list.changedRowKeys).toEqual([]);
  });

  test("a refused copy is reported, leaves both as they are, and is tried again after a change", async () => {
    await edit(40_000);
    await sync.idle();
    const ds = list.dataSource as DataSource;
    const editCell = ds.editCell;
    let refuse = true;
    ds.editCell = async (...args) =>
      refuse && args[2] === 30_000
        ? { type: "ERROR_RESULT", errorMessage: "no" }
        : (editCell?.call(ds, ...args) as never);
    await edit(30_000, 40_000);
    await sync.idle();
    expect(errors).toHaveLength(1);
    expect(sync.failedKeys).toEqual([QTY]);
    expect(listChanges()).toEqual({ [QTY]: 40_000 });
    expect(list.invalidCount).toBe(0);
    // the Tree keeps what was typed, whichever way the next copy goes
    await sync.toTree();
    await sync.toList();
    expect(treeChanges()).toEqual({ [QTY]: 30_000 });
    expect(errors).toHaveLength(1);
    refuse = false;
    await edit(20_000, 30_000);
    await sync.idle();
    expect(sync.failedKeys).toEqual([]);
    expect(listChanges()).toEqual({ [QTY]: 20_000 });
  });
});

test("a block edit leaves out the cells that can't be edited", async () => {
  const committed: string[] = [];
  const session = {
    commitChange: async (edits: { key: string }[]) => {
      committed.push(...edits.map((e) => e.key));
      return { type: "SUCCESS_RESULT" as const, data: undefined };
    },
  } as unknown as Pick<EditSession, "commitChange">;
  const edits = ["A", "B"].map((key) => ({
    key,
    column: "orderQty",
    previous: 1,
    value: 2,
  }));
  filterBlockEdits(session, (nodeId) => nodeId === "A");
  await session.commitChange(edits);
  filterBlockEdits(session, (nodeId) => nodeId === "B");
  await session.commitChange(edits);
  expect(committed).toEqual(["A", "B"]);
});

test("a session's changes are checked against the caps", () => {
  const setup = new Map(
    [...td.omsService.limitSetup.rows()].map((r) => [
      String(r.limitKey),
      { ...r } as unknown as SetupRow,
    ]),
  );
  const base = setupLimitValues(
    setup.values(),
    [
      { entityId: "FIRM", parentId: "" },
      { entityId: "EQ-US", parentId: "FIRM" },
      { entityId: "ACC-US-01", parentId: "EQ-US" },
    ],
    Date.now(),
  );
  const own = Number(setup.get("ACC-US-01:NET_DELTA")?.soft);
  const breaches = (cap: number) =>
    newCapBreaches(
      base,
      base.with(
        changedLimitValues(
          new Map([["EQ-US:NET_DELTA", cap]]),
          setup,
          Date.now(),
        ),
      ),
    );
  expect(breaches(own)).toEqual([]);
  expect(breaches(own - 1)).toMatchObject([
    {
      limitKey: "ACC-US-01:NET_DELTA",
      cap: { entityId: "EQ-US", value: own - 1 },
    },
  ]);
});
