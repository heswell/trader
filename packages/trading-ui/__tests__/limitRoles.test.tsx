import { afterAll, afterEach, describe, expect, test } from "bun:test";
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
  KillSwitchDialog,
  type KillSwitchDialogProps,
  LimitBreaches,
  LimitMonitor,
  LimitSetup,
  TradingDataProvider,
} from "../src";
import {
  killSwitchDenied,
  NEEDS_SUPERVISOR,
  roleProps,
} from "../src/components/Limits/limitRoles";

setCurrentUser({ name: "admin", authorizations: [] });
const testData = createTradingTestData({
  seed: 7,
  exchange: { activeInstruments: 3 },
  oms: {
    flowRate: 0,
    limits: "ACC-US-01:ORDER_QTY=100",
    limitTemplates: "Flow desk:ORDER_QTY=50000",
  },
  manualClock: true,
});
const localServer = createTradingLocalServer(testData, "limit-roles");
const { limitMonitor } = testData.omsService;
const sam = {
  user: "sam",
  access: testData.omsService.accessFor({
    name: "sam",
    authorizations: ["trading-supervisor"],
  }),
};

// a 90 lot order uses 90% of ACC-US-01's 100 lot limit: a warning breach
const created = testData.rpc("createOrder", {
  account: "ACC-US-01",
  ric: testData.sim.books[0].ric,
  side: "BUY",
  ordType: "MARKET",
  quantity: 90,
});
if (created.type !== "SUCCESS_RESULT") {
  throw Error(`createOrder: ${JSON.stringify(created)}`);
}
testData.omsService.updateLimitUtilisation();

afterEach(cleanup);
afterAll(() => testData.dispose());

const wrap = (node: React.ReactNode) => (
  <TradingDataProvider localServer={localServer} mode="local">
    {node}
  </TradingDataProvider>
);

const button = (name: string | RegExp, within_: HTMLElement = document.body) =>
  within(within_).getByRole("button", { name });

/** Disabled for the role: says why, and can still be focused. */
const expectDenied = (element: HTMLElement, reason = NEEDS_SUPERVISOR) => {
  expect(element.getAttribute("aria-disabled")).toBe("true");
  expect(element.hasAttribute("disabled")).toBe(false);
  expect(element.title).toBe(reason);
  element.focus();
  expect(document.activeElement === element).toBe(true);
};

describe("limit roles", () => {
  test("who can stop trading for what, as the OMS decides it", () => {
    const viewer = { canSupervise: false, canTrade: false };
    const trader = { canSupervise: false, canTrade: true };
    const supervisor = { canSupervise: true, canTrade: false };
    for (const type of ["ACCOUNT", "DESK", "FIRM"]) {
      expect(killSwitchDenied(type, {})).toBeUndefined();
      expect(killSwitchDenied(type, supervisor)).toBeUndefined();
      expect(killSwitchDenied(type, viewer)).toContain("trading-execute");
    }
    expect(killSwitchDenied("ACCOUNT", trader)).toBeUndefined();
    expect(killSwitchDenied("DESK", trader)).toContain("trading-supervisor");
    expect(killSwitchDenied("FIRM", trader)).toContain("trading-supervisor");
  });

  test("an allowed action keeps its own disabled state", () => {
    expect(roleProps(undefined, true)).toEqual({ disabled: true });
    expect(roleProps(undefined)).toEqual({ disabled: false });
    expect(roleProps("no", false)).toMatchObject({
      disabled: true,
      title: "no",
    });
  });
});

describe("actions by role", () => {
  test("setup and templates can't be changed without the role", async () => {
    render(wrap(<LimitSetup canSupervise={false} user="alice" />));
    const setup = await screen.findByTestId("trading-limit-setup");
    await within(setup).findByText(/^48 limits/);
    within(setup).getByText(/Changing limits needs the trading-supervisor/);
    expectDenied(button(/^Review changes/, setup));
    const edit = button("Edit limits", setup);
    expectDenied(edit);
    fireEvent.click(edit);
    expect(button("Edit limits", setup) === edit).toBe(true);
    expect(within(setup).queryByText(/^Save for approval/) === null).toBe(true);

    fireEvent.click(within(setup).getByRole("radio", { name: "Templates" }));
    const templates = await screen.findByTestId("trading-limit-templates");
    await within(templates).findByTestId("trading-limit-template");
    for (const name of [
      "New template",
      "Duplicate",
      "Import CSV…",
      "Edit template",
      "Apply to accounts…",
    ]) {
      expectDenied(button(name, templates));
    }
    fireEvent.click(button("New template", templates));
    expect(screen.queryByRole("dialog") === null).toBe(true);
    await waitFor(() =>
      expect(button("Export CSV", templates)).toHaveProperty("disabled", false),
    );
  });

  test("without the props, nothing is disabled for a role", async () => {
    render(wrap(<LimitSetup user="admin" />));
    const setup = await screen.findByTestId("trading-limit-setup");
    const edit = button("Edit limits", setup);
    expect(edit.getAttribute("aria-disabled")).toBeNull();
    expect(edit).toHaveProperty("disabled", false);
  });

  test("only a supervisor turns trading back on", async () => {
    const killed = limitMonitor.kill(
      { entityId: "ACC-US-02", reason: "test" },
      sam,
    );
    expect(killed.ok).toBe(true);
    const { unmount } = render(
      wrap(<LimitMonitor canSupervise={false} canTrade />),
    );
    const release = await screen.findByRole("button", {
      name: "Turn trading back on",
    });
    expectDenied(release);
    fireEvent.click(release);
    unmount();

    render(wrap(<LimitMonitor />));
    const allowed = await screen.findByRole("button", {
      name: "Turn trading back on",
    });
    expect(allowed.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(allowed);
    await waitFor(() =>
      expect(screen.queryByTestId("kill-switch-banner") === null).toBe(true),
    );
  });

  test("a viewer can acknowledge a breach, but not stop trading or approve", async () => {
    const requested = limitMonitor.requestIncrease(
      {
        limitKey: "ACC-US-01:ORDER_QTY",
        soft: 200,
        expiresAt: Number.MAX_SAFE_INTEGER,
        reason: "test",
      },
      { user: "alice", access: sam.access },
    );
    if (!requested.ok) throw Error(requested.text);
    render(
      wrap(
        <LimitBreaches
          canSupervise={false}
          canTrade={false}
          defaultBreachId="B-1"
        />,
      ),
    );
    const requests = await screen.findByTestId("limit-requests");
    expectDenied(button("Approve", requests));
    expectDenied(button("Reject", requests));
    const detail = await screen.findByTestId("limit-breach-detail");
    expectDenied(
      button("Kill switch", detail),
      "Needs the trading-execute or trading-supervisor role",
    );
    for (const name of ["Acknowledge", "Request increase…", "Escalate"]) {
      expect(button(name, detail)).toHaveProperty("disabled", false);
    }
  });

  test("a trader can stop their account, but not its desk or the Firm", () => {
    const dataSource = {} as KillSwitchDialogProps["dataSource"];
    const entities = [
      { entityId: "ACC-US-01", entityType: "ACCOUNT", label: "US Flow" },
      { entityId: "EQ-US", entityType: "DESK", label: "EQ-US" },
      { entityId: "FIRM", entityType: "FIRM", label: "Firm" },
    ];
    const scopes = () =>
      ["Account", "Desk", "Firm"].map(
        (name) =>
          (screen.getByRole("radio", { name }) as HTMLButtonElement).disabled,
      );
    const props = { dataSource, entities, onClose: () => undefined };
    const { unmount } = render(
      <KillSwitchDialog {...props} canSupervise={false} />,
    );
    expect(scopes()).toEqual([false, true, true]);
    screen.getByText(/Stopping a desk or the Firm needs/);
    unmount();
    render(<KillSwitchDialog {...props} />);
    expect(scopes()).toEqual([false, false, false]);
    expect(
      screen.queryByText(/Stopping a desk or the Firm needs/) === null,
    ).toBe(true);
  });
});
