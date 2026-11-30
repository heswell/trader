import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { LimitSetupStatus } from "@heswell/trading-schemas";
import {
  createTradingTestData,
  setCurrentUser,
} from "@heswell/trading-test-data";
import { createTradingLocalServer } from "@heswell/trading-test-data/react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  LimitSetup,
  periodLabel,
  removeSelectedLimits,
  scopeLabel,
  sessionChangeRows,
  TradingDataProvider,
  withSessionAddRowKey,
} from "../src";

setCurrentUser({ name: "admin", authorizations: [] });
const testData = createTradingTestData({
  seed: 5,
  exchange: { activeInstruments: 3 },
  oms: { flowRate: 0 },
  manualClock: true,
});
const localServer = createTradingLocalServer(testData, "limit-setup");
const { omsService } = testData;
const QTY = "ACC-US-01:ORDER_QTY";

afterEach(cleanup);
afterAll(() => testData.dispose());

const wrap = (node: React.ReactNode) => (
  <TradingDataProvider localServer={localServer} mode="local">
    {node}
  </TradingDataProvider>
);

describe("limit setup formatting", () => {
  test("scope and period labels", () => {
    expect(scopeLabel("PER_RIC", "BARC.L")).toBe("One RIC · BARC.L");
    expect(scopeLabel("PER_RIC")).toBe("Each RIC");
    expect(periodLabel("ROLLING_1S")).toBe("Rolling 1s");
  });

  test("a session's changes, one row per edited field", () => {
    const rows = new Map([
      [QTY, { limitKey: QTY, metric: "ORDER_QTY", warnPct: 80, soft: 100 }],
    ]);
    const changes = sessionChangeRows(
      {
        changedRowKeys: [QTY, "FIRM:ORDER_QTY"],
        getRowAction: (key) => (key === QTY ? "editCell" : "addRow"),
        getEditedValues: (key): Record<string, number> =>
          key === QTY ? { warnPct: 75 } : { soft: 5_000 },
      },
      rows,
    );
    expect(changes).toEqual([
      expect.objectContaining({
        action: "EDIT",
        field: "Warn %",
        was: "80%",
        now: "75%",
      }),
      expect.objectContaining({
        action: "NEW",
        entityId: "FIRM",
        now: "5,000",
      }),
    ]);
  });

  test("removing selected limits puts the locked ones back", async () => {
    const actions = new Map<string, "deleteRow" | "editCell">([
      ["EDITED", "editCell"],
    ]);
    const undone: string[] = [];
    const session = {
      get changedRowKeys() {
        return [...actions.keys()];
      },
      deleteSelectedRows: async () => {
        actions.set(QTY, "deleteRow").set("LOCKED", "deleteRow");
        return { type: "SUCCESS_RESULT" as const, data: undefined };
      },
      getRowAction: (key: string) => actions.get(key),
      undoRowChange: async (key: string) => {
        undone.push(key);
        actions.delete(key);
        return undefined;
      },
    };
    const locked = await removeSelectedLimits(session, (key) => key !== QTY);
    expect(locked).toEqual(["LOCKED"]);
    expect(undone).toEqual(["LOCKED"]);
    expect(session.changedRowKeys).toEqual(["EDITED", QTY]);
  });

  test("an added session row answers its key", async () => {
    const session = {
      tableSchema: { key: "limitKey" },
      addRow: async () => ({ type: "SUCCESS_RESULT", data: undefined }),
    };
    const ds = {
      createSessionDataSource: async () => session,
    } as unknown as Parameters<typeof withSessionAddRowKey>[0];
    withSessionAddRowKey(ds);
    const created = await ds.createSessionDataSource?.("All");
    expect(await created?.addRow?.({ limitKey: QTY })).toEqual({
      type: "SUCCESS_RESULT",
      data: { key: QTY },
    });
  });
});

describe("LimitSetup", () => {
  test("lists limits and approves a pending change set", async () => {
    render(wrap(<LimitSetup user="admin" />));
    const setup = await screen.findByTestId("trading-limit-setup");
    await within(setup).findByText(/^48 limits/);
    expect(
      within(setup).getByRole("button", { name: "Review changes (0)" }),
    ).toHaveProperty("disabled", true);

    // risk-admin saves a change set; admin, another supervisor, approves it
    const maker = {
      user: "risk-admin",
      access: omsService.accessFor({
        name: "risk-admin",
        authorizations: ["trading-supervisor"],
      }),
    };
    const limits = omsService.limitSetup;
    limits.stageReason("risk-admin", "tighter");
    const row = limits.row(QTY);
    if (!row) throw Error(`no ${QTY}`);
    const saved = limits.save(
      [{ action: "editCell", key: QTY, values: { ...row, warnPct: 70 } }],
      maker,
      () => true,
    );
    if (!saved.ok) throw Error(saved.text);
    await within(setup).findByRole("button", { name: "Review changes (1)" });
    expect(
      within(setup).getByRole("radio", { name: "Pending 1" }),
    ).toBeTruthy();
    expect(limits.row(QTY)?.status).toBe(LimitSetupStatus.Pending);

    fireEvent.click(
      within(setup).getByRole("button", { name: "Review changes (1)" }),
    );
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("Warn %");
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve 1" }));
    await waitFor(() =>
      expect(limits.row(QTY)?.status).toBe(LimitSetupStatus.Active),
    );
    expect(limits.row(QTY)?.warnPct).toBe(70);
  });
});
