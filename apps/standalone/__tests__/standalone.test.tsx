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
import { act, cleanup, render } from "@testing-library/react";
import { FEATURE_MODULES } from "../src/featureModules.generated";
import { loadRemote } from "../src/federationRuntime";
import { StandaloneApp } from "../src/StandaloneApp";
import { ALICE } from "../src/user";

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
  });

  test("signs alice in with the modules her roles allow", async () => {
    setCurrentUser({ authorizations: [...ALICE.roles], name: ALICE.username });
    await act(async () => {
      render(
        <StandaloneApp
          localServers={[createTradingLocalServer(td)]}
          user={ALICE}
        />,
      );
      await new Promise((done) => setTimeout(done, 300));
    });
    const nav = document.querySelector(".vuuPortalNav");
    const labels = [
      ...(nav?.querySelectorAll(".vuuPortalNav-label") ?? []),
    ].map((label) => label.textContent);
    expect(labels).toContain("Watchlist");
    expect(labels).toContain("Price ladder"); // trading-execute
    expect(labels).not.toContain("Desk overview"); // trading-supervisor
    expect(labels).not.toContain("Bots"); // sim-admin
    expect(nav?.textContent).toContain("alice");
  });
});
