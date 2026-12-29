import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { TRADING_FEATURES } from "@heswell/trading-features/src/catalog";
import {
  createTradingTestData,
  setCurrentUser,
  type TradingTestData,
} from "@heswell/trading-test-data";
import { createTradingLocalServer } from "@heswell/trading-test-data/react";
import { getInstrumentLinkBus } from "@heswell/trading-ui";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { FEATURE_MODULES } from "../src/featureModules.generated";
import { loadRemote } from "../src/federationRuntime";
import { Standalone } from "../src/Standalone";

describe("feature loading", () => {
  test("every catalog feature has a chunk whose source exists", () => {
    expect(Object.keys(FEATURE_MODULES).sort()).toEqual(
      TRADING_FEATURES.map(
        (f) => `${f.mfScope}/${f.expose.replace("./", "")}`,
      ).sort(),
    );
    const features = resolve(import.meta.dir, "../../features/trading");
    for (const f of TRADING_FEATURES)
      expect(existsSync(resolve(features, `${f.source}.tsx`))).toBe(true);
  });

  test("an unknown feature is refused by name", async () => {
    await expect(loadRemote("nope/Nope")).rejects.toThrow("nope/Nope");
  });
});

describe("standalone app", () => {
  const realFetch = globalThis.fetch;
  let td: TradingTestData;

  beforeEach(() => {
    globalThis.fetch = (async () =>
      Response.json({ connectionId: "trading" })) as unknown as typeof fetch;
    td = createTradingTestData({ manualClock: true, oms: { flowRate: 0 } });
  });

  afterEach(() => {
    cleanup();
    setCurrentUser(undefined);
    td.dispose();
    globalThis.fetch = realFetch;
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  const open = async (path = "/") => {
    window.history.replaceState(null, "", path);
    await during(() =>
      render(<Standalone localServers={[createTradingLocalServer(td)]} />),
    );
  };
  /** Renders inside one act: the portal suspends until its state loads. */
  const during = (action: () => unknown) =>
    act(async () => {
      action();
      await new Promise((done) => setTimeout(done, 300));
    });
  const portal = (name: string) =>
    waitFor(() => expect(nav()?.textContent).toContain(name), {
      timeout: 4_000,
    });
  const nav = () => document.querySelector(".vuuPortalNav");
  const navLabels = () =>
    [...(nav()?.querySelectorAll(".vuuPortalNav-label") ?? [])].map(
      (label) => label.textContent,
    );
  const openUserMenu = async () => {
    fireEvent.click(
      nav()?.querySelector(".vuuPortalNavUserMenu-trigger") as HTMLElement,
    );
    await screen.findByRole("menuitem", { name: /Switch user/ });
  };

  test("asks who you are, then opens with the modules their roles allow", async () => {
    await open();
    expect(nav()).toBeNull();
    const alice = screen.getByRole("button", { name: /Alice Trader/ });
    expect(document.activeElement).toBe(alice);
    await during(() => fireEvent.click(alice));
    await portal("Alice Trader");
    expect(navLabels()).toContain("Watchlist");
    expect(navLabels()).toContain("Price ladder"); // trading-execute
    expect(navLabels()).not.toContain("Desk overview"); // trading-supervisor
    expect(navLabels()).not.toContain("Bots"); // sim-admin
    expect(nav()?.textContent).toContain("Alice Trader");
  });

  test("arrow keys move between users across the groups", async () => {
    await open();
    const focused = () => document.activeElement?.textContent;
    const press = (key: string) =>
      fireEvent.keyDown(document.activeElement as Element, { key });
    for (let i = 0; i < 4; i++) press("ArrowDown");
    expect(focused()).toContain("Dave Viewer");
    press("ArrowUp");
    expect(focused()).toContain("Erin Trader");
    press("End");
    expect(focused()).toContain("Portal Admin");
    press("ArrowDown");
    expect(focused()).toContain("Alice Trader");
  });

  test("?user= signs in, leaves the address, and a reload keeps the user", async () => {
    await open("/trading/orders?user=sam&x=1");
    await portal("Sam Supervisor");
    expect(navLabels()).toContain("Desk overview");
    expect(window.location.search).toBe("?x=1");
    cleanup();
    await open();
    await portal("Sam Supervisor");
    expect(navLabels()).toContain("Desk overview");
  });

  test("an unknown ?user= says so and asks", async () => {
    await open("/?user=samm");
    expect(screen.getByText(/There is no user called “samm”/)).toBeDefined();
    expect(nav()).toBeNull();
  });

  test("Switch user changes user, clears the channels, keeps orders", async () => {
    await open("/?user=alice");
    await portal("Alice Trader");
    const { ric } = td.sim.books[0];
    td.rpc(
      "createOrder",
      {
        account: "ACC-US-01",
        ric,
        side: "BUY",
        ordType: "MARKET",
        quantity: 1,
      },
      { authorizations: ["trading-execute"], name: "alice" },
    );
    getInstrumentLinkBus().publish("red", { ric }, "test");
    await openUserMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /Switch user/ }));
    const current = await screen.findByRole("menuitemradio", { checked: true });
    expect(current.textContent).toContain("Alice Trader");
    expect(document.activeElement).toBe(current);
    await during(() =>
      fireEvent.click(screen.getByRole("menuitemradio", { name: /Sam/ })),
    );
    await portal("Sam Supervisor");
    expect(navLabels()).toContain("Desk overview");
    expect(sessionStorage.getItem("trader-standalone.user")).toBe("sam");
    expect(
      getInstrumentLinkBus().getSelection("red")?.instrument,
    ).toBeUndefined();
    expect(td.oms.getTable("parentOrders").data.length).toBe(1);
  });

  test("Log out returns to the sign-in page", async () => {
    await open("/?user=alice");
    await portal("Alice Trader");
    await openUserMenu();
    await during(() =>
      fireEvent.click(screen.getByRole("menuitem", { name: /Log out/ })),
    );
    await waitFor(() =>
      expect(screen.getByText("Choose a user")).toBeDefined(),
    );
    expect(sessionStorage.getItem("trader-standalone.user")).toBeNull();
  });
});
