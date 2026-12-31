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
import { createDemoControls, finishReset } from "../src/demo";
import { type Market, Standalone } from "../src/Standalone";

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
  let market: Market;
  let reloads: number;

  beforeEach(() => {
    globalThis.fetch = (async () =>
      Response.json({ connectionId: "trading" })) as unknown as typeof fetch;
    td = createTradingTestData({ manualClock: true, oms: { flowRate: 0 } });
    reloads = 0;
    market = {
      demo: createDemoControls(td, () => {
        reloads++;
      }),
      localServers: [createTradingLocalServer(td)],
    };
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

  const createMarket = () => market;
  const open = async (path = "/") => {
    window.history.replaceState(null, "", path);
    await during(() => render(<Standalone createMarket={createMarket} />));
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
    getInstrumentLinkBus().publish("red", { ric: "XOM.N" }, "test");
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
    // Sam's own starting instruments, not Alice's selection
    await waitFor(() =>
      expect(getInstrumentLinkBus().getSelection("red")?.instrument?.ric).toBe(
        "AAPL.OQ",
      ),
    );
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

  const openDemo = async () => {
    await openUserMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /Demo/ }));
    return screen.findByRole("menu", { name: "Demo" });
  };

  test("starts on a page of live data, with an instrument on each channel", async () => {
    await open("/?user=alice");
    await portal("Alice Trader");
    expect(window.location.pathname).toBe("/workspaces/trader");
    await waitFor(() =>
      expect(getInstrumentLinkBus().getSelection("red")?.instrument?.ric).toBe(
        "AAPL.OQ",
      ),
    );
    expect(getInstrumentLinkBus().getSelection("green")?.instrument?.ric).toBe(
      "MSFT.OQ",
    );
    cleanup();
    await open("/?user=sam");
    await portal("Sam Supervisor");
    expect(window.location.pathname).toBe("/oversight/desk");
  });

  test("an address other than the root is kept", async () => {
    await open("/trading/orders?user=alice");
    await portal("Alice Trader");
    expect(window.location.pathname).toBe("/trading/orders");
  });

  test("Demo runs a scenario on the active channel's instrument", async () => {
    await open("/?user=alice");
    await portal("Alice Trader");
    await waitFor(() =>
      expect(
        getInstrumentLinkBus().getSelection("red")?.instrument,
      ).toBeDefined(),
    );
    const list = await openDemo();
    expect(list.textContent).toContain("Run a scenario on AAPL.OQ");
    expect(document.activeElement?.textContent).toContain("Flash crash");
    await during(() =>
      fireEvent.click(screen.getByRole("menuitem", { name: /News jump/ })),
    );
    const [run] = td.sim.scenarios.runs;
    expect(run.name).toBe("news-jump");
    expect(run.targets).toEqual(["AAPL.OQ"]);
    await openDemo();
    expect(
      screen
        .getByRole("menuitem", { name: /News jump/ })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  test("Reset asks first, then clears only this app's saved state", async () => {
    await open("/?user=alice");
    await portal("Alice Trader");
    localStorage.setItem("another-site", "kept");
    const reset = async () => {
      await openDemo();
      fireEvent.click(screen.getByRole("menuitem", { name: /Reset the demo/ }));
      await waitFor(() =>
        expect(document.activeElement?.textContent).toBe("Keep it"),
      );
    };
    await reset();
    fireEvent.click(screen.getByRole("menuitem", { name: "Keep it" }));
    expect(
      screen.getByRole("menuitem", { name: /Reset the demo/ }),
    ).toBeDefined();
    fireEvent.click(screen.getByRole("menuitem", { name: /Reset the demo/ }));
    expect(reloads).toBe(0);
    await during(() =>
      fireEvent.click(screen.getByRole("menuitem", { name: "Reset" })),
    );
    expect(reloads).toBe(1);
    cleanup();
    localStorage.setItem("vuu-portal:trader-portal:state:sam:x", "{}");
    finishReset();
    expect(Object.keys(localStorage)).toEqual(["another-site"]);
    // still signed in, and the next load clears nothing
    expect(sessionStorage.getItem("trader-standalone.user")).toBe("alice");
    localStorage.setItem("vuu-portal:trader-portal:state:sam:x", "{}");
    finishReset();
    expect(localStorage.length).toBe(2);
  });
});
