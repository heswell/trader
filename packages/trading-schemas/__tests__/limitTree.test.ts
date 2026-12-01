import { describe, expect, test } from "bun:test";
import {
  LimitCellState,
  LimitMetric,
  limitCapBreachText,
  limitOwnValuesBelow,
  limitSetupValue,
  type LimitTreeRow,
  limitTreeValues,
  type LimitValue,
  LimitValues,
  newCapBreaches,
  resolveLimitTree,
  validateLimitTreeValue,
} from "../src";

const PARENTS = new Map([
  ["FIRM", ""],
  ["DESK", "FIRM"],
  ["ACC", "DESK"],
]);
const value = (
  entityId: string,
  metric: LimitMetric,
  v: number | null,
  o: Partial<LimitValue> = {},
): LimitValue => ({ entityId, metric, ric: "", value: v, inForce: v, ...o });
const { DailyLoss, OrderQty, PositionNotional } = LimitMetric;

describe("LimitValues", () => {
  test("the nearest value in force applies; a RIC's comes first", () => {
    const values = new LimitValues(PARENTS, [
      value("FIRM", PositionNotional, 100),
      value("DESK", PositionNotional, 30, { ric: "BARC.L" }),
      value("DESK", OrderQty, 5, { inForce: null }),
      value("FIRM", OrderQty, 9),
    ]);
    expect(values.effective("ACC", PositionNotional)?.value).toBe(100);
    expect(values.effective("ACC", PositionNotional, "BARC.L")).toEqual({
      value: 30,
      entityId: "DESK",
      ric: "BARC.L",
    });
    expect(values.effective("ACC", OrderQty)?.value).toBe(9);
    expect(values.inherited("DESK", PositionNotional, "BARC.L")?.value).toBe(
      100,
    );
  });

  test("only new breaches of a cap count; overrides can go higher", () => {
    const before = new LimitValues(PARENTS, [
      value("FIRM", DailyLoss, 10),
      value("DESK", DailyLoss, 12),
      value("FIRM", OrderQty, 10),
      value("ACC", OrderQty, 20),
    ]);
    expect(before.capBreaches().map((b) => b.limitKey)).toEqual([
      "DESK:DAILY_LOSS",
    ]);
    expect(newCapBreaches(before, before)).toEqual([]);
    const after = before.with([value("ACC", DailyLoss, 1_500)]);
    const [breach, ...rest] = newCapBreaches(before, after);
    expect(rest).toEqual([]);
    expect(limitCapBreachText(breach)).toBe(
      "Daily loss is above the DESK cap of 12",
    );
    // clearing the desk's value exposes the Firm's lower cap
    expect(
      newCapBreaches(
        before.with([value("ACC", DailyLoss, 11)]),
        before.with([
          value("ACC", DailyLoss, 11),
          value("DESK", DailyLoss, null),
        ]),
      ).map((b) => b.limitKey),
    ).toEqual(["ACC:DAILY_LOSS"]);
  });

  test("a pending value neither caps nor is capped until approved", () => {
    const values = new LimitValues(PARENTS, [
      value("FIRM", DailyLoss, 5, { inForce: 10, pending: true }),
      value("DESK", DailyLoss, 50, { inForce: 8, pending: true }),
    ]);
    expect(values.capBreaches()).toEqual([]);
    expect(values.effective("ACC", DailyLoss)?.value).toBe(8);
  });
});

test("limitSetup rows as tree cells", () => {
  const row = {
    entityId: "ACC",
    metric: OrderQty,
    ric: "",
    soft: 20,
    wasSoft: 0,
    status: "ACTIVE",
    pendingAction: "",
    effectiveFrom: 0,
    effectiveTo: 0,
  };
  const cell = (o: Partial<typeof row>) => {
    const { state, value, was, inForce } = limitSetupValue(
      { ...row, ...o },
      100,
    );
    return [state, value, was, inForce];
  };
  const pending = { status: "PENDING" };
  expect(cell({})).toEqual([LimitCellState.None, 20, null, 20]);
  expect(cell({ effectiveFrom: 200 })).toEqual([
    LimitCellState.Scheduled,
    20,
    null,
    null,
  ]);
  expect(cell({ ...pending, pendingAction: "EDIT", wasSoft: 10 })).toEqual([
    LimitCellState.Pending,
    20,
    10,
    10,
  ]);
  // only Warn % changes
  expect(cell({ ...pending, pendingAction: "EDIT" })).toEqual([
    LimitCellState.Pending,
    20,
    null,
    20,
  ]);
  expect(cell({ ...pending, pendingAction: "NEW" })).toEqual([
    LimitCellState.PendingNew,
    20,
    null,
    null,
  ]);
  expect(cell({ ...pending, pendingAction: "REMOVE" })).toEqual([
    LimitCellState.PendingRemove,
    null,
    20,
    20,
  ]);
  expect(cell({ status: "TEMPORARY", wasSoft: 10 })).toEqual([
    LimitCellState.Temporary,
    20,
    10,
    20,
  ]);
});

describe("limitTree rows", () => {
  const row = (
    nodeId: string,
    parentId: string,
    o: Record<string, unknown> = {},
  ): LimitTreeRow => {
    const [entityId, ric = ""] = nodeId.split(":");
    return { nodeId, parentId, entityId, ric, ...o };
  };
  const rows = [
    row("FIRM", "", { positionNotional: 100, orderQty: 9 }),
    row("DESK", "FIRM"),
    row("ACC", "DESK", { positionNotional: 50 }),
    row("ACC:BARC.L", "ACC", { positionNotional: 30 }),
    row("ACC-2", "DESK", {
      positionNotional: null,
      positionNotionalWas: 70,
      positionNotionalState: LimitCellState.PendingRemove,
    }),
  ];

  test("effective values: own, inherited, or none where it can't apply", () => {
    const updates = resolveLimitTree(rows);
    expect(updates.get("DESK")).toEqual({
      orderQtyEff: 9,
      positionNotionalEff: 100,
    });
    expect(updates.get("ACC:BARC.L")).toEqual({ positionNotionalEff: 30 });
    expect(updates.get("ACC-2")?.positionNotionalEff).toBe(100);
    expect(
      limitTreeValues(rows).effective("ACC-2", PositionNotional)?.value,
    ).toBe(70);
    const resolved = rows.map((r) => ({
      ...r,
      ...updates.get(String(r.nodeId)),
    }));
    expect(resolveLimitTree(resolved).size).toBe(0);
  });

  test("own values below, in tree order, without the locked ones", () => {
    expect(limitOwnValuesBelow(rows, "FIRM", "positionNotional")).toEqual([
      { key: "ACC", value: 50 },
      { key: "ACC:BARC.L", value: 30 },
    ]);
    const locked = rows.map((r) =>
      r.nodeId === "ACC"
        ? { ...r, positionNotionalState: LimitCellState.Temporary }
        : r,
    );
    expect(limitOwnValuesBelow(locked, "DESK", "positionNotional")).toEqual([
      { key: "ACC:BARC.L", value: 30 },
    ]);
    expect(limitOwnValuesBelow(rows, "FIRM", "label")).toEqual([]);
  });

  test("a cell takes null or a value over 0, where the limit applies", () => {
    const check = (nodeId: string, column: string, v: unknown) =>
      validateLimitTreeValue(row(nodeId, ""), column, v);
    expect(check("ACC", "orderQty", null)).toBeUndefined();
    expect(check("ACC", "orderQty", 5)).toBeUndefined();
    expect(check("ACC", "orderQty", 0)).toMatch(/over 0/);
    expect(check("ACC:BARC.L", "netDelta", 5)).toBeUndefined();
    expect(check("ACC:BARC.L", "dailyLoss", 5)).toMatch(/one RIC/);
    expect(check("ACC", "label", "x")).toMatch(/can't be edited/);
  });
});
