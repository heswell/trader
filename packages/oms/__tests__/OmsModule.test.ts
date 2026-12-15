import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { createExchangeSimulator, ExchangeModule } from "@heswell/exchange-sim";
import {
  EXCHANGE_MODULE,
  OMS_MODULE,
  OrdStatus,
  RejectReason,
  type TimeSeriesResponse,
} from "@heswell/trading-schemas";
import {
  ConfigFactory,
  createVuuServerApplication,
  type VuuServer,
  type VuuServerApplication,
  VuuUserWithAuthorizations,
} from "@heswell/vuu-server";
import { createOms } from "../src/engine/OmsService";
import { OmsNotificationModule } from "../src/modules/notifications/OmsNotificationModule";
import { OmsModule } from "../src/modules/oms/OmsModule";
import { TradingRole } from "../src/permissions/access";
import { AAPL, BookSide } from "./fixture";
import { VuuClient } from "./vuuClient";

const ORDER_COLUMNS = [
  "orderId",
  "account",
  "trader",
  "ric",
  "side",
  "quantity",
  "price",
  "status",
  "cumQty",
  "leavesQty",
  "avgPx",
  "version",
  "rejectReason",
];
const SESSION_COLUMNS = [...ORDER_COLUMNS, "vuuMsg"];
const FILL_COLUMNS = [
  "execId",
  "orderId",
  "account",
  "quantity",
  "price",
  "side",
];
const POSITION_COLUMNS = [
  "id",
  "account",
  "ric",
  "quantity",
  "avgCost",
  "markPx",
  "unrealizedPnl",
];

/**
 * End-to-end over the Vuu websocket protocol: EXCHANGE + OMS in one server,
 * order RPCs from OMS viewports, rows updated from exchange fills, and
 * per-user permission filtering.
 */
describe("OmsModule over the Vuu protocol", () => {
  let application: VuuServerApplication;
  let server: VuuServer;
  const sim = createExchangeSimulator({
    config: {
      instruments: "AAPL.OQ,VOD.L",
      mmRate: 0,
      takerRate: 0,
      publishIntervalMs: 20,
    },
  });
  const oms = createOms(sim.gateway, {
    // strict: a user without trading roles sees nothing (eve below)
    config: {
      flowRate: 0,
      markIntervalMs: 20,
      pnlHistoryIntervalMs: 40,
      permissionMode: "strict",
      limits: "FIRM:DAILY_LOSS=3000000,EQ-US:GROSS_POSITION_NOTIONAL=20000000",
    },
    rics: () => sim.books.map((b) => b.ric),
    log: () => {},
    basketDefinitions: () => [
      {
        id: "UKTEST",
        name: "UK test",
        currency: "GBX",
        exchange: "XLON",
        weightSource: "File",
        constituents: [{ ric: "VOD.L", weight: 1 }],
      },
    ],
  });
  // Stand-alone OMS config (permissive auth over plain HTTP) on ephemeral
  // ports. Permissive auth grants no roles, so the test's credential provider
  // assigns them; the token still comes from POST /api/authn.
  const config = ConfigFactory.fromFile(
    resolve(import.meta.dir, "../application.conf"),
    {
      env: {},
      overrides: { "vuu.websocket.port": 0, "vuu.https.port": 0 },
    },
  );
  const roles: Record<string, string[]> = {
    alice: [TradingRole.Execute],
    bob: [TradingRole.Execute],
    sam: [TradingRole.Supervisor],
    risk: [TradingRole.Supervisor],
  };
  const clients: VuuClient[] = [];
  const login = async (name: string) => {
    const token = await VuuClient.fetchToken(
      `http://localhost:${server.restPort}${config.getString("vuu.auth.path")}`,
      name,
    );
    const client = await VuuClient.login(
      `ws://localhost:${server.webSocketPort}${config.getString("vuu.websocket.path")}`,
      token,
    );
    clients.push(client);
    return client;
  };
  const rest = (side: BookSide, price: number, size: number) =>
    sim.getBook(AAPL)?.limit({
      id: `bot-${price}-${size}-${Math.random()}`,
      side,
      price,
      size,
    });

  let alice: VuuClient;
  let bob: VuuClient;
  let sam: VuuClient;
  let aliceOrders: string;
  let bobOrders: string;
  let samOrders: string;

  beforeAll(async () => {
    application = createVuuServerApplication({
      authProviders: {
        credentials: {
          // like permissive auth: logins send no password
          allowsEmptyPassword: true,
          authenticate: async (username) =>
            VuuUserWithAuthorizations(username, roles[username] ?? []),
        },
      },
      config,
      defaultHttpsPort: 0,
      defaultWebSocketPort: 0,
      modules: [
        ExchangeModule(sim),
        OmsModule(oms),
        OmsNotificationModule(oms),
      ],
    });
    await application.lifecycle.start();
    server = application.server;
    expect(server.restUrl).toStartWith("http://");
    alice = await login("alice");
    bob = await login("bob");
    sam = await login("sam");
    aliceOrders = await alice.createViewport(
      OMS_MODULE,
      "parentOrders",
      ORDER_COLUMNS,
    );
    bobOrders = await bob.createViewport(
      OMS_MODULE,
      "parentOrders",
      ORDER_COLUMNS,
    );
    samOrders = await sam.createViewport(
      OMS_MODULE,
      "parentOrders",
      ORDER_COLUMNS,
    );
  });

  afterAll(async () => {
    for (const client of clients) client.close();
    await application?.lifecycle.destroy();
    expect(oms.running).toBe(false);
    oms.dispose();
  });

  test("module starts the OMS once its tables are loaded; accounts are seeded", async () => {
    expect(oms.running).toBe(true);
    expect([...oms.tables.attached].sort() as string[]).toEqual(
      [
        "accounts",
        "childOrders",
        "fills",
        "parentOrders",
        "positions",
        "pnlHistory",
        "accountPnlHistory",
        "clientBots",
        "clientBotParams",
        "orderEntry",
        "baskets",
        "basketLines",
        "limitEntities",
        "limits",
        "limitUtilisation",
        "limitBreaches",
        "limitBreachEvents",
        "limitRequests",
        "killSwitches",
        "limitSetup",
        "limitChangeSets",
        "limitChanges",
        "limitTemplates",
        "limitTemplateLimits",
        "limitTemplateUses",
        "limitTree",
        "limitOverrides",
      ].sort(),
    );
    const vp = await sam.createViewport(OMS_MODULE, "accounts", [
      "account",
      "owner",
      "desk",
      "enabled",
    ]);
    await sam.row(
      vp,
      (r) => r.account === "ACC-ASIA-03" && r.enabled === false,
    );
    // 7 seeded trader accounts + the 5 Sim clients accounts
    expect(sam.rowsOf(vp)).toHaveLength(12);
  });

  test("limit tables: a trader sees their accounts, desk and the Firm", async () => {
    const columns = ["limitKey", "entityId", "metric", "soft", "used", "state"];
    const aliceLimits = await alice.createViewport(
      OMS_MODULE,
      "limitUtilisation",
      columns,
    );
    const samLimits = await sam.createViewport(
      OMS_MODULE,
      "limitUtilisation",
      columns,
    );
    await alice.row(aliceLimits, (r) => r.entityId === "FIRM");
    await sam.row(samLimits, (r) => r.entityId === "ACC-EU-01");
    const entities = (rows: Record<string, unknown>[]) =>
      [...new Set(rows.map((r) => r.entityId))].sort();
    expect(entities(alice.rowsOf(aliceLimits))).toEqual([
      "ACC-US-01",
      "EQ-US",
      "FIRM",
    ]);
    expect(entities(sam.rowsOf(samLimits))).toContain("ACC-ASIA-03");
    expect(
      alice.rowsOf(aliceLimits).find((r) => r.entityId === "EQ-US"),
    ).toMatchObject({
      metric: "GROSS_POSITION_NOTIONAL",
      soft: 20_000_000,
      state: "OK",
    });
    const tree = await alice.createViewport(OMS_MODULE, "limitEntities", [
      "entityId",
      "parentId",
    ]);
    await alice.row(tree, (r) => r.entityId === "ACC-US-01");
    expect(
      alice
        .rowsOf(tree)
        .map((r) => r.entityId)
        .sort(),
    ).toEqual(["ACC-US-01", "EQ-US", "FIRM"]);
  });

  test("limit setup: an edit session saved as a change set, approved by another supervisor", async () => {
    const risk = await login("risk");
    const columns = [
      "limitKey",
      "entityId",
      "metric",
      "ric",
      "warnPct",
      "soft",
      "hardPct",
      "status",
      "changeSetId",
    ];
    const setupVp = await risk.createViewport(
      OMS_MODULE,
      "limitSetup",
      columns,
    );
    const QTY = "ACC-ASIA-03:ORDER_QTY";
    const BARC = "ACC-ASIA-03:POSITION_NOTIONAL:BARC.L";
    await risk.row(setupVp, (r) => r.limitKey === QTY && r.warnPct === 80);

    // as vuu-ui's createSessionDataSource
    const begun = await risk.rpc(OMS_MODULE, setupVp, "createSessionTable", {
      copyOption: "All",
      sessionType: "edit",
    });
    expect(begun.type).toBe("SUCCESS_RESULT");
    const session = await risk.createViewport(
      OMS_MODULE,
      begun.data?.sessionTable as string,
      columns,
    );
    await risk.row(session, (r) => r.limitKey === QTY);
    const edit = (key: string, column: string, data: unknown) =>
      risk.rpc(OMS_MODULE, session, "editCell", { key, column, data });
    expect(await edit(QTY, "metric", "X")).toMatchObject({
      errorMessage: expect.stringMatching(/not editable/),
    });
    expect(await edit(QTY, "warnPct", 120)).toMatchObject({
      errorMessage: expect.stringMatching(/Warn %/),
    });
    expect(await edit(QTY, "warnPct", 75)).toMatchObject({
      type: "SUCCESS_RESULT",
    });
    expect(
      await risk.rpc(OMS_MODULE, session, "addRow", {
        key: BARC,
        data: {
          limitKey: BARC,
          entityId: "ACC-ASIA-03",
          metric: "POSITION_NOTIONAL",
          scope: "PER_RIC",
          ric: "BARC.L",
          soft: 3_500_000,
          warnPct: 80,
          hardPct: 110,
        },
      }),
    ).toMatchObject({ type: "SUCCESS_RESULT" });

    // no reason given: the session stays open
    expect(
      await risk.rpc(OMS_MODULE, session, "endEditSession", { save: true }),
    ).toMatchObject({
      type: "ERROR_RESULT",
      errorMessage: expect.stringMatching(/reason/),
    });
    expect(
      await risk.rpc(OMS_MODULE, setupVp, "setLimitChangeReason", {
        reason: "ASIA rebalance",
      }),
    ).toMatchObject({ type: "SUCCESS_RESULT" });
    const saved = await risk.rpc(OMS_MODULE, session, "endEditSession", {
      save: true,
    });
    expect(saved).toMatchObject({ type: "SUCCESS_RESULT" });
    const changeSetId = saved.data?.changeSetId as string;
    await risk.row(
      setupVp,
      (r) => r.limitKey === BARC && r.status === "PENDING",
    );
    expect(oms.engine.limits.limits.get(QTY)?.warning).toBe(
      (oms.engine.limits.limits.get(QTY)?.soft ?? 0) * 0.8,
    );

    // the maker can't approve their own set; another supervisor can
    expect(
      await risk.rpc(OMS_MODULE, setupVp, "approveLimitChanges", {
        changeSetId,
      }),
    ).toMatchObject({ type: "ERROR_RESULT" });
    const samSetup = await sam.createViewport(
      OMS_MODULE,
      "limitSetup",
      columns,
    );
    expect(
      await sam.rpc(OMS_MODULE, samSetup, "approveLimitChanges", {
        changeSetId,
        comment: "ok",
      }),
    ).toMatchObject({
      type: "SUCCESS_RESULT",
      data: { changeSetId, status: "APPROVED" },
    });
    await risk.row(setupVp, (r) => r.limitKey === QTY && r.warnPct === 75);
    expect(oms.engine.limits.limits.get(BARC)?.soft).toBe(3_500_000);
  });

  test("limit tree: a session keeps inherited values up to date, and is never saved", async () => {
    const risk = await login("risk");
    const columns = ["nodeId", "orderNotional", "orderNotionalEff"];
    const tree = await risk.createViewport(OMS_MODULE, "limitTree", columns);
    const own = (await risk.row(tree, (r) => r.nodeId === "ACC-EU-01"))
      .orderNotional;
    expect(own).toBeGreaterThan(0);
    const begun = await risk.rpc(OMS_MODULE, tree, "createSessionTable", {
      copyOption: "All",
      sessionType: "edit",
    });
    expect(begun.type).toBe("SUCCESS_RESULT");
    const session = await risk.createViewport(
      OMS_MODULE,
      begun.data?.sessionTable as string,
      columns,
    );
    const edit = (key: string, column: string, data: unknown) =>
      risk.rpc(OMS_MODULE, session, "editCell", { key, column, data });
    const below = (vp: string) =>
      risk.rpc(OMS_MODULE, vp, "getOwnValuesBelow", {
        key: "EQ-EU",
        column: "orderNotional",
      });
    expect(await edit("EQ-EU", "label", "X")).toMatchObject({
      errorMessage: expect.stringMatching(/not editable/),
    });
    expect(await edit("EQ-EU", "orderNotional", 0)).toMatchObject({
      errorMessage: expect.stringMatching(/over 0/),
    });
    expect(await edit("EQ-EU", "orderNotional", 1_234_567)).toMatchObject({
      type: "SUCCESS_RESULT",
    });
    expect(await below(tree)).toMatchObject({ type: "ERROR_RESULT" });
    expect((await below(session)).data).toContainEqual({
      key: "ACC-EU-01",
      value: own,
    });
    // cleared: the account takes its desk's value
    expect(await edit("ACC-EU-01", "orderNotional", null)).toMatchObject({
      type: "SUCCESS_RESULT",
    });
    await risk.row(
      session,
      (r) =>
        r.nodeId === "ACC-EU-01" &&
        r.orderNotional === null &&
        r.orderNotionalEff === 1_234_567,
    );
    expect(
      await risk.rpc(OMS_MODULE, session, "endEditSession", { save: true }),
    ).toMatchObject({
      type: "ERROR_RESULT",
      errorMessage: expect.stringMatching(/limitSetup session/),
    });
    expect(
      await risk.rpc(OMS_MODULE, session, "endEditSession", { save: false }),
    ).toMatchObject({ type: "SUCCESS_RESULT" });
    expect(
      risk.rowsOf(tree).find((r) => r.nodeId === "ACC-EU-01")?.orderNotional,
    ).toBe(own);
  });

  test("limit templates: imported, edited and saved without approval; only a supervisor saves", async () => {
    const columns = [
      "templateLimitKey",
      "templateId",
      "template",
      "metric",
      "period",
      "warnPct",
      "soft",
      "hardPct",
    ];
    const risk = await login("risk");
    const templates = await risk.createViewport(OMS_MODULE, "limitTemplates", [
      "templateId",
      "name",
      "limits",
    ]);
    const limits = await risk.createViewport(
      OMS_MODULE,
      "limitTemplateLimits",
      columns,
    );
    const open = async (
      client: VuuClient,
      vp: string,
      copyOption: "All" | "Empty",
    ) => {
      const begun = await client.rpc(OMS_MODULE, vp, "createSessionTable", {
        copyOption,
        sessionType: copyOption === "Empty" ? "import" : "edit",
      });
      expect(begun.type).toBe("SUCCESS_RESULT");
      return client.createViewport(
        OMS_MODULE,
        begun.data?.sessionTable as string,
        [
          ...columns,
          ...(copyOption === "Empty" ? ["vuuRowNum"] : []),
          "vuuMsg",
        ],
      );
    };
    const KEY = "server-desk:ORDER_QTY";

    // as vuu's CSV upload: rows added to an empty session, numbered
    const importing = await open(risk, limits, "Empty");
    expect(
      await risk.rpc(OMS_MODULE, importing, "addRow", {
        key: KEY,
        data: {
          templateLimitKey: KEY,
          template: "Server desk",
          metric: "ORDER_QTY",
          soft: 20_000,
          vuuRowNum: 2,
          vuuMsg: "",
        },
      }),
    ).toMatchObject({ type: "SUCCESS_RESULT" });
    expect(
      await risk.rpc(OMS_MODULE, importing, "endEditSession", { save: true }),
    ).toMatchObject({
      type: "SUCCESS_RESULT",
      data: { templateIds: ["server-desk"] },
    });
    await risk.row(
      templates,
      (r) => r.templateId === "server-desk" && r.limits === 1,
    );
    await risk.row(
      limits,
      (r) =>
        r.templateLimitKey === KEY &&
        r.templateId === "server-desk" &&
        r.warnPct === 80 &&
        r.hardPct === 100,
    );

    const session = await open(risk, limits, "All");
    await risk.row(session, (r) => r.templateLimitKey === KEY);
    const edit = (column: string, data: unknown) =>
      risk.rpc(OMS_MODULE, session, "editCell", { key: KEY, column, data });
    expect(await edit("metric", "X")).toMatchObject({
      errorMessage: expect.stringMatching(/not editable/),
    });
    expect(await edit("soft", 0)).toMatchObject({ type: "ERROR_RESULT" });
    expect(await edit("soft", 30_000)).toMatchObject({
      type: "SUCCESS_RESULT",
    });
    expect(
      await risk.rpc(OMS_MODULE, session, "endEditSession", { save: true }),
    ).toMatchObject({ type: "SUCCESS_RESULT" });
    await risk.row(
      limits,
      (r) => r.templateLimitKey === KEY && r.soft === 30_000,
    );
    expect(oms.limitSetup.changeSets.size).toBe(1);

    // a trader reads templates but can't save them
    const aliceLimits = await alice.createViewport(
      OMS_MODULE,
      "limitTemplateLimits",
      columns,
    );
    await alice.row(aliceLimits, (r) => r.templateLimitKey === KEY);
    const aliceSession = await open(alice, aliceLimits, "All");
    await alice.row(aliceSession, (r) => r.templateLimitKey === KEY);
    await alice.rpc(OMS_MODULE, aliceSession, "editCell", {
      key: KEY,
      column: "soft",
      data: 1,
    });
    expect(
      await alice.rpc(OMS_MODULE, aliceSession, "endEditSession", {
        save: true,
      }),
    ).toMatchObject({
      type: "ERROR_RESULT",
      errorMessage: expect.stringMatching(/trading-supervisor/),
    });
    await alice.rpc(OMS_MODULE, aliceSession, "endEditSession", {
      save: false,
    });
    expect(
      oms.limitTemplates.templates.get("server-desk")?.limits[0].soft,
    ).toBe(30_000);
  });

  test("createOrder RPC -> exchange fill -> parentOrders, fills, positions rows", async () => {
    rest(BookSide.SELL, 170, 100);
    const fills = await alice.createViewport(OMS_MODULE, "fills", FILL_COLUMNS);
    const positions = await alice.createViewport(
      OMS_MODULE,
      "positions",
      POSITION_COLUMNS,
    );
    const result = await alice.rpc(OMS_MODULE, aliceOrders, "createOrder", {
      account: "ACC-US-01",
      ric: AAPL,
      side: "BUY",
      ordType: "LIMIT",
      quantity: 60,
      price: 170,
      clOrdId: "ui-1",
    });
    // read before toMatchObject: bun mutates the received object with asymmetric matchers
    const orderId = result.data?.orderId;
    expect(result).toMatchObject({
      type: "SUCCESS_RESULT",
      data: {
        orderId: expect.stringMatching(/^O-\d+$/),
        clOrdId: "ui-1",
        status: OrdStatus.Filled,
      },
    });
    expect(
      await alice.row(
        aliceOrders,
        (r) => r.orderId === orderId && r.status === OrdStatus.Filled,
      ),
    ).toMatchObject({
      account: "ACC-US-01",
      trader: "alice",
      cumQty: 60,
      leavesQty: 0,
      avgPx: 170,
    });
    expect(await alice.row(fills, (r) => r.orderId === orderId)).toMatchObject({
      quantity: 60,
      price: 170,
      side: "BUY",
    });
    expect(
      await alice.row(
        positions,
        (r) => r.id === "ACC-US-01|AAPL.OQ" && r.quantity === 60,
      ),
    ).toMatchObject({ avgCost: 170, markPx: 170 });
  });

  test("pnlHistory / accountPnlHistory are permission filtered like positions", async () => {
    const columns = ["id", "account", "ric", "time", "quantity", "markPx"];
    const accountColumns = [
      "id",
      "account",
      "time",
      "positions",
      "netExposure",
    ];
    const aliceHistory = await alice.createViewport(
      OMS_MODULE,
      "pnlHistory",
      columns,
    );
    const bobHistory = await bob.createViewport(
      OMS_MODULE,
      "pnlHistory",
      columns,
    );
    const samTotals = await sam.createViewport(
      OMS_MODULE,
      "accountPnlHistory",
      accountColumns,
    );
    const bobTotals = await bob.createViewport(
      OMS_MODULE,
      "accountPnlHistory",
      accountColumns,
    );
    expect(
      await alice.row(
        aliceHistory,
        (r) => r.account === "ACC-US-01" && r.ric === AAPL,
      ),
    ).toMatchObject({ quantity: 60, markPx: 170 });
    expect(
      await sam.row(samTotals, (r) => r.account === "ACC-US-01"),
    ).toMatchObject({ positions: 1, netExposure: 60 * 170 });
    // a few more samples: bob (ACC-US-02 only, no position) sees nothing
    await Bun.sleep(150);
    expect(bob.rowsOf(bobHistory)).toEqual([]);
    expect(bob.rowsOf(bobTotals)).toEqual([]);
    expect(
      alice.rowsOf(aliceHistory).every((r) => r.account === "ACC-US-01"),
    ).toBe(true);
  });

  test("positionPrices join carries market data and the OMS RPCs", async () => {
    const vp = await alice.createViewport(OMS_MODULE, "positionPrices", [
      "id",
      "account",
      "quantity",
      "last",
      "phase",
    ]);
    expect(
      await alice.row(
        vp,
        (r) => r.id === "ACC-US-01|AAPL.OQ" && r.last === 170,
      ),
    ).toMatchObject({ quantity: 60, phase: "CONTINUOUS" });
    // RPCs work from the join viewport too
    const result = await alice.rpc(OMS_MODULE, vp, "createOrder", {
      account: "ACC-US-01",
      ric: AAPL,
      side: "BUY",
      ordType: "LIMIT",
      quantity: 5,
      price: 160,
    });
    expect(result.type).toBe("SUCCESS_RESULT");
    expect(
      await alice.rpc(OMS_MODULE, vp, "cancelOrder", {
        orderId: result.data?.orderId,
      }),
    ).toMatchObject({
      type: "SUCCESS_RESULT",
      data: { status: OrdStatus.Cancelled },
    });
  });

  test("positionPrices join is permission filtered per viewport user", async () => {
    // bob takes 10 of the 40 still resting at 170 for his own account
    const bought = await bob.rpc(OMS_MODULE, bobOrders, "createOrder", {
      account: "ACC-US-02",
      ric: AAPL,
      side: "BUY",
      ordType: "LIMIT",
      quantity: 10,
      price: 170,
    });
    expect(bought).toMatchObject({
      type: "SUCCESS_RESULT",
      data: { status: OrdStatus.Filled },
    });
    const columns = ["id", "account", "quantity", "last"];
    const aliceVp = await alice.createViewport(
      OMS_MODULE,
      "positionPrices",
      columns,
    );
    const bobVp = await bob.createViewport(
      OMS_MODULE,
      "positionPrices",
      columns,
    );
    const samVp = await sam.createViewport(
      OMS_MODULE,
      "positionPrices",
      columns,
    );
    await alice.row(aliceVp, (r) => r.id === "ACC-US-01|AAPL.OQ");
    await bob.row(bobVp, (r) => r.id === "ACC-US-02|AAPL.OQ");
    await sam.row(samVp, (r) => r.id === "ACC-US-01|AAPL.OQ");
    await sam.row(samVp, (r) => r.id === "ACC-US-02|AAPL.OQ");
    expect(alice.rowsOf(aliceVp).every((r) => r.account === "ACC-US-01")).toBe(
      true,
    );
    expect(bob.rowsOf(bobVp).every((r) => r.account === "ACC-US-02")).toBe(
      true,
    );
  });

  test("amend and cancel RPCs, with contract errors", async () => {
    const created = await alice.rpc(OMS_MODULE, aliceOrders, "createOrder", {
      account: "ACC-US-01",
      ric: AAPL,
      side: "BUY",
      ordType: "LIMIT",
      quantity: 100,
      price: 165,
    });
    const orderId = created.data?.orderId;
    expect(
      await alice.rpc(OMS_MODULE, aliceOrders, "amendOrder", {
        orderId,
        price: 165.5,
        quantity: 120,
      }),
    ).toEqual({
      type: "SUCCESS_RESULT",
      data: { orderId, status: OrdStatus.Replaced },
    });
    await alice.row(
      aliceOrders,
      (r) =>
        r.orderId === orderId &&
        r.version === 1 &&
        r.price === 165.5 &&
        r.quantity === 120,
    );
    expect(
      await alice.rpc(OMS_MODULE, aliceOrders, "amendOrder", { orderId }),
    ).toMatchObject({
      type: "ERROR_RESULT",
      errorMessage: expect.stringMatching(/^INVALID_REQUEST/),
    });
    expect(
      await alice.rpc(OMS_MODULE, aliceOrders, "cancelOrder", { orderId }),
    ).toEqual({
      type: "SUCCESS_RESULT",
      data: { orderId, status: OrdStatus.Cancelled },
    });
    expect(
      await alice.rpc(OMS_MODULE, aliceOrders, "cancelOrder", { orderId }),
    ).toMatchObject({
      type: "ERROR_RESULT",
      errorMessage: expect.stringMatching(/^TOO_LATE_TO_CANCEL/),
    });
  });

  test("risk rejects return ERROR_RESULT and show as REJECTED rows", async () => {
    const result = await alice.rpc(OMS_MODULE, aliceOrders, "createOrder", {
      account: "ACC-US-01",
      ric: AAPL,
      side: "BUY",
      ordType: "LIMIT",
      quantity: 60_000,
      price: 170,
    });
    expect(result).toMatchObject({
      type: "ERROR_RESULT",
      errorMessage: expect.stringMatching(/^EXCEEDS_MAX_QUANTITY: /),
    });
    await alice.row(
      aliceOrders,
      (r) =>
        r.status === OrdStatus.Rejected &&
        r.rejectReason === RejectReason.ExceedsMaxQuantity &&
        r.quantity === 60_000,
    );
  });

  test("rejects publish topic-tagged rows to NOTIFICATIONS, filtered by account", async () => {
    const columns = [
      "id",
      "type",
      "level",
      "topic",
      "title",
      "audience",
      "account",
      "orderId",
    ];
    const aliceNotes = await alice.createViewport(
      "NOTIFICATIONS",
      "notifications",
      columns,
    );
    const bobNotes = await bob.createViewport(
      "NOTIFICATIONS",
      "notifications",
      columns,
    );
    await alice.rpc(OMS_MODULE, aliceOrders, "createOrder", {
      account: "ACC-US-01",
      ric: AAPL,
      side: "SELL",
      ordType: "LIMIT",
      quantity: 70_000,
      price: 170,
    });
    const note = await alice.row(
      aliceNotes,
      (r) => r.topic === "orders" && String(r.title).includes("SELL 70000"),
    );
    expect(note).toMatchObject({
      type: "silent",
      level: "ERROR",
      audience: "alice",
      account: "ACC-US-01",
    });
    await Bun.sleep(100);
    expect(
      bob.rowsOf(bobNotes).filter((r) => r.account === "ACC-US-01"),
    ).toEqual([]);
  });

  test("permission filter: traders see own accounts, supervisor sees all", async () => {
    const created = await bob.rpc(OMS_MODULE, bobOrders, "createOrder", {
      account: "ACC-US-02",
      ric: AAPL,
      side: "SELL",
      ordType: "LIMIT",
      quantity: 10,
      price: 175,
    });
    expect(created.type).toBe("SUCCESS_RESULT");
    const bobsId = created.data?.orderId;
    await bob.row(bobOrders, (r) => r.orderId === bobsId);
    await sam.row(samOrders, (r) => r.orderId === bobsId);
    await sam.row(samOrders, (r) => r.account === "ACC-US-01");
    expect(bob.rowsOf(bobOrders).every((r) => r.account === "ACC-US-02")).toBe(
      true,
    );
    expect(
      alice.rowsOf(aliceOrders).every((r) => r.account === "ACC-US-01"),
    ).toBe(true);

    // bob cannot trade or see alice's account; sam (no trading-execute) cannot trade
    expect(
      await bob.rpc(OMS_MODULE, bobOrders, "createOrder", {
        account: "ACC-US-01",
        ric: AAPL,
        side: "BUY",
        ordType: "LIMIT",
        quantity: 1,
        price: 170,
      }),
    ).toMatchObject({
      errorMessage: expect.stringMatching(/^PERMISSION_DENIED/),
    });
    const alicesId = alice.rowsOf(aliceOrders)[0]?.orderId;
    expect(
      await bob.rpc(OMS_MODULE, bobOrders, "cancelOrder", {
        orderId: alicesId,
      }),
    ).toMatchObject({ errorMessage: expect.stringMatching(/^UNKNOWN_ORDER/) });
    expect(
      await sam.rpc(OMS_MODULE, samOrders, "cancelOrder", { orderId: bobsId }),
    ).toMatchObject({
      errorMessage: expect.stringMatching(/^PERMISSION_DENIED/),
    });
    expect(await bob.rpc(OMS_MODULE, bobOrders, "cancelAll", {})).toEqual({
      type: "SUCCESS_RESULT",
      data: { orderIds: [bobsId] },
    });
  });

  test("invalid params are INVALID_REQUEST", async () => {
    expect(
      await alice.rpc(OMS_MODULE, aliceOrders, "createOrder", {
        account: "ACC-US-01",
      }),
    ).toMatchObject({
      type: "ERROR_RESULT",
      errorMessage: expect.stringMatching(/^INVALID_REQUEST/),
    });
  });

  test("blotter edit session: save amends / cancels through the OMS", async () => {
    const make = async (price: number) =>
      (
        await alice.rpc(OMS_MODULE, aliceOrders, "createOrder", {
          account: "ACC-US-01",
          ric: AAPL,
          side: "BUY",
          ordType: "LIMIT",
          quantity: 10,
          price,
        })
      ).data?.orderId as string;
    const toAmend = await make(161);
    const toCancel = await make(162);
    await alice.row(aliceOrders, (r) => r.orderId === toCancel);

    // edits are refused outside a session
    expect(
      await alice.rpc(OMS_MODULE, aliceOrders, "editCell", {
        key: toAmend,
        column: "price",
        data: 1,
      }),
    ).toMatchObject({ type: "ERROR_RESULT" });

    const begun = await alice.rpc(
      OMS_MODULE,
      aliceOrders,
      "beginEditSession",
      {},
    );
    expect(begun.type).toBe("SUCCESS_RESULT");
    const sessionTable = begun.data?.sessionTable as string;
    const session = await alice.createViewport(
      OMS_MODULE,
      sessionTable,
      ORDER_COLUMNS,
    );
    // the session copy is permission filtered too
    await alice.row(session, (r) => r.orderId === toAmend);
    expect(alice.rowsOf(session).every((r) => r.account === "ACC-US-01")).toBe(
      true,
    );

    expect(
      await alice.rpc(OMS_MODULE, session, "editCell", {
        key: toAmend,
        column: "side",
        data: "SELL",
      }),
    ).toMatchObject({ errorMessage: expect.stringMatching(/not editable/) });
    expect(
      await alice.rpc(OMS_MODULE, session, "addRow", { key: "x", data: {} }),
    ).toMatchObject({ type: "ERROR_RESULT" });
    expect(
      await alice.rpc(OMS_MODULE, session, "editCell", {
        key: toAmend,
        column: "price",
        data: 161.5,
      }),
    ).toMatchObject({ type: "SUCCESS_RESULT" });
    expect(
      await alice.rpc(OMS_MODULE, session, "deleteRow", { key: toCancel }),
    ).toMatchObject({ type: "SUCCESS_RESULT" });

    const saved = await alice.rpc(OMS_MODULE, session, "endEditSession", {
      save: true,
    });
    expect(saved).toMatchObject({ type: "SUCCESS_RESULT" });
    expect(saved.data?.results).toEqual(
      expect.arrayContaining([
        { orderId: toAmend, action: "amendOrder", status: OrdStatus.Replaced },
        {
          orderId: toCancel,
          action: "cancelOrder",
          status: OrdStatus.Cancelled,
        },
      ]),
    );
    expect(oms.engine.getOrder(toAmend)?.state).toMatchObject({
      price: 161.5,
      version: 1,
    });
    expect(oms.engine.getOrder(toCancel)?.state.status).toBe(
      OrdStatus.Cancelled,
    );
  });

  test("blotter edit session: stale rows fail unless forced", async () => {
    const orderId = (
      await alice.rpc(OMS_MODULE, aliceOrders, "createOrder", {
        account: "ACC-US-01",
        ric: AAPL,
        side: "BUY",
        ordType: "LIMIT",
        quantity: 10,
        price: 163,
      })
    ).data?.orderId as string;
    await alice.row(aliceOrders, (r) => r.orderId === orderId);
    const begun = await alice.rpc(
      OMS_MODULE,
      aliceOrders,
      "beginEditSession",
      {},
    );
    const session = await alice.createViewport(
      OMS_MODULE,
      begun.data?.sessionTable as string,
      SESSION_COLUMNS,
    );
    await alice.row(session, (r) => r.orderId === orderId);
    expect(
      await alice.rpc(OMS_MODULE, session, "editCell", {
        key: orderId,
        column: "quantity",
        data: 15,
      }),
    ).toMatchObject({ type: "SUCCESS_RESULT" });

    // the order changes underneath the session (another viewport amends it)
    expect(
      await alice.rpc(OMS_MODULE, aliceOrders, "amendOrder", {
        orderId,
        price: 163.5,
      }),
    ).toMatchObject({ type: "SUCCESS_RESULT" });
    await alice.row(
      aliceOrders,
      (r) => r.orderId === orderId && r.version === 1,
    );

    expect(
      await alice.rpc(OMS_MODULE, session, "endEditSession", { save: true }),
    ).toEqual({ type: "ERROR_RESULT", errorMessage: "stale update" });
    expect(oms.engine.getOrder(orderId)?.state.quantity).toBe(10);
    // the session stays open; the row says which columns moved
    const staleRow = await alice.row(
      session,
      (r) => r.orderId === orderId && String(r.vuuMsg).includes("stale:"),
    );
    expect(String(staleRow.vuuMsg)).toMatch(
      new RegExp(`stale:${orderId}:(\\w+\\|)*version`),
    );

    expect(
      await alice.rpc(OMS_MODULE, session, "endEditSession", {
        save: true,
        force: true,
      }),
    ).toMatchObject({
      type: "SUCCESS_RESULT",
      data: {
        results: [
          { orderId, action: "amendOrder", status: OrdStatus.Replaced },
        ],
      },
    });
    expect(oms.engine.getOrder(orderId)?.state).toMatchObject({
      quantity: 15,
      version: 2,
    });
  });

  const limitOrder = async (client: VuuClient, vp: string, price: number) => {
    const created = await client.rpc(OMS_MODULE, vp, "createOrder", {
      account: client === bob ? "ACC-US-02" : "ACC-US-01",
      ric: AAPL,
      side: "BUY",
      ordType: "LIMIT",
      quantity: 10,
      price,
    });
    expect(created.type).toBe("SUCCESS_RESULT");
    const orderId = created.data?.orderId as string;
    await client.row(vp, (r) => r.orderId === orderId);
    return orderId;
  };
  const beginSession = async (client: VuuClient, vp: string) => {
    const begun = await client.rpc(OMS_MODULE, vp, "beginEditSession", {});
    expect(begun.type).toBe("SUCCESS_RESULT");
    return client.createViewport(
      OMS_MODULE,
      begun.data?.sessionTable as string,
      SESSION_COLUMNS,
    );
  };

  test("blotter edit session: order validation on edit, OMS rejects keep the session open", async () => {
    const orderId = await limitOrder(alice, aliceOrders, 164);
    const session = await beginSession(alice, aliceOrders);
    await alice.row(session, (r) => r.orderId === orderId);
    const edit = (column: string, data: unknown) =>
      alice.rpc(OMS_MODULE, session, "editCell", {
        key: orderId,
        column,
        data,
      });

    // key, system and other columns are refused, values are type checked
    expect(await edit("orderId", "x")).toMatchObject({
      errorMessage: expect.stringMatching(/not editable/),
    });
    expect(await edit("vuuMsg", "x")).toMatchObject({
      errorMessage: expect.stringMatching(/not editable/),
    });
    expect(await edit("quantity", "lots")).toMatchObject({
      errorMessage: expect.stringMatching(/invalid value/),
    });
    // amend validation (validateCellEdit)
    expect(await edit("price", -1)).toMatchObject({
      errorMessage: expect.stringMatching(/^INVALID_PRICE/),
    });
    expect(await edit("quantity", 0)).toMatchObject({
      errorMessage: expect.stringMatching(/^INVALID_QUANTITY/),
    });
    expect(await edit("quantity", "12")).toMatchObject({
      type: "SUCCESS_RESULT",
    });

    // a risk reject at save fails it (upstream issue 18) and keeps the session
    expect(await edit("quantity", 60_000)).toMatchObject({
      type: "SUCCESS_RESULT",
    });
    expect(
      await alice.rpc(OMS_MODULE, session, "endEditSession", { save: true }),
    ).toMatchObject({
      type: "ERROR_RESULT",
      errorMessage: expect.stringMatching(
        new RegExp(`^${orderId}: ${RejectReason.ExceedsMaxQuantity}`),
      ),
    });
    expect(oms.engine.getOrder(orderId)?.state.quantity).toBe(10);
    expect(await edit("quantity", 20)).toMatchObject({
      type: "SUCCESS_RESULT",
    });
    expect(
      await alice.rpc(OMS_MODULE, session, "endEditSession", { save: true }),
    ).toMatchObject({ type: "SUCCESS_RESULT" });
    expect(oms.engine.getOrder(orderId)?.state.quantity).toBe(20);
  });

  test("blotter edit session: hidden rows, other sessions and other tables are refused", async () => {
    const bobsId = await limitOrder(bob, bobOrders, 166);
    const alicesId = await limitOrder(alice, aliceOrders, 166);
    const session = await beginSession(alice, aliceOrders);
    await alice.row(session, (r) => r.orderId === alicesId);
    // bob's order was not copied, and cannot be edited or deleted
    expect(alice.rowsOf(session).some((r) => r.orderId === bobsId)).toBe(false);
    expect(
      await alice.rpc(OMS_MODULE, session, "editCell", {
        key: bobsId,
        column: "price",
        data: 1,
      }),
    ).toMatchObject({ errorMessage: expect.stringMatching(/not found/) });
    expect(
      await alice.rpc(OMS_MODULE, session, "deleteRow", { key: bobsId }),
    ).toMatchObject({ errorMessage: expect.stringMatching(/not found/) });

    // bob cannot drive alice's session viewport
    const notFound = { errorMessage: `viewport not found ${session}` };
    expect(
      await bob.rpc(OMS_MODULE, session, "deleteRow", { key: alicesId }),
    ).toMatchObject(notFound);
    expect(
      await bob.rpc(OMS_MODULE, session, "endEditSession", { save: true }),
    ).toMatchObject(notFound);

    // no session of a session, no sessions on other OMS tables
    expect(
      await alice.rpc(OMS_MODULE, session, "beginEditSession", {}),
    ).toMatchObject({ type: "ERROR_RESULT" });
    const fills = await alice.createViewport(OMS_MODULE, "fills", FILL_COLUMNS);
    expect(
      await alice.rpc(OMS_MODULE, fills, "beginEditSession", {}),
    ).toMatchObject({
      errorMessage:
        "beginEditSession: only parentOrders, limitSetup, limitTree and limitTemplateLimits support edit sessions",
    });

    expect(
      await alice.rpc(OMS_MODULE, session, "endEditSession", { save: false }),
    ).toMatchObject({ type: "SUCCESS_RESULT" });
    expect(oms.engine.getOrder(bobsId)?.state.status).toBe(OrdStatus.New);
  });

  test("blotter edit session: strict mode, and users without trading-execute cannot save", async () => {
    const orderId = await limitOrder(alice, aliceOrders, 167);
    const eve = await login("eve");
    const eveOrders = await eve.createViewport(
      OMS_MODULE,
      "parentOrders",
      ORDER_COLUMNS,
    );
    const eveSession = await beginSession(eve, eveOrders);
    // strict: no roles, no rows
    await Bun.sleep(100);
    expect(eve.rowsOf(eveOrders)).toEqual([]);
    expect(eve.rowsOf(eveSession)).toEqual([]);
    expect(
      await eve.rpc(OMS_MODULE, eveSession, "deleteRow", { key: orderId }),
    ).toMatchObject({ errorMessage: expect.stringMatching(/not found/) });

    // a supervisor without trading-execute sees the order and may edit the
    // session, but canSaveSession refuses the save
    const samSession = await beginSession(sam, samOrders);
    await sam.row(samSession, (r) => r.orderId === orderId);
    expect(
      await sam.rpc(OMS_MODULE, samSession, "deleteRow", { key: orderId }),
    ).toMatchObject({ type: "SUCCESS_RESULT" });
    expect(
      await sam.rpc(OMS_MODULE, samSession, "endEditSession", { save: true }),
    ).toEqual({
      type: "ERROR_RESULT",
      errorMessage: `${RejectReason.PermissionDenied}: sam may not trade`,
    });
    expect(oms.engine.getOrder(orderId)?.state.status).toBe(OrdStatus.New);
  });

  test("order ticket: editCell through orderEntryPrices, errors in vuuMsg, sendOrder", async () => {
    const columns = [
      "entryId",
      "user",
      "ric",
      "quantity",
      "price",
      "tickSize",
      "bid",
      "ask",
      "orderId",
      "vuuMsg",
    ];
    const vp = await alice.createViewport(
      OMS_MODULE,
      "orderEntryPrices",
      columns,
    );
    const opened = await alice.rpc(OMS_MODULE, vp, "openOrderEntry", {
      ticketId: "module-test",
      ric: AAPL,
    });
    expect(opened).toMatchObject({
      type: "SUCCESS_RESULT",
      data: { entryId: "alice:module-test" },
    });
    const key = "alice:module-test";
    // the joined row has the instrument static and the empty-field errors
    const first = await alice.row(
      vp,
      (r) => r.entryId === key && String(r.vuuMsg).includes("MISSING_PRICE"),
    );
    expect(first.tickSize as number).toBeGreaterThan(0);

    // wrong types are refused; business errors are stored and reported
    expect(
      await alice.rpc(OMS_MODULE, vp, "editCell", {
        key,
        column: "ordType",
        data: "ICEBERG",
      }),
    ).toMatchObject({ type: "ERROR_RESULT" });
    expect(
      await alice.rpc(OMS_MODULE, vp, "editCell", {
        key,
        column: "bid",
        data: 1,
      }),
    ).toMatchObject({ errorMessage: expect.stringMatching(/not editable/) });
    for (const [column, data] of [
      ["quantity", 100],
      ["price", 160.003],
    ] as const) {
      expect(
        await alice.rpc(OMS_MODULE, vp, "editCell", { key, column, data }),
      ).toMatchObject({ type: "SUCCESS_RESULT" });
    }
    await alice.row(
      vp,
      (r) =>
        r.entryId === key &&
        r.price === 160.003 &&
        String(r.vuuMsg).includes("INVALID_TICK_SIZE"),
    );
    expect(
      await alice.rpc(OMS_MODULE, vp, "sendOrder", { entryId: key }),
    ).toMatchObject({ type: "ERROR_RESULT" });

    await alice.rpc(OMS_MODULE, vp, "editCell", {
      key,
      column: "price",
      data: 160,
    });
    await alice.row(vp, (r) => r.entryId === key && r.vuuMsg === "");
    const sent = await alice.rpc(OMS_MODULE, vp, "sendOrder", {
      entryId: key,
    });
    expect(sent.type).toBe("SUCCESS_RESULT");
    const orderId = sent.data?.orderId;
    await alice.row(
      vp,
      (r) => r.entryId === key && r.orderId === orderId && r.quantity === 0,
    );

    // other users neither see nor edit alice's row
    const bobVp = await bob.createViewport(
      OMS_MODULE,
      "orderEntryPrices",
      columns,
    );
    await Bun.sleep(100);
    expect(bob.rowsOf(bobVp)).toEqual([]);
    expect(
      await bob.rpc(OMS_MODULE, bobVp, "editCell", {
        key,
        column: "quantity",
        data: 1,
      }),
    ).toMatchObject({ type: "ERROR_RESULT" });
    expect(
      await alice.rpc(OMS_MODULE, vp, "closeOrderEntry", { entryId: key }),
    ).toMatchObject({ type: "SUCCESS_RESULT" });
  });

  test("basket drafts: createBasket, editCell through basketLinePrices, owner only", async () => {
    const lineColumns = [
      "key",
      "ric",
      "owner",
      "weightPct",
      "quantity",
      "valueUsd",
      "bid",
      "ask",
    ];
    const linesVp = await alice.createViewport(
      OMS_MODULE,
      "basketLinePrices",
      lineColumns,
    );
    const created = await alice.rpc(OMS_MODULE, linesVp, "createBasket", {
      definitionId: "UKTEST",
      side: "BUY",
      notional: 1_000_000,
    });
    expect(created.type).toBe("SUCCESS_RESULT");
    const basketId = String(created.data?.basketId);
    const key = `${basketId}|VOD.L`;
    const first = await alice.row(
      linesVp,
      (r) => r.key === key && (r.quantity as number) > 0,
    );
    expect(first.valueUsd as number).toBeLessThanOrEqual(1_000_000);

    // a line's weight is edited on the join; a joined column is not
    expect(
      await alice.rpc(OMS_MODULE, linesVp, "editCell", {
        key,
        column: "weightPct",
        data: 50,
      }),
    ).toMatchObject({ type: "SUCCESS_RESULT" });
    await alice.row(linesVp, (r) => r.key === key && r.weightPct === 50);
    expect(
      await alice.rpc(OMS_MODULE, linesVp, "editCell", {
        key,
        column: "bid",
        data: 1,
      }),
    ).toMatchObject({ type: "ERROR_RESULT" });

    // the basket row, edited directly
    const basketVp = await alice.createViewport(OMS_MODULE, "baskets", [
      "basketId",
      "owner",
      "notional",
      "strategy",
      "status",
    ]);
    await alice.row(
      basketVp,
      (r) => r.basketId === basketId && r.strategy === "VWAP",
    );
    expect(
      await alice.rpc(OMS_MODULE, basketVp, "editCell", {
        key: basketId,
        column: "notional",
        data: 2_000_000,
      }),
    ).toMatchObject({ type: "SUCCESS_RESULT" });
    await alice.row(
      basketVp,
      (r) => r.basketId === basketId && r.notional === 2_000_000,
    );

    // bob sees neither the draft nor its lines, and cannot change them
    const bobBaskets = await bob.createViewport(OMS_MODULE, "baskets", [
      "basketId",
    ]);
    const bobLines = await bob.createViewport(
      OMS_MODULE,
      "basketLinePrices",
      lineColumns,
    );
    await Bun.sleep(100);
    expect(bob.rowsOf(bobBaskets)).toEqual([]);
    expect(bob.rowsOf(bobLines)).toEqual([]);
    expect(
      await bob.rpc(OMS_MODULE, bobLines, "editCell", {
        key,
        column: "weightPct",
        data: 1,
      }),
    ).toMatchObject({ type: "ERROR_RESULT" });
    expect(
      await bob.rpc(OMS_MODULE, bobBaskets, "deleteBasket", { basketId }),
    ).toMatchObject({ type: "ERROR_RESULT" });

    expect(
      await alice.rpc(OMS_MODULE, basketVp, "deleteBasket", { basketId }),
    ).toMatchObject({ type: "SUCCESS_RESULT" });
  });

  test("sendBasket: checked, sent as orders tagged with the basket", async () => {
    const basketVp = await alice.createViewport(OMS_MODULE, "baskets", [
      "basketId",
      "status",
      "checkState",
      "sentBy",
    ]);
    const created = await alice.rpc(OMS_MODULE, basketVp, "createBasket", {
      definitionId: "UKTEST",
      side: "BUY",
      notional: 100_000,
      strategy: "DMA",
    });
    const basketId = String(created.data?.basketId);
    const checked = await alice.rpc(OMS_MODULE, basketVp, "checkBasket", {
      basketId,
    });
    expect(checked).toMatchObject({
      type: "SUCCESS_RESULT",
      data: { basketId, state: "OK" },
    });
    await alice.row(
      basketVp,
      (r) => r.basketId === basketId && r.checkState === "OK",
    );
    expect(
      await alice.rpc(OMS_MODULE, basketVp, "sendBasket", { basketId }),
    ).toMatchObject({ type: "SUCCESS_RESULT" });
    await alice.row(
      basketVp,
      (r) =>
        r.basketId === basketId && r.sentBy === "alice" && r.status !== "DRAFT",
    );
    const orders = await alice.createViewport(OMS_MODULE, "parentOrders", [
      "orderId",
      "ric",
      "basketId",
      "clOrdId",
    ]);
    const order = await alice.row(orders, (r) => r.basketId === basketId);
    expect(order).toMatchObject({
      ric: "VOD.L",
      clOrdId: `${basketId}.VOD.L.1`,
    });
  });

  test("timeSeries is answered for any user on an EXCHANGE viewport", async () => {
    const vp = await sam.createViewport(EXCHANGE_MODULE, "instruments", [
      "ric",
    ]);
    const result = await sam.rpc(EXCHANGE_MODULE, vp, "timeSeries", {
      ric: AAPL,
      fields: "mid,spreadBps",
      points: 400,
      start: Date.now() - 3_600_000,
    });
    expect(result.type).toBe("SUCCESS_RESULT");
    const data = result.data as unknown as TimeSeriesResponse;
    expect(data.series.map((s) => s.field)).toEqual(["mid", "spreadBps"]);
    // a week of generated 1 s history in front of the live points
    expect(data.series[0].sourcePoints).toBeGreaterThanOrEqual(3_599);
    expect(data.series[0].t.length).toBeLessThanOrEqual(402);
    expect(
      await sam.rpc(EXCHANGE_MODULE, vp, "timeSeries", {
        ric: "NOPE",
        points: 10,
      }),
    ).toMatchObject({
      errorMessage: expect.stringMatching(/^UNKNOWN_INSTRUMENT/),
    });
  });

  test("a time-series subscription streams its buckets as rows", async () => {
    const vp = await sam.createViewport(
      EXCHANGE_MODULE,
      "timeSeriesBuckets",
      ["id", "subId", "field", "bucket", "width", "count", "last"],
      'subId = "sam-1"',
    );
    const now = Date.now();
    const result = await sam.rpc(EXCHANGE_MODULE, vp, "setTimeSeriesWindow", {
      subId: "sam-1",
      ric: AAPL,
      start: now - 600_000,
      end: now,
      points: 40,
    });
    expect(result.type).toBe("SUCCESS_RESULT");
    const data = result.data as { bucketMs: number; buckets: number };
    expect(data.bucketMs).toBe(8_000);
    const row = await sam.row(
      vp,
      (r) => r.field === "mid" && r.width === 8_000,
    );
    expect(row.count).toBe(8);
    expect(sam.rowsOf(vp).length).toBe(data.buckets);
    // another user cannot move or close it
    const aliceVp = await alice.createViewport(EXCHANGE_MODULE, "instruments", [
      "ric",
    ]);
    expect(
      await alice.rpc(EXCHANGE_MODULE, aliceVp, "closeTimeSeries", {
        subId: "sam-1",
      }),
    ).toMatchObject({
      type: "ERROR_RESULT",
      errorMessage: expect.stringContaining("another user"),
    });
  });

  test("EXCHANGE and OMS modules coexist", async () => {
    const vp = await alice.createViewport(EXCHANGE_MODULE, "prices", [
      "ric",
      "last",
    ]);
    await alice.row(vp, (r) => r.ric === AAPL && r.last === 170);
    const bars = await alice.createViewport(EXCHANGE_MODULE, "bars", [
      "id",
      "ric",
      "interval",
      "close",
      "volume",
      "backfilled",
    ]);
    // the live fill at 170 (backfilled history is also present)
    expect(
      await alice.row(
        bars,
        (r) => r.ric === AAPL && r.interval === "1m" && r.backfilled === false,
      ),
    ).toMatchObject({ close: 170 });
  });

  test("session limit: a user may hold five tabs; a sixth is refused (4003) until one closes", async () => {
    expect(config.getNumber("vuu.server.maxSessionsPerUser")).toBe(5);
    expect(config.getString("vuu.server.sessionLimitPolicy")).toBe(
      "reject-new",
    );
    const tabs: VuuClient[] = [];
    for (let i = 0; i < 5; i++) tabs.push(await login("tabby"));
    await expect(login("tabby")).rejects.toThrow(/^login closed 4003: /);
    for (const tab of tabs) {
      const vp = await tab.createViewport(EXCHANGE_MODULE, "prices", ["ric"]);
      await tab.row(vp, (r) => r.ric === AAPL);
    }
    tabs[0].close();
    await Bun.sleep(100);
    const sixth = await login("tabby");
    const vp = await sixth.createViewport(EXCHANGE_MODULE, "prices", ["ric"]);
    await sixth.row(vp, (r) => r.ric === AAPL);
  });
});
