import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import {
  LimitMetric,
  LimitValues,
  limitSetupValue,
  type LimitSetupValueRow,
  newCapBreaches,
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
import { AddLimitDialog, LimitSetup, TradingDataProvider } from "../src";
import type { SetupRow } from "../src/components/Limits/limitSessionSync";
import {
  type LimitTreeState,
  limitDetails,
  limitTreeMessage,
  limitTreeStatus,
} from "../src/components/Limits/limitTreeText";

afterEach(cleanup);

const base = {
  ric: "",
  wasSoft: 0,
  wasWarnPct: 0,
  wasHardPct: 0,
  warnPct: 80,
  hardPct: 110,
  status: "ACTIVE",
  pendingAction: "",
  changeSetId: 0,
  effectiveFrom: 0,
  effectiveTo: 0,
  temporaryUntil: 0,
};
const limit = (entityId: string, metric: string, soft: number, more = {}) => ({
  ...base,
  limitKey: `${entityId}:${metric}`,
  entityId,
  metric,
  soft,
  ...more,
});

const PARENTS = new Map([
  ["FIRM", ""],
  ["DESK", "FIRM"],
  ["ACC", "DESK"],
]);

const stateOf = (
  limits: readonly SetupRow[],
  changes: readonly (readonly [string, number | null])[] = [],
  edited: Record<string, Record<string, unknown>> = {},
): LimitTreeState => {
  const rows = new Map(limits.map((r) => [String(r.limitKey), r]));
  const before = new LimitValues(
    PARENTS,
    limits.map((r) => limitSetupValue(r as unknown as LimitSetupValueRow, 0)),
  );
  const values = before.with(
    changes.map(([key, value]) => {
      const [entityId = "", metric = "", ric = ""] = key.split(":");
      return {
        entityId,
        metric: metric as LimitMetric,
        ric,
        value,
        inForce: value,
      };
    }),
  );
  return {
    inSession: true,
    rows,
    added: new Map(),
    editedValues: (key) => edited[key] ?? {},
    changes: new Map(changes),
    values,
    breaches: new Map(
      newCapBreaches(before, values).map((b) => [b.limitKey, b]),
    ),
    stopped: new Map(),
    parents: PARENTS,
    now: 0,
  };
};

describe("what the tree says about a row", () => {
  const rows = [
    limit("FIRM", "ORDER_RATE", 100),
    limit("DESK", "DAILY_LOSS", 1_000_000),
    limit("ACC", "ORDER_RATE", 20),
    limit("ACC", "DAILY_LOSS", 900_000),
    limit("ACC", "POSITION_NOTIONAL", 3_000_000),
  ];

  test("a session's changes", () => {
    const state = stateOf(
      rows,
      [
        ["ACC:ORDER_RATE", null],
        ["ACC:POSITION_NOTIONAL:BARC.L", 3_500_000],
        ["DESK:ORDER_RATE", 50],
      ],
      { "FIRM:ORDER_RATE": { warnPct: 75 } },
    );
    expect(limitTreeMessage("ACC", state)).toEqual({
      text: "Order rate 20 cleared, inherits 50",
      invalid: false,
      changed: true,
    });
    expect(limitTreeMessage("ACC:BARC.L", state).text).toBe(
      "New carve-out, overrides 3,000,000",
    );
    expect(limitTreeMessage("DESK", state).text).toBe(
      "Order rate was inheriting 100",
    );
    expect(limitTreeMessage("FIRM", state).text).toBe(
      "Order rate warn 80% → 75%",
    );
  });

  test("a value over a cap", () => {
    expect(
      limitTreeMessage("ACC", stateOf(rows, [["ACC:DAILY_LOSS", 1_200_000]])),
    ).toEqual({
      text: "Daily loss is above the DESK cap of 1,000,000 · Daily loss was 900,000",
      invalid: true,
      changed: true,
    });
  });

  test("locked limits, and the status of their rows", () => {
    const state = stateOf([
      limit("DESK", "DAILY_LOSS", 2_000_000, {
        status: "PENDING",
        pendingAction: "EDIT",
        wasSoft: 1_000_000,
        wasWarnPct: 90,
        changeSetId: 12,
      }),
      limit("ACC", "ORDER_RATE", 30, {
        status: "PENDING",
        pendingAction: "NEW",
        changeSetId: 12,
      }),
    ]);
    expect(limitTreeMessage("DESK", state)).toEqual({
      text: "Daily loss is locked in set #12",
      invalid: false,
      changed: false,
    });
    expect(limitTreeStatus("DESK", true, state)).toEqual({
      kind: "pending",
      label: "Pending",
      note: "set #12 · Daily loss warn 90% → 80%",
    });
    expect(limitTreeStatus("ACC", true, state).label).toBe("Pending new");
    expect(limitTreeStatus("FIRM", false, state).label).toBe("Disabled");

    const stopped = new Map([["DESK", { activatedBy: "sam", activatedAt: 0 }]]);
    const below = limitTreeStatus("ACC", true, { ...state, stopped });
    expect(below.label).toBe("Stopped");
    expect(below.note).toStartWith("DESK by sam ");
    expect(limitTreeStatus("FIRM", true, { ...state, stopped }).label).toBe("");
  });

  test("a limit's details", () => {
    const state = stateOf(rows, [["ACC:DAILY_LOSS", 800_000]], {
      "ACC:DAILY_LOSS": { soft: 800_000 },
    });
    expect(
      limitDetails("ACC", { metric: LimitMetric.DailyLoss }, state),
    ).toMatchObject({
      title: "ACC · Daily loss",
      value: 800_000,
      was: 900_000,
      rule: "Cap: at most DESK's 1,000,000",
    });
    const inherited = limitDetails(
      "DESK",
      { metric: LimitMetric.OrderRate },
      state,
    );
    expect(inherited.value).toBeNull();
    expect(inherited.row).toBeUndefined();
    expect(inherited.rule).toBe("Override: inherits FIRM's 100");
  });
});

test("a carve-out is for one RIC, and isn't a duplicate before it's typed", () => {
  const added: Record<string, unknown>[] = [];
  render(
    <AddLimitDialog
      carveOut
      entities={[{ entityId: "ACC", entityType: "ACCOUNT", path: "ACC" }]}
      existingKeys={new Set(["ACC:POSITION_NOTIONAL"])}
      onAdd={(row) => added.push(row)}
      onClose={() => {}}
    />,
  );
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).queryByRole("alert")).toBeNull();
  const type = (label: string, value: string) => {
    const input = dialog.querySelector(`input[aria-label="${label}"]`);
    if (!input) throw Error(`no ${label}`);
    fireEvent.change(input, { target: { value } });
  };
  type("RIC", "barc.l");
  type("Limit value", "5000");
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Add to changes" }),
  );
  expect(added).toEqual([
    expect.objectContaining({
      limitKey: "ACC:POSITION_NOTIONAL:BARC.L",
      scope: "PER_RIC",
      soft: 5_000,
    }),
  ]);
});

describe("LimitSetup's Tree", () => {
  setCurrentUser({ name: "admin", authorizations: [] });
  const testData = createTradingTestData({
    seed: 5,
    exchange: { activeInstruments: 3 },
    oms: { flowRate: 0 },
    manualClock: true,
  });
  const localServer = createTradingLocalServer(testData, "limit-setup-tree");
  // happy-dom lays nothing out, and a vuu Table without a size (and a row
  // height) never subscribes
  const proto = HTMLElement.prototype;
  const rowRect = () => new DOMRect(0, 0, 1200, 20);
  const stubs: Record<string, PropertyDescriptor> = {
    clientHeight: { configurable: true, get: () => 600 },
    clientWidth: { configurable: true, get: () => 1200 },
    getBoundingClientRect: { configurable: true, value: rowRect },
  };
  let restore: (() => void)[] = [];
  beforeAll(() => {
    restore = Object.entries(stubs).map(([name, stub]) => {
      const own = Object.getOwnPropertyDescriptor(proto, name);
      Object.defineProperty(proto, name, stub);
      return () => {
        if (own) Object.defineProperty(proto, name, own);
        else Reflect.deleteProperty(proto, name);
      };
    });
  });
  afterAll(() => {
    for (const undo of restore) undo();
    testData.dispose();
  });

  test("List by default; Tree | List switch, in a session too", async () => {
    render(
      <TradingDataProvider localServer={localServer} mode="local">
        <LimitSetup user="admin" />
      </TradingDataProvider>,
    );
    const setup = await screen.findByTestId("trading-limit-setup");
    await within(setup).findByText(/^48 limits/);
    expect(screen.queryByTestId("trading-limit-tree")).toBeNull();

    fireEvent.click(within(setup).getByRole("radio", { name: "Tree" }));
    const tree = screen.getByTestId("trading-limit-tree");
    expect(tree.closest("[inert]")).toBeNull();

    fireEvent.click(within(setup).getByRole("button", { name: "Edit limits" }));
    // opens its own session, then takes the List's changes
    await waitFor(() =>
      expect(
        within(setup).getByRole("button", { name: "Add RIC carve-out" }),
      ).toHaveProperty("disabled", false),
    );
    await waitFor(() => expect(tree.hasAttribute("inert")).toBe(false));

    // kept, hidden, so the session keeps its changes
    fireEvent.click(within(setup).getByRole("radio", { name: "List" }));
    expect(screen.getByTestId("trading-limit-tree")).toBe(tree);
    expect(tree.closest("[inert]")).not.toBeNull();
    within(setup).getByRole("button", { name: "Add limit" });

    fireEvent.click(within(setup).getByRole("button", { name: "Discard" }));
    await within(setup).findByRole("button", { name: "Edit limits" });
  });
});
