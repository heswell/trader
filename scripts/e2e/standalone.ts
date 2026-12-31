/**
 * bun run e2e:standalone [--only=<text>] [--throttle=4] [--headed]
 *
 * Checks the public demo site (bun run build:pages) in headless Chrome,
 * served as GitHub Pages serves it. In CI, before the site is published:
 *
 *   1. each seeded user signs in on the sign-in page, lands on their own
 *      start page and has the modules their roles allow, and no others,
 *   2. alice sends an order from the ticket and sees it in Orders; after
 *      Switch user, sam sees it too, and Log out returns to the sign-in page,
 *   3. a deep link opens its page, and again after a reload,
 *   4. the showcase renders an example with live rows.
 *
 * --throttle slows the page's CPU by that factor, as a slow CI runner does.
 *
 * Any page error, console error or failed request fails the run. Needs a
 * Chrome (CHROME_PATH, or an installed one). Failure screenshots: .run/.
 */
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { SEEDED_USERS } from "../../apps/features/trading/src/seededUsers";
import { launchChrome } from "../../packages/perf/src/lib/browser";
import { DEFAULT_BASE } from "../pages/build-site";
import { serveSite } from "../pages/serve-site";

const root = resolve(import.meta.dir, "../..");
const TIMEOUT_MS = 15_000;
/** Each page runs its own market, so only a few at a time. */
const PARALLEL = 3;

const option = (name: string) =>
  process.argv
    .find((arg) => arg.startsWith(`--${name}=`))
    ?.slice(name.length + 3);
const throttle = Number(option("throttle") ?? 1);

const server = serveSite();
const origin = `http://localhost:${server.port}`;
const site = `${origin}${DEFAULT_BASE}`;

const expect = (ok: boolean, message: string) => {
  if (!ok) throw Error(message);
};

const nav = (page: Page) => page.locator(".vuuPortalNav");
const navLink = (page: Page, path: string) =>
  nav(page).locator(`a[href="${DEFAULT_BASE}${path}"]`);
const pathIs = (page: Page, path: string) =>
  page.waitForURL((url) => url.pathname === `${DEFAULT_BASE}${path}`);

/**
 * Opens a page from the nav and waits until it is drawn. The address changes
 * first, with the old page, and its own Orders panel, still there.
 */
const openPage = async (page: Page, path: string) => {
  const link = navLink(page, path);
  await link.click();
  await link.and(page.locator('[aria-current="page"]')).waitFor();
};

const signIn = async (page: Page, name: string) => {
  await page.getByRole("button", { name: new RegExp(name) }).click();
  await nav(page).getByText(name).waitFor();
};

const openUserMenu = async (page: Page, item: RegExp) => {
  await page.locator(".vuuPortalNavUserMenu-trigger").click();
  await page.getByRole("menuitem", { name: item }).click();
};

type Check = [name: string, run: (page: Page) => Promise<void>];

const userChecks = SEEDED_USERS.map(({ name, roles, username }): Check => {
  const supervisor = roles.includes("trading-supervisor");
  /** One nav entry per role: shown to the users who have it, and only them. */
  const entries: [path: string, allowed: boolean][] = [
    ["trading/orders", true],
    ["trading/price-ladder", roles.includes("trading-execute")],
    ["oversight/desk", supervisor],
    ["simulator/bots", roles.includes("sim-admin")],
  ];
  return [
    `${username} signs in`,
    async (page) => {
      await page.goto(site);
      await signIn(page, name);
      await pathIs(page, supervisor ? "oversight/desk" : "workspaces/trader");
      for (const [path, allowed] of entries)
        expect(
          (await navLink(page, path).count()) > 0 === allowed,
          `${path} should ${allowed ? "" : "not "}be in the nav`,
        );
      await page.locator(".vuuTableRow:not(.vuuRowProxy)").first().waitFor();
    },
  ];
});

/** A quantity no seeded order has, to know the order by. */
const QUANTITY = "137";

/** The order in the Orders page, which opens on Working: it is filled. */
const findOwnOrder = async (page: Page) => {
  await openPage(page, "trading/orders");
  await page.getByRole("radio", { exact: true, name: "All" }).click();
  const rows = page.locator(
    ".tradingOrderBlotter .vuuTableRow:not(.vuuRowProxy)",
  );
  const order = rows
    .filter({ has: page.getByText(QUANTITY, { exact: true }) })
    .first();
  // Only the rows in view exist, and the newest are last: scroll down to it.
  await rows.first().hover();
  const deadline = Date.now() + TIMEOUT_MS;
  while (!(await order.isVisible())) {
    expect(Date.now() < deadline, `no order for ${QUANTITY} in Orders`);
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(200);
  }
};

const checks: Check[] = [
  [
    "alice's order is there for sam after Switch user",
    async (page) => {
      await page.goto(site);
      await signIn(page, "Alice Trader");
      const ticket = page.getByRole("form", { name: "Order ticket" });
      await ticket.getByRole("radio", { exact: true, name: "Market" }).click();
      await ticket.getByRole("textbox", { name: "Quantity" }).fill(QUANTITY);
      // held as long as a person does: the limit check may open meanwhile
      await ticket
        .getByRole("button", { name: /^Buy .*AAPL/ })
        .click({ delay: 150 });
      await ticket.getByText(`Filled ${QUANTITY}`).waitFor();
      await findOwnOrder(page);
      await openUserMenu(page, /Switch user/);
      await page.getByRole("menuitemradio", { name: /Sam/ }).click();
      await nav(page).getByText("Sam Supervisor").waitFor();
      await findOwnOrder(page);
      await openUserMenu(page, /Log out/);
      await page.getByText("Choose a user").waitFor();
    },
  ],
  [
    "a deep link opens its page, also after a reload",
    async (page) => {
      const rows = page.locator(
        ".tradingOrderBlotter .vuuTableRow:not(.vuuRowProxy)",
      );
      await page.goto(`${site}trading/orders?user=sam`);
      await rows.first().waitFor();
      await page.reload();
      await rows.first().waitFor();
      await pathIs(page, "trading/orders");
    },
  ],
  [
    "the showcase renders an example",
    async (page) => {
      await page.goto(`${site}showcase/#instrument-grid`);
      await page
        .locator(".tradingInstrumentGrid .vuuTableRow:not(.vuuRowProxy)")
        .first()
        .waitFor();
    },
  ],
  ...userChecks,
];

const runCheck = async (browser: Browser, [name, run]: Check) => {
  const started = performance.now();
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(TIMEOUT_MS);
  if (throttle > 1) {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
  }
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    // Pages answers a deep link's own document with 404.html, status 404
    const document = response.request().resourceType() === "document";
    if (response.status() >= 400 && !document)
      errors.push(`${response.status()} ${response.url()}`);
  });
  page.on("console", (message) => {
    // failed requests are reported above, with their address
    if (message.type() === "error" && !/^Failed to load/.test(message.text()))
      errors.push(message.text());
  });
  let failure: string | undefined;
  try {
    await run(page);
    if (errors.length) failure = errors.join("\n    ");
  } catch (error) {
    failure = [String(error), ...errors].join("\n    ");
  }
  if (failure) {
    mkdirSync(resolve(root, ".run"), { recursive: true });
    const file = `.run/e2e-standalone-${name.replace(/\W+/g, "-")}.png`;
    await page.screenshot({ path: resolve(root, file) }).catch(() => {});
    failure += `\n    screenshot: ${file}`;
  }
  await context.close();
  const seconds = ((performance.now() - started) / 1_000).toFixed(1);
  console.log(`${failure ? "FAIL" : "ok  "} ${name} (${seconds}s)`);
  if (failure) console.error(`    ${failure}`);
  return !failure;
};

const browser = await launchChrome(process.argv.includes("--headed"));
const only = option("only");
const selected = checks.filter(([name]) => !only || name.includes(only));
if (!selected.length) throw Error(`no check matches --only=${only}`);
const queue = [...selected];
let failed = 0;
await Promise.all(
  Array.from({ length: PARALLEL }, async () => {
    for (let next = queue.shift(); next; next = queue.shift())
      if (!(await runCheck(browser, next))) failed++;
  }),
);
await browser.close();
await server.stop(true);
console.log(
  failed
    ? `${failed} of ${selected.length} failed`
    : `${selected.length} passed`,
);
process.exit(failed ? 1 : 0);
