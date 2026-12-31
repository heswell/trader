import { PORTAL_ID } from "@heswell/trading-portal-host/src/App";
import { demoChannels, type TradingTestData } from "@heswell/trading-test-data";
import type { SelectedInstrument } from "@heswell/trading-ui";
import { toBrowserPath } from "./basePath";

export interface DemoScenario {
  /** Name in the simulator (packages/exchange-sim/scenarios). */
  name: string;
  title: string;
  detail: string;
  /** Runs on one instrument; otherwise on the whole market. */
  single: boolean;
}

/** The scenarios offered in the Demo menu; the Simulator pages have them all. */
export const DEMO_SCENARIOS: readonly DemoScenario[] = [
  {
    name: "flash-crash",
    title: "Flash crash",
    detail: "A seller sweeps the book, then a halt. 1 min",
    single: true,
  },
  {
    name: "news-jump",
    title: "News jump",
    detail: "The price jumps 1.5%. 90 sec",
    single: true,
  },
  {
    name: "liquidity-crunch",
    title: "Liquidity crunch",
    detail: "Wide spreads and thin books. 90 sec",
    single: true,
  },
  {
    name: "client-liquidation",
    title: "Client liquidation",
    detail: "A client sells $1.8m in slices. 10 min",
    single: true,
  },
  {
    name: "calm",
    title: "Calm market",
    detail: "Every instrument at half its volatility. 2 min",
    single: false,
  },
];

export interface DemoControls {
  /** Each channel's instrument on a user's first visit. */
  channels(username: string): Record<string, SelectedInstrument>;
  /** Whether an instrument has a live order book. */
  hasBook(ric: string): boolean;
  /** Names of the scenarios running now. */
  running(): string[];
  /** Starts a scenario, on `ric` when given; returns its instruments. */
  run(name: string, ric?: string): readonly string[];
  /** Clears every user's saved state and starts a new market. */
  reset(): void;
}

/** Set for the reload that `reset` makes. */
const RESET_KEY = "trader-standalone.reset";

/**
 * Finish a reset: delete what every user saved. Done on the next load, not
 * before leaving, because the portal saves once more as the page closes.
 * Only this app's keys: a host such as GitHub Pages shares one storage
 * between sites.
 */
export const finishReset = () => {
  try {
    if (sessionStorage.getItem(RESET_KEY) === null) return;
    sessionStorage.removeItem(RESET_KEY);
    for (const key of Object.keys(localStorage))
      if (key.includes(PORTAL_ID)) localStorage.removeItem(key);
  } catch {
    // storage unavailable: nothing was saved
  }
};

export const createDemoControls = (
  td: TradingTestData,
  reload = () => window.location.replace(toBrowserPath("/")),
): DemoControls => ({
  channels: (username) => demoChannels(td, username),
  hasBook: (ric) => td.sim.isSimulated(ric),
  running: () =>
    td.sim.scenarios.runs
      .filter(({ status }) => status === "RUNNING")
      .map(({ name }) => name),
  run: (name, ric) =>
    td.sim.scenarios.run(name, ric ? { rics: [ric] } : {}, { user: "demo" })
      .targets,
  reset: () => {
    try {
      sessionStorage.setItem(RESET_KEY, "1");
    } catch {
      // storage unavailable: nothing to clear
    }
    reload();
  },
});
