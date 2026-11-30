import { describe, expect, test } from "bun:test";
import {
  ChangeSetStatus,
  LimitChangeAction,
  LimitMetric,
  LimitSetupStatus,
  RejectReason,
} from "@heswell/trading-schemas";
import { createExchangeSimulator, ManualClock } from "@heswell/exchange-sim";
import { createOms } from "../src/engine/OmsService";
import { limitBookFor, limitDefinition } from "../src/limits/LimitBook";
import { LimitTree } from "../src/limits/LimitTree";
import { LimitSetup, type SessionChange } from "../src/limits/LimitSetup";
import { handleLimitsRpc } from "../src/modules/oms/limitsRpc";
import { resolveAccess, TradingRole } from "../src/permissions/access";
import { SEED_ACCOUNTS } from "../src/reference/accounts";

const POS = `ACC-US-01:${LimitMetric.PositionNotional}`;
const QTY = `ACC-US-01:${LimitMetric.OrderQty}`;
const BARC = `ACC-EU-02:${LimitMetric.PositionNotional}:BARC.L`;

const access = (name: string, role: string) =>
  resolveAccess({ name, authorizations: [role] }, SEED_ACCOUNTS);
const riskAdmin = {
  user: "risk-admin",
  access: access("risk-admin", TradingRole.Supervisor),
};
const sam = { user: "sam", access: access("sam", TradingRole.Supervisor) };
const bob = { user: "bob", access: access("bob", TradingRole.Execute) };
const all = () => true;

const fixture = () => {
  let now = 1_700_000_000_000;
  const book = limitBookFor(SEED_ACCOUNTS, [], () => now);
  const setupRows = new Map<string, Record<string, unknown>>();
  const sets = new Map<string, Record<string, unknown>>();
  const changes = new Map<string, Record<string, unknown>>();
  const applied: { changed: string[]; removed: string[] }[] = [];
  let touched = 0;
  const setup = new LimitSetup({
    book,
    clock: () => now,
    sink: {
      limitSetup: (row) =>
        setupRows.set(
          (row as { limitKey: string }).limitKey,
          row as Record<string, unknown>,
        ),
      limitChangeSet: (row) =>
        sets.set(
          (row as { changeSetId: string }).changeSetId,
          row as Record<string, unknown>,
        ),
      limitChange: (row) =>
        changes.set(
          (row as { changeId: string }).changeId,
          row as Record<string, unknown>,
        ),
      deleteRow: (table, key) =>
        (table === "limitSetup" ? setupRows : changes).delete(key),
    },
    onApplied: (changed, removed) => applied.push({ changed, removed }),
    onStateChange: () => touched++,
  });
  setup.publishAll();
  const values = (limitKey: string, o: Record<string, unknown> = {}) => ({
    ...setupRows.get(limitKey),
    ...o,
  });
  const edit = (
    limitKey: string,
    o: Record<string, unknown>,
  ): SessionChange => ({
    action: "editCell",
    key: limitKey,
    values: values(limitKey, o),
  });
  return {
    book,
    setup,
    setupRows,
    sets,
    changes,
    applied,
    edit,
    touched: () => touched,
    advance: (ms: number) => {
      now += ms;
    },
  };
};

describe("limit setup rows", () => {
  test("each limit with Warn % and Hard % of its limit", () => {
    const { setupRows } = fixture();
    expect(setupRows.get(POS)).toMatchObject({
      entityId: "ACC-US-01",
      entityType: "ACCOUNT",
      parentId: "EQ-US",
      metric: LimitMetric.PositionNotional,
      warnPct: 80,
      hardPct: 110,
      status: LimitSetupStatus.Active,
      changeSetId: "",
    });
    expect(setupRows.get(QTY)).toMatchObject({ warnPct: 80, hardPct: 100 });
  });
});

describe("saving a session as a change set", () => {
  test("needs a reason and a supervisor", () => {
    const { setup, edit } = fixture();
    const change = edit(POS, { soft: 12_000_000 });
    const noReason = setup.save([change], riskAdmin, all);
    expect(noReason.ok).toBe(false);
    setup.stageReason("bob", "more room");
    const trader = setup.save([change], bob, all);
    expect(trader.ok).toBe(false);
    if (!trader.ok) expect(trader.reason).toBe(RejectReason.PermissionDenied);
  });

  test("locks its rows as Pending, showing what it proposes", () => {
    const { setup, edit, setupRows, sets, changes, book, touched } = fixture();
    const before = book.limits.get(POS)?.soft;
    setup.stageReason("risk-admin", "Q4 rebalance");
    const saved = setup.save(
      [edit(POS, { soft: 12_000_000 }), edit(QTY, { warnPct: 75 })],
      riskAdmin,
      all,
    );
    if (!saved.ok) throw Error(saved.text);
    expect(saved.value.changeSetId).toBe("1");
    expect(sets.get("1")).toMatchObject({
      maker: "risk-admin",
      reason: "Q4 rebalance",
      status: ChangeSetStatus.Pending,
      changes: 2,
      entities: "ACC-US-01",
    });
    expect(setupRows.get(POS)).toMatchObject({
      status: LimitSetupStatus.Pending,
      changeSetId: "1",
      pendingAction: LimitChangeAction.Edit,
      soft: 12_000_000,
      wasSoft: before,
      wasWarnPct: 0,
      note: "set #1 · risk-admin",
    });
    expect(changes.get(`1:${QTY}:warnPct`)).toMatchObject({
      field: "warnPct",
      was: "80",
      now: "75",
    });
    // the limit in force is unchanged until approved
    expect(book.limits.get(POS)?.soft).toBe(before as number);
    expect(setup.lockOf(POS)).toMatch(/change set #1/);
    expect(touched()).toBe(1);
  });

  test("a row with nothing changed is left out; nothing at all is refused", () => {
    const { setup, edit } = fixture();
    setup.stageReason("risk-admin", "x");
    const saved = setup.save([edit(POS, {})], riskAdmin, all);
    expect(saved.ok).toBe(false);
    if (!saved.ok) expect(saved.text).toBe("nothing to save");
  });

  test("a locked row can't be in another set", () => {
    const { setup, edit } = fixture();
    setup.stageReason("risk-admin", "one");
    setup.save([edit(POS, { soft: 12_000_000 })], riskAdmin, all);
    setup.stageReason("risk-admin", "two");
    const again = setup.save([edit(POS, { soft: 13_000_000 })], riskAdmin, all);
    expect(again.ok).toBe(false);
  });

  test("not valid values are refused", () => {
    const { setup, edit } = fixture();
    setup.stageReason("risk-admin", "x");
    const saved = setup.save([edit(POS, { warnPct: 120 })], riskAdmin, all);
    expect(saved.ok).toBe(false);
    if (!saved.ok) expect(saved.text).toMatch(/Warn %/);
  });
});

describe("approving a change set", () => {
  test("by a supervisor other than the maker: it applies at once", () => {
    const { setup, edit, book, setupRows, sets, applied } = fixture();
    setup.stageReason("risk-admin", "Q4");
    setup.save([edit(POS, { soft: 12_000_000 })], riskAdmin, all);
    const own = setup.approve("1", riskAdmin, all);
    expect(own.ok).toBe(false);
    const trader = setup.approve("1", bob, all);
    expect(trader.ok).toBe(false);
    const approved = setup.approve("1", sam, all, "ok");
    if (!approved.ok) throw Error(approved.text);
    expect(book.limits.get(POS)).toMatchObject({
      soft: 12_000_000,
      warning: 9_600_000,
      hard: 13_200_000,
    });
    expect(sets.get("1")).toMatchObject({
      status: ChangeSetStatus.Approved,
      checker: "sam",
      comment: "ok",
    });
    expect(setupRows.get(POS)).toMatchObject({
      status: LimitSetupStatus.Active,
      soft: 12_000_000,
      wasSoft: 0,
    });
    expect(applied).toEqual([{ changed: [POS], removed: [] }]);
  });

  test("a new limit and a removal", () => {
    const { setup, edit, book, setupRows } = fixture();
    setup.stageReason("risk-admin", "carve-out");
    const saved = setup.save(
      [
        {
          action: "addRow",
          key: BARC,
          values: {
            limitKey: BARC,
            entityId: "ACC-EU-02",
            metric: LimitMetric.PositionNotional,
            ric: "BARC.L",
            soft: 3_500_000,
          },
        },
        { action: "deleteRow", key: QTY, values: {} },
      ],
      riskAdmin,
      all,
    );
    if (!saved.ok) throw Error(saved.text);
    expect(setupRows.get(BARC)).toMatchObject({
      status: LimitSetupStatus.Pending,
      pendingAction: LimitChangeAction.New,
      scope: "PER_RIC",
      warnPct: 80,
      hardPct: 110,
    });
    expect(setupRows.get(QTY)?.pendingAction).toBe(LimitChangeAction.Remove);
    expect(book.limits.has(BARC)).toBe(false);
    expect(edit).toBeDefined();

    const approved = setup.approve("1", sam, all);
    if (!approved.ok) throw Error(approved.text);
    expect(book.limits.get(BARC)?.hard).toBeCloseTo(3_850_000);
    expect(book.limits.has(QTY)).toBe(false);
    expect(setupRows.has(QTY)).toBe(false);
  });

  test("only some changes: the rest are dropped", () => {
    const { setup, edit, book, sets, setupRows } = fixture();
    setup.stageReason("risk-admin", "two");
    setup.save(
      [edit(POS, { soft: 12_000_000 }), edit(QTY, { soft: 60_000 })],
      riskAdmin,
      all,
    );
    const approved = setup.approve("1", sam, all, "", [POS]);
    if (!approved.ok) throw Error(approved.text);
    expect(book.limits.get(POS)?.soft).toBe(12_000_000);
    expect(book.limits.get(QTY)?.soft).not.toBe(60_000);
    expect(sets.get("1")?.changes).toBe(1);
    expect(String(sets.get("1")?.comment)).toMatch(/not approved/);
    expect(setup.lockOf(QTY)).toBeUndefined();
    // the dropped limit's row unlocks
    expect(setupRows.get(QTY)).toMatchObject({
      status: LimitSetupStatus.Active,
      changeSetId: "",
      pendingAction: "",
    });
  });

  test("rejected by a checker, or withdrawn by its maker: rows unlock", () => {
    const { setup, edit, setupRows } = fixture();
    setup.stageReason("risk-admin", "one");
    setup.save([edit(POS, { soft: 12_000_000 })], riskAdmin, all);
    expect(setup.reject("1", riskAdmin, all).ok).toBe(false);
    expect(setup.reject("1", sam, all, "too much").ok).toBe(true);
    expect(setupRows.get(POS)?.status).toBe(LimitSetupStatus.Active);

    setup.stageReason("risk-admin", "two");
    setup.save([edit(POS, { soft: 11_000_000 })], riskAdmin, all);
    expect(setup.withdraw("2", sam, all).ok).toBe(false);
    expect(setup.withdraw("2", riskAdmin, all).ok).toBe(true);
    expect(setup.lockOf(POS)).toBeUndefined();
  });
});

describe("persisted with the OMS", () => {
  const oms = () => {
    const clock = new ManualClock(Date.UTC(2026, 10, 30, 15));
    const sim = createExchangeSimulator({
      clock: clock.now,
      config: { instruments: "AAPL.OQ", mmRate: 0, takerRate: 0 },
    });
    return createOms(sim.gateway, {
      clock: clock.now,
      config: { flowRate: 0, clientBots: "" },
      rics: ["AAPL.OQ"],
      log: () => {},
    });
  };
  const supervisor = (name: string) => ({
    name,
    authorizations: [TradingRole.Supervisor],
  });

  test("an approved set survives a restart, through the RPCs", () => {
    const a = oms();
    const key = POS;
    const reason = handleLimitsRpc(
      a,
      "setLimitChangeReason",
      { reason: "Q4" },
      supervisor("risk-admin"),
    );
    expect(reason.type).toBe("SUCCESS_RESULT");
    const row = a.limitSetup.row(key) ?? {};
    const saved = a.limitSetup.save(
      [{ action: "editCell", key, values: { ...row, soft: 12_000_000 } }],
      { user: "risk-admin", access: a.accessFor(supervisor("risk-admin")) },
      () => true,
    );
    if (!saved.ok) throw Error(saved.text);
    const approved = handleLimitsRpc(
      a,
      "approveLimitChanges",
      { changeSetId: "1" },
      supervisor("sam"),
    );
    expect(approved.type).toBe("SUCCESS_RESULT");
    expect(a.engine.limits.limits.get(key)?.soft).toBe(12_000_000);

    const state = a.engine.exportState();
    const b = oms();
    expect(b.engine.limits.limits.get(key)?.soft).not.toBe(12_000_000);
    b.engine.restoreState(state);
    expect(b.engine.limits.limits.get(key)?.soft).toBe(12_000_000);
    expect(b.limitSetup.changeSets.get("1")?.status).toBe(
      ChangeSetStatus.Approved,
    );
  });

  test("setLimitChangeReason needs a supervisor", () => {
    const a = oms();
    const result = handleLimitsRpc(
      a,
      "setLimitChangeReason",
      { reason: "x" },
      { name: "bob", authorizations: [TradingRole.Execute] },
    );
    expect(result.type).toBe("ERROR_RESULT");
  });
});

describe("caps", () => {
  const add = (
    entityId: string,
    metric: LimitMetric,
    soft: number,
  ): SessionChange => {
    const key = `${entityId}:${metric}`;
    return {
      action: "addRow",
      key,
      values: { limitKey: key, entityId, metric, soft },
    };
  };
  const { DailyLoss } = LimitMetric;
  type Setup = ReturnType<typeof fixture>["setup"];
  const save = (setup: Setup, ...changes: SessionChange[]) => {
    setup.stageReason("risk-admin", "caps");
    return setup.save(changes, riskAdmin, all);
  };
  const saved = (setup: Setup, ...changes: SessionChange[]) => {
    const result = save(setup, ...changes);
    if (!result.ok) throw Error(result.text);
    return result.value.changeSetId;
  };

  test("a value above its parent's cap can't be saved; the set's own changes count", () => {
    const { setup } = fixture();
    const approved = setup.approve(
      saved(setup, add("EQ-ASIA", DailyLoss, 1_000_000)),
      sam,
      all,
    );
    expect(approved.ok).toBe(true);
    const over = add("ACC-ASIA-03", DailyLoss, 1_200_000);
    expect(save(setup, over)).toMatchObject({
      ok: false,
      text: "ACC-ASIA-03:DAILY_LOSS: Daily loss is above the EQ-ASIA cap of 1,000,000",
    });
    const raise: SessionChange = {
      action: "editCell",
      key: "EQ-ASIA:DAILY_LOSS",
      values: { ...setup.row("EQ-ASIA:DAILY_LOSS"), soft: 1_500_000 },
    };
    expect(save(setup, over, raise).ok).toBe(true);
  });

  test("approving checks the caps again: another set can have changed them", () => {
    const { setup, book } = fixture();
    const account = saved(setup, add("ACC-ASIA-03", DailyLoss, 1_200_000));
    const desk = saved(setup, add("EQ-ASIA", DailyLoss, 1_000_000));
    expect(setup.approve(desk, sam, all).ok).toBe(true);
    expect(setup.approve(account, sam, all)).toMatchObject({
      ok: false,
      text: expect.stringMatching(/above the EQ-ASIA cap/),
    });
    expect(setup.changeSets.get(account)?.status).toBe(ChangeSetStatus.Pending);
    expect(book.limits.has("ACC-ASIA-03:DAILY_LOSS")).toBe(false);
  });

  test("a limit already over its cap doesn't stop other changes", () => {
    const { setup, book, edit } = fixture();
    for (const [entityId, soft] of [
      ["EQ-US", 1_000],
      ["ACC-US-01", 2_000],
    ] as const) {
      book.set(limitDefinition(entityId, DailyLoss, soft));
    }
    expect(save(setup, edit(QTY, { warnPct: 75 })).ok).toBe(true);
    expect(
      save(setup, {
        action: "editCell",
        key: "ACC-US-01:DAILY_LOSS",
        values: { ...setup.row("ACC-US-01:DAILY_LOSS"), soft: 3_000 },
      }).ok,
    ).toBe(false);
  });
});

describe("limitTree rows", () => {
  const treeFixture = () => {
    const f = fixture();
    const rows = new Map<string, Record<string, unknown>>();
    let writes = 0;
    let now = 1_700_000_000_000;
    const tree = new LimitTree({
      book: f.book,
      clock: () => now,
      setupRows: () => f.setup.rows(),
      isEnabled: (account) => account !== "ACC-ASIA-03",
      sink: {
        limitTree: (row) => {
          writes += 1;
          const values = row as Record<string, unknown>;
          rows.set(String(values.nodeId), values);
        },
        deleteRow: (_table, key) => rows.delete(key),
      },
    });
    tree.refresh();
    return {
      ...f,
      tree,
      rows,
      writes: () => writes,
      at: (time: number) => {
        now = time;
        tree.tick(time);
      },
    };
  };

  test("own and inherited values, each row after its parent", () => {
    const { rows, book, tree, writes } = treeFixture();
    book.set(limitDefinition("FIRM", LimitMetric.OrderRate, 300));
    const before = writes();
    tree.refresh();
    expect(writes() - before).toBe(book.entities.size);
    tree.refresh();
    expect(writes() - before).toBe(book.entities.size);
    expect([...rows.keys()][0]).toBe("FIRM");
    expect(rows.get("ACC-US-01")).toMatchObject({
      parentId: "EQ-US",
      label: "ACC-US-01 · US Flow",
      enabled: true,
      orderQty: book.limits.get(QTY)?.soft,
      orderQtyEff: book.limits.get(QTY)?.soft,
      orderRate: null,
      orderRateEff: 300,
    });
    expect(rows.get("ACC-ASIA-03")?.enabled).toBe(false);
  });

  test("a pending carve-out adds a row, counted up to the Firm; rejecting deletes it", () => {
    const { rows, setup, tree } = treeFixture();
    setup.stageReason("risk-admin", "carve-out");
    const saved = setup.save(
      [
        {
          action: "addRow",
          key: BARC,
          values: {
            limitKey: BARC,
            entityId: "ACC-EU-02",
            metric: LimitMetric.PositionNotional,
            ric: "BARC.L",
            soft: 3_500_000,
          },
        },
      ],
      riskAdmin,
      all,
    );
    if (!saved.ok) throw Error(saved.text);
    tree.refresh();
    expect(rows.get("ACC-EU-02:BARC.L")).toMatchObject({
      parentId: "ACC-EU-02",
      entityType: "RIC",
      positionNotional: 3_500_000,
      positionNotionalState: "PENDING_NEW",
      orderQty: null,
      orderQtyEff: null,
    });
    for (const id of ["ACC-EU-02", "EQ-EU", "FIRM"]) {
      expect(rows.get(id)?.pending).toBe(1);
    }
    expect(rows.get("EQ-US")?.pending).toBe(0);
    setup.reject(saved.value.changeSetId, sam, all);
    tree.refresh();
    expect(rows.has("ACC-EU-02:BARC.L")).toBe(false);
    expect(rows.get("FIRM")?.pending).toBe(0);
  });

  test("a limit that starts later applies to those below from its date", () => {
    const { rows, book, tree, at } = treeFixture();
    const from = 1_700_000_100_000;
    book.set(
      limitDefinition("EQ-US", LimitMetric.OrderRate, 50, {
        effectiveFrom: from,
      }),
    );
    tree.refresh();
    expect(rows.get("EQ-US")).toMatchObject({
      orderRate: 50,
      orderRateState: "SCHEDULED",
    });
    expect(rows.get("ACC-US-01")?.orderRateEff).toBeNull();
    at(from);
    expect(rows.get("ACC-US-01")?.orderRateEff).toBe(50);
  });
});
