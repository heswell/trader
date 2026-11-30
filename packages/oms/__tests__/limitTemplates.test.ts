import { describe, expect, test } from "bun:test";
import { createExchangeSimulator, ManualClock } from "@heswell/exchange-sim";
import {
  compareWithLimitTemplate,
  LimitMetric,
  LimitPeriod,
  LimitSetupStatus,
  LimitTemplateMatch,
  limitTemplateIdOf,
} from "@heswell/trading-schemas";
import { createOms } from "../src/engine/OmsService";
import { parseLimitTemplates } from "../src/limits/LimitTemplates";
import type { SessionChange } from "../src/limits/LimitSetup";
import { handleLimitsRpc } from "../src/modules/oms/limitsRpc";
import { TradingRole } from "../src/permissions/access";

const CONFIG =
  "Prop trader:ORDER_QTY=20000,Prop trader:DAILY_LOSS=1000000,Sim client:ORDER_RATE=5";
const ACC = "ACC-US-02";
const QTY = `${ACC}:${LimitMetric.OrderQty}`;
const LOSS = `${ACC}:${LimitMetric.DailyLoss}`;

const supervisor = (name: string) => ({
  name,
  authorizations: [TradingRole.Supervisor],
});

const fixture = (limitTemplates = CONFIG) => {
  const clock = new ManualClock();
  const sim = createExchangeSimulator({
    clock: clock.now,
    config: { activeInstruments: 1 },
  });
  const oms = createOms(sim.gateway, {
    clock: clock.now,
    config: { flowRate: 0, clientBots: "", limitTemplates },
    rics: ["AAPL.OQ"],
    log: () => {},
  });
  const rows = new Map<string, Record<string, unknown>>();
  for (const name of [
    "limitTemplates",
    "limitTemplateLimits",
    "limitTemplateUses",
  ] as const) {
    const write = (row: object) =>
      rows.set(
        `${name}/${Object.values(row)[0]}`,
        row as Record<string, unknown>,
      );
    if (name === "limitTemplates") oms.tables.limitTemplate = write;
    else if (name === "limitTemplateLimits")
      oms.tables.limitTemplateLimit = write;
    else oms.tables.limitTemplateUse = write;
  }
  oms.limitTemplates.publishAll();
  const actor = (name: string) => ({
    user: name,
    access: oms.accessFor(supervisor(name)),
  });
  /** Saves changes as risk-admin, applying Prop trader to ACC, as sam approves. */
  const applyTemplate = (
    changes: SessionChange[],
    limitKeys?: string[],
    templates = `prop-trader:${ACC}`,
  ) => {
    const staged = handleLimitsRpc(
      oms,
      "setLimitChangeReason",
      { reason: "apply", templates },
      supervisor("risk-admin"),
    );
    expect(staged.type).toBe("SUCCESS_RESULT");
    const saved = oms.limitSetup.save(changes, actor("risk-admin"), () => true);
    if (!saved.ok) throw Error(saved.text);
    const approve = () =>
      oms.limitSetup.approve(
        saved.value.changeSetId,
        actor("sam"),
        () => true,
        "",
        limitKeys,
      );
    return { approve, set: saved.value };
  };
  return { actor, applyTemplate, oms, rows, templates: oms.limitTemplates };
};

const newLimit = (metric: LimitMetric, soft: number): SessionChange => ({
  action: "addRow",
  key: `${ACC}:${metric}`,
  values: { entityId: ACC, metric, soft },
});

const add = (
  template: string,
  metric: string,
  values: Record<string, unknown> = {},
): SessionChange => ({
  action: "addRow",
  key: `${limitTemplateIdOf(template)}:${metric}`,
  values: { template, metric, soft: 100, ...values },
});

describe("parseLimitTemplates", () => {
  test("names, limits and their defaults", () => {
    const [prop, sim] = parseLimitTemplates(CONFIG);
    expect(prop).toMatchObject({
      templateId: "prop-trader",
      name: "Prop trader",
    });
    expect(prop.limits).toMatchObject([
      { metric: "ORDER_QTY", warnPct: 80, soft: 20_000, hardPct: 100 },
      { metric: "DAILY_LOSS", period: "DAY", hardPct: 110 },
    ]);
    expect(sim.limits).toHaveLength(1);
    expect(parseLimitTemplates("")).toEqual([]);
  });

  test("refuses what it can't read", () => {
    expect(() => parseLimitTemplates("Prop:NOPE=1")).toThrow(/metric of/);
    expect(() => parseLimitTemplates("Prop:ORDER_QTY=0")).toThrow(/above 0/);
    expect(() =>
      parseLimitTemplates("Prop:ORDER_QTY=1,prop:ORDER_QTY=2"),
    ).toThrow(/twice/);
  });
});

describe("compareWithLimitTemplate", () => {
  const [{ limits }] = parseLimitTemplates(CONFIG);
  const same = {
    period: LimitPeriod.None,
    warnPct: 80,
    soft: 20_000,
    hardPct: 100,
    status: LimitSetupStatus.Active,
  };
  const compare = (current?: typeof same | object) =>
    compareWithLimitTemplate(ACC, limits.slice(0, 1), () =>
      current ? { ...same, ...current } : undefined,
    )[0];

  test("same, missing, different and locked", () => {
    expect(compare({})).toMatchObject({
      limitKey: QTY,
      match: LimitTemplateMatch.Same,
    });
    expect(compare().match).toBe(LimitTemplateMatch.Missing);
    expect(compare({ soft: 1, warnPct: 70 })).toMatchObject({
      match: LimitTemplateMatch.Differs,
      fields: ["warnPct", "soft"],
    });
    expect(compare({ status: LimitSetupStatus.Temporary }).match).toBe(
      LimitTemplateMatch.Locked,
    );
  });

  test("percentages compare to the 2 decimals limits keep", () => {
    const [line] = compareWithLimitTemplate(
      ACC,
      [{ ...limits[0], warnPct: 33.333 }],
      () => ({ ...same, warnPct: 33.33 }),
    );
    expect(line.match).toBe(LimitTemplateMatch.Same);
  });
});

describe("changing templates", () => {
  test("create one, or copy one; names are unique; needs a supervisor", () => {
    const { actor, oms, rows, templates } = fixture();
    const copy = templates.create("Prop, tight", actor("sam"), "prop-trader");
    if (!copy.ok) throw Error(copy.text);
    expect(rows.get("limitTemplates/prop-tight")).toMatchObject({
      limits: 2,
      updatedBy: "sam",
    });
    // a copy: changing it leaves the original alone
    templates.save(
      [
        {
          action: "editCell",
          key: "prop-tight:ORDER_QTY",
          values: { soft: 5 },
        },
      ],
      actor("sam"),
    );
    expect(templates.templates.get("prop-trader")?.limits[0].soft).toBe(20_000);
    expect(templates.create("PROP trader", actor("sam")).ok).toBe(false);
    expect(templates.create("!!", actor("sam")).ok).toBe(false);
    expect(templates.create("x", actor("sam"), "nope").ok).toBe(false);
    expect(
      handleLimitsRpc(
        oms,
        "createLimitTemplate",
        { name: "Bob's" },
        { name: "bob", authorizations: [TradingRole.Execute] },
      ).type,
    ).toBe("ERROR_RESULT");
  });

  test("edits, adds and removes limits without changing any account", () => {
    const { actor, oms, rows, templates } = fixture();
    const before = JSON.stringify([...oms.engine.limits.limits]);
    const deleted: string[] = [];
    oms.tables.deleteRow = (_table, key) => deleted.push(key);
    const saved = templates.save(
      [
        {
          action: "editCell",
          key: "prop-trader:ORDER_QTY",
          values: { soft: 30_000 },
        },
        { action: "deleteRow", key: "prop-trader:DAILY_LOSS", values: {} },
        add("Prop trader", "NET_DELTA"),
      ],
      actor("risk-admin"),
    );
    expect(saved.ok).toBe(true);
    expect(
      templates.templates
        .get("prop-trader")
        ?.limits.map((l) => [l.metric, l.soft]),
    ).toEqual([
      ["ORDER_QTY", 30_000],
      ["NET_DELTA", 100],
    ]);
    expect(deleted).toEqual(["prop-trader:DAILY_LOSS"]);
    expect(rows.get("limitTemplates/prop-trader")).toMatchObject({
      updatedBy: "risk-admin",
    });
    expect(JSON.stringify([...oms.engine.limits.limits])).toBe(before);
  });

  test("an import makes new templates, all or nothing", () => {
    const { actor, templates } = fixture();
    const good = [add("New desk", "ORDER_QTY"), add("New desk", "DAILY_LOSS")];
    for (const bad of [
      add("New desk", "NOPE"),
      add("New desk", "ORDER_RATE", { warnPct: 120 }),
      add("New desk", "ORDER_RATE", { metric: "NET_DELTA" }),
      add("New desk", "ORDER_QTY"),
      add("Prop trader", "ORDER_QTY"),
      { ...add("New desk", "ORDER_RATE"), key: "other:ORDER_RATE" },
    ]) {
      expect(templates.save([...good, bad], actor("sam")).ok).toBe(false);
      expect(templates.templates.has("new-desk")).toBe(false);
    }
    expect(templates.templates.get("prop-trader")?.limits).toHaveLength(2);
    expect(templates.save(good, actor("sam")).ok).toBe(true);
    expect(templates.templates.get("new-desk")).toMatchObject({
      name: "New desk",
      limits: [{ hardPct: 100 }, { hardPct: 110 }],
    });
  });
});

describe("where a template is used", () => {
  const USE = `limitTemplateUses/prop-trader:${ACC}`;

  test("recorded once approved, and compared again as limits change", () => {
    const { actor, applyTemplate, oms, rows, templates } = fixture();
    const { approve, set } = applyTemplate([
      newLimit(LimitMetric.DailyLoss, 1_000_000),
    ]);
    expect(set.templates).toEqual([
      { templateId: "prop-trader", entityId: ACC },
    ]);
    expect(rows.has(USE)).toBe(false);
    expect(approve().ok).toBe(true);
    expect(rows.get(USE)).toMatchObject({
      appliedBy: "risk-admin",
      changeSetId: "1",
      parentId: "EQ-US",
      missing: 0,
      locked: 0,
    });
    expect(rows.get(USE)?.differences).not.toContain("DAILY_LOSS");
    expect(rows.get("limitTemplates/prop-trader")).toMatchObject({
      accounts: 1,
    });

    // the template changes: the account doesn't, but now differs
    const loss = oms.engine.limits.limits.get(LOSS)?.soft;
    templates.save(
      [
        {
          action: "editCell",
          key: "prop-trader:DAILY_LOSS",
          values: { soft: 2_000_000 },
        },
      ],
      actor("sam"),
    );
    expect(oms.engine.limits.limits.get(LOSS)?.soft).toBe(loss);
    expect(rows.get(USE)?.differences).toContain("DAILY_LOSS");

    // the account's limit changes: pending, so locked, until it's rejected
    const row = oms.limitSetup.row(LOSS) ?? {};
    const pending = applyTemplate(
      [
        {
          action: "editCell",
          key: LOSS,
          values: { ...row, soft: 2_000_000 },
        },
      ],
      undefined,
      "",
    );
    expect(pending.set.templates).toBeUndefined();
    expect(rows.get(USE)).toMatchObject({ locked: 1 });
    oms.limitSetup.reject(pending.set.changeSetId, actor("sam"), () => true);
    expect(rows.get(USE)).toMatchObject({ locked: 0 });
  });

  test("not recorded when the template's changes were dropped", () => {
    const { applyTemplate, oms, rows } = fixture();
    const delta = `${ACC}:${LimitMetric.OrderRate}`;
    const { approve } = applyTemplate(
      [
        newLimit(LimitMetric.DailyLoss, 1_000_000),
        newLimit(LimitMetric.OrderRate, 5),
      ],
      [delta],
    );
    expect(approve().ok).toBe(true);
    expect(oms.engine.limits.limits.has(delta)).toBe(true);
    expect(rows.has(USE)).toBe(false);
  });

  test("templates must be templateId:entityId pairs", () => {
    const { oms } = fixture();
    for (const templates of ["prop-trader", ":ACC", "a:b:c"]) {
      expect(
        handleLimitsRpc(
          oms,
          "setLimitChangeReason",
          { reason: "x", templates },
          supervisor("risk-admin"),
        ).type,
      ).toBe("ERROR_RESULT");
    }
  });

  test("templates and uses survive a restart", () => {
    const a = fixture();
    const { approve } = a.applyTemplate([
      newLimit(LimitMetric.DailyLoss, 1_000_000),
    ]);
    approve();
    // not changed yet: the templates still come from the config
    expect(a.templates.exportState().templates).toBeUndefined();
    const created = a.templates.create("Extra", a.actor("sam"));
    expect(created.ok).toBe(true);

    const b = fixture("Other:ORDER_QTY=1");
    b.oms.engine.restoreState(
      JSON.parse(JSON.stringify(a.oms.engine.exportState())),
    );
    expect([...b.templates.templates.keys()]).toEqual([
      "prop-trader",
      "sim-client",
      "extra",
    ]);
    expect(b.rows.get(USE)).toMatchObject({ missing: 0 });
    expect(b.rows.get(USE)?.differences).not.toContain("DAILY_LOSS");
  });
});
