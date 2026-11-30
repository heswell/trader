import { afterAll, afterEach, describe, expect, test } from "bun:test";
import {
  type LimitTemplateLimit,
  LimitSetupStatus,
  limitTemplateIdOf,
  limitTemplateLimitKeyOf,
} from "@heswell/trading-schemas";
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
import { StrictMode } from "react";
import {
  accountsUnder,
  applyTemplatePlan,
  LIMIT_TEMPLATE_CSV_COLUMNS,
  LimitSetup,
  limitTemplateImportValidators,
  limitTemplatesToCsv,
  planLimitTemplate,
  sessionLimitOf,
  TradingDataProvider,
  withTemplateImportKeys,
} from "../src";

setCurrentUser({ name: "admin", authorizations: [] });
const testData = createTradingTestData({
  seed: 5,
  exchange: { activeInstruments: 3 },
  oms: { flowRate: 0 },
  manualClock: true,
});
const localServer = createTradingLocalServer(testData, "limit-templates");
const { omsService } = testData;
const supervisor = {
  user: "risk-admin",
  access: omsService.accessFor({
    name: "risk-admin",
    authorizations: ["trading-supervisor"],
  }),
};
omsService.limitTemplates.save(
  Object.entries({ ORDER_QTY: 20_000, ORDER_RATE: 4 }).map(
    ([metric, soft]) => ({
      action: "addRow" as const,
      key: limitTemplateLimitKeyOf(limitTemplateIdOf("Prop trader"), metric),
      values: { template: "Prop trader", metric, soft },
    }),
  ),
  supervisor,
);
const limits = omsService.limitTemplates.templates.get("prop-trader")
  ?.limits as LimitTemplateLimit[];

// happy-dom lays nothing out, and a vuu Table without a size (and a row
// height) never subscribes
const proto = HTMLElement.prototype;
const rowRect = () => new DOMRect(0, 0, 1200, 20);
const stubs: Record<string, PropertyDescriptor> = {
  clientHeight: { configurable: true, get: () => 600 },
  clientWidth: { configurable: true, get: () => 1200 },
  getBoundingClientRect: { configurable: true, value: rowRect },
};
const restore = Object.entries(stubs).map(([name, stub]) => {
  const own = Object.getOwnPropertyDescriptor(proto, name);
  Object.defineProperty(proto, name, stub);
  return () => {
    if (own) Object.defineProperty(proto, name, own);
    else Reflect.deleteProperty(proto, name);
  };
});

afterEach(cleanup);
afterAll(() => {
  for (const undo of restore) undo();
  testData.dispose();
});

const renderSetup = () =>
  render(
    <StrictMode>
      <TradingDataProvider localServer={localServer} mode="local">
        <LimitSetup defaultView="templates" user="admin" />
      </TradingDataProvider>
    </StrictMode>,
  );

const QTY = "ACC-US-01:ORDER_QTY";
const RATE = "ACC-US-01:ORDER_RATE";
const qty = {
  limitKey: QTY,
  period: "NONE",
  warnPct: 80,
  soft: 50_000,
  hardPct: 100,
  status: LimitSetupStatus.Active,
};

describe("applying a template", () => {
  const session = (
    actions: Record<string, "addRow" | "deleteRow" | "editCell"> = {},
    edits: Record<string, Record<string, string | number>> = {},
  ) => ({
    getRowAction: (key: string) => actions[key],
    getEditedValues: (key: string) => edits[key] ?? {},
  });
  const rows = new Map([[QTY, qty]]);
  const plan = (
    mode: "missing" | "match",
    limitOf: ReturnType<typeof sessionLimitOf>,
  ) => {
    const { apply, differ, skipped } = planLimitTemplate(
      ["ACC-US-01"],
      limits,
      mode,
      limitOf,
    );
    const keys = (lines: typeof apply) => lines.map((l) => l.limitKey);
    return { apply: keys(apply), differ, skipped: keys(skipped) };
  };

  test("fills what is missing, or also changes what differs", () => {
    const limitOf = sessionLimitOf(session(), rows, new Map());
    expect(plan("missing", limitOf)).toEqual({
      apply: [RATE],
      differ: 1,
      skipped: [],
    });
    expect(plan("match", limitOf).apply).toEqual([QTY, RATE]);
  });

  test("compares with the session's edits, added and removed rows", () => {
    const edited = session({ [QTY]: "editCell" }, { [QTY]: { soft: "20000" } });
    expect(
      plan("match", sessionLimitOf(edited, rows, new Map())).apply,
    ).toEqual([RATE]);

    const added = new Map([
      [
        RATE,
        { limitKey: RATE, ...limits.find((l) => l.metric === "ORDER_RATE") },
      ],
    ]);
    expect(
      plan("match", sessionLimitOf(session({ [RATE]: "addRow" }), rows, added))
        .apply,
    ).toEqual([QTY]);
    // undone: no longer added
    expect(
      plan("missing", sessionLimitOf(session(), rows, added)).apply,
    ).toEqual([RATE]);

    const removed = sessionLimitOf(
      session({ [QTY]: "deleteRow" }),
      rows,
      new Map(),
    );
    expect(plan("match", removed)).toMatchObject({ skipped: [QTY] });
  });

  test("skips locked limits", () => {
    const locked = new Map([
      [
        QTY,
        { ...qty, status: LimitSetupStatus.Temporary, note: "until 22:00" },
      ],
    ]);
    const limitOf = sessionLimitOf(session(), locked, new Map());
    expect(plan("match", limitOf)).toEqual({
      apply: [RATE],
      differ: 0,
      skipped: [QTY],
    });
    expect(limitOf(QTY)?.note).toBe("until 22:00");
  });

  test("stops at a refusal and reports what it applied", async () => {
    const { apply } = planLimitTemplate(
      ["ACC-US-01"],
      limits,
      "match",
      sessionLimitOf(session(), rows, new Map()),
    );
    const changes: unknown[] = [];
    const done: string[] = [];
    await expect(
      applyTemplatePlan(
        {
          commitChange: async (cells) => {
            changes.push(...cells);
            return { type: "SUCCESS_RESULT", data: undefined };
          },
          addRow: async () => ({ type: "ERROR_RESULT", errorMessage: "no" }),
        },
        apply,
        ({ limitKey }) => done.push(limitKey),
      ),
    ).rejects.toThrow(`${RATE}: no`);
    expect(done).toEqual([QTY]);
    expect(changes).toEqual([
      { key: QTY, column: "soft", previous: 50_000, value: 20_000 },
    ]);
  });

  test("a desk stands for its accounts", () => {
    const entity = (entityId: string, entityType: string, parentId = "") => ({
      entityId,
      entityType,
      parentId,
      path: entityId,
    });
    const entities = [
      entity("EQ-US", "DESK"),
      entity("ACC-US-01", "ACCOUNT", "EQ-US"),
      entity("ACC-US-02", "ACCOUNT", "EQ-US"),
      entity("ACC-EU-01", "ACCOUNT", "EQ-EU"),
    ];
    expect(accountsUnder("EQ-US", entities)).toEqual([
      "ACC-US-01",
      "ACC-US-02",
    ]);
    expect(accountsUnder("ACC-EU-01", entities)).toEqual(["ACC-EU-01"]);
  });
});

describe("limit template CSV", () => {
  test("exports plain values in the import's columns", () => {
    const csv = limitTemplatesToCsv([
      { ...limits[0], template: "Prop, trader" },
    ]);
    expect(csv.split("\r\n")).toEqual([
      LIMIT_TEMPLATE_CSV_COLUMNS.join(","),
      '"Prop, trader",ORDER_QTY,NONE,80,20000,100',
    ]);
  });

  test("checks each value", () => {
    const { metric, period, soft, template } = limitTemplateImportValidators(
      new Set(["prop-trader:ORDER_QTY"]),
    );
    const row = { template: "Prop trader" };
    expect(metric("ORDER_RATE", "metric", row)).toBe(true);
    expect(metric("ORDER_QTY", "metric", row)).toContain("already has");
    expect(metric("toString", "metric", row)).toContain("is not one of");
    expect(period("WEEKLY", "period", row)).toContain("is not one of");
    expect(soft("0", "soft", row)).toContain("over 0");
    expect(template("--", "template", row)).toContain("not a template name");
  });

  test("keys imported rows, and rows with errors", async () => {
    const sent: unknown[] = [];
    const source = withTemplateImportKeys({
      createSessionDataSource: async () => ({
        addRow: async (row: unknown) => {
          sent.push(row);
          return { type: "SUCCESS_RESULT", data: undefined };
        },
      }),
    } as unknown as Parameters<typeof withTemplateImportKeys>[0]);
    const session = await source.createSessionDataSource?.("Empty", "import");
    await session?.addRow?.({
      template: "New desk",
      metric: "ORDER_QTY",
      soft: 10,
    });
    await session?.addRow?.({ vuuRowNum: 3, vuuMsg: "soft: not valid" });
    expect(sent).toEqual([
      expect.objectContaining({
        templateId: "new-desk",
        templateLimitKey: "new-desk:ORDER_QTY",
      }),
      { templateLimitKey: "row:3", vuuRowNum: 3 },
    ]);
    expect(
      await session?.addRow?.({ template: "New desk", metric: "ORDER_QTY" }),
    ).toMatchObject({ type: "ERROR_RESULT" });
  });
});

describe("LimitSetup templates view", () => {
  test("applies a template to an account in a limits session", async () => {
    renderSetup();
    const view = await screen.findByTestId("trading-limit-templates");
    const item = await within(view).findByRole("button", {
      name: /Prop trader/,
    });
    expect(item.textContent).toContain("2 limits · not used");
    const apply = within(view).getByRole("button", {
      name: "Apply to accounts…",
    });
    await waitFor(() => expect(apply).toHaveProperty("disabled", false));
    fireEvent.click(apply);

    const dialog = await screen.findByRole("dialog");
    within(dialog).getByText("Choose the accounts to apply it to");
    expect(
      within(dialog).getByRole("button", { name: "Add 0 to session" }),
    ).toHaveProperty("disabled", true);
  });

  test("duplicates a template and edits the copy", async () => {
    renderSetup();
    const view = await screen.findByTestId("trading-limit-templates");
    await within(view).findByRole("button", { name: /Prop trader/ });
    fireEvent.click(within(view).getByRole("button", { name: "Duplicate" }));
    const dialog = await screen.findByRole("dialog");
    within(dialog).getByRole("button", { name: "Duplicate and edit" });
    // Enter in the name confirms
    fireEvent.keyDown(within(dialog).getByLabelText("Name"), { key: "Enter" });
    await within(view).findByText(/^Editing template/);
    const copy = omsService.limitTemplates.templates.get("prop-trader-copy");
    expect(copy?.limits).toEqual(limits);
    // the other views and templates wait until this one is saved or discarded
    expect(within(view).getByRole("radio", { name: "Limits" })).toHaveProperty(
      "disabled",
      true,
    );
  });
});
