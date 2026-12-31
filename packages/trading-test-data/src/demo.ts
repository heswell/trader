import type {
  ExchangeSimConfig,
  InstrumentDef,
} from "@heswell/exchange-sim/engine";
import {
  FLAT_POSITION,
  markPosition,
  type OmsConfig,
  type Position,
} from "@heswell/oms/engine";
import {
  AlgoStrategy,
  type CreateOrderRequest,
  contractMultiplierOf,
  limitKeyOf,
  LimitMetric,
  OrdType,
  positionKey,
  roundToLot,
  roundToTick,
  Side,
  stepTicks,
  TimeInForce,
  tickScheduleOf,
  usdPerUnit,
} from "@heswell/trading-schemas";
import {
  createTradingTestData,
  LOCAL_EXCHANGE_DEFAULTS,
  type TradingTestData,
  type TradingTestDataOptions,
} from "./createTradingTestData";

/** The demo's market: the browser defaults plus the UK 100 books. */
export const DEMO_EXCHANGE: Partial<ExchangeSimConfig> = {
  ...LOCAL_EXCHANGE_DEFAULTS,
  basketBooks: "UK100",
};

/**
 * The demo's OMS. The background flow trades for the simulated clients, not
 * for the seeded users, who would otherwise see toasts for orders they did
 * not place. `limits` and `limitTemplates` are the trading server's
 * (apps/portal-config/application.trading.conf; a test compares them).
 */
export const DEMO_OMS: Partial<OmsConfig> = {
  // slices worth a fill message: at the default 250 ms a small order that
  // works for an hour trades a share at a time, each with its own toast
  algoSliceMs: 15_000,
  flowAccounts: "CLIENT-01,CLIENT-02,CLIENT-03,CLIENT-04,CLIENT-05",
  clientBots: "pension:1,hedgeFund:1,quant:1",
  limits:
    "FIRM:GROSS_POSITION_NOTIONAL=250000000,FIRM:DAILY_LOSS=3000000,FIRM:ORDER_RATE=300,EQ-US:GROSS_POSITION_NOTIONAL=60000000,EQ-US:DAILY_LOSS=1500000,EQ-EU:GROSS_POSITION_NOTIONAL=60000000,EQ-EU:DAILY_LOSS=1000000,EQ-ASIA:GROSS_POSITION_NOTIONAL=40000000,EQ-ASIA:DAILY_LOSS=1000000,SIM-CLIENTS:GROSS_POSITION_NOTIONAL=150000000",
  limitTemplates:
    "Flow desk:ORDER_QTY=50000,Flow desk:ORDER_NOTIONAL=5000000,Flow desk:POSITION_NOTIONAL=10000000,Flow desk:GROSS_POSITION_NOTIONAL=30000000,Flow desk:NET_DELTA=10000000,Flow desk:DAILY_LOSS=500000,Flow desk:ORDER_RATE=10,Prop trader:ORDER_QTY=20000,Prop trader:ORDER_NOTIONAL=1000000,Prop trader:POSITION_NOTIONAL=3000000,Prop trader:GROSS_POSITION_NOTIONAL=10000000,Prop trader:NET_DELTA=3000000,Prop trader:DAILY_LOSS=1000000,Prop trader:ORDER_RATE=4,Sim client:ORDER_QTY=100000,Sim client:ORDER_NOTIONAL=10000000,Sim client:POSITION_NOTIONAL=50000000,Sim client:GROSS_POSITION_NOTIONAL=100000000,Sim client:ORDER_RATE=20",
};

/** Market time run before the demo opens, so books and trades exist. */
export const DEMO_WARM_UP_MS = 3_000;

/** Bot rates of the names that are only there for the UK 100 basket. */
const QUIET_MM_RATE = 2;
const QUIET_TAKER_RATE = 1;

type SeedOrder = { ric: string; side: Side; usd: number } & (
  | { kind: "market" | "twap" }
  /** `ticks` behind the touch. */
  | { kind: "limit"; ticks: number; cancelled?: boolean }
  /** `bps` beyond the market. */
  | { kind: "stop"; bps: number }
);

interface SeedAccount {
  account: string;
  trader: string;
  /** Position at the start of the day: ric and USD, negative = short. */
  positions: readonly [ric: string, usd: number][];
  orders: readonly SeedOrder[];
}

const { Buy, Sell } = Side;

const SEED_BOOK: readonly SeedAccount[] = [
  {
    account: "ACC-US-01",
    trader: "alice",
    // AAPL is 91% of the account's $10m position limit
    positions: [
      ["AAPL.OQ", 9_100_000],
      ["MSFT.OQ", 3_200_000],
      ["NVDA.OQ", -2_400_000],
      ["AMZN.OQ", 1_100_000],
      ["XOM.N", -900_000],
      ["JPM.N", 700_000],
    ],
    orders: [
      { kind: "market", ric: "MSFT.OQ", side: Buy, usd: 40_000 },
      { kind: "market", ric: "NVDA.OQ", side: Buy, usd: 30_000 },
      { kind: "limit", ric: "AMZN.OQ", side: Buy, usd: 150_000, ticks: 25 },
      { kind: "limit", ric: "JPM.N", side: Sell, usd: 120_000, ticks: 40 },
      { kind: "stop", ric: "AAPL.OQ", side: Sell, usd: 500_000, bps: 60 },
      { kind: "twap", ric: "XOM.N", side: Buy, usd: 400_000 },
      {
        kind: "limit",
        ric: "MSFT.OQ",
        side: Sell,
        usd: 200_000,
        ticks: 60,
        cancelled: true,
      },
    ],
  },
  {
    account: "ACC-US-02",
    trader: "bob",
    positions: [
      ["TSLA.OQ", -2_100_000],
      ["META.OQ", 1_600_000],
      ["GOOGL.OQ", 800_000],
      ["LLY.N", 500_000],
    ],
    orders: [
      { kind: "market", ric: "TSLA.OQ", side: Sell, usd: 35_000 },
      { kind: "market", ric: "GOOGL.OQ", side: Buy, usd: 25_000 },
      { kind: "limit", ric: "META.OQ", side: Sell, usd: 180_000, ticks: 30 },
      { kind: "stop", ric: "TSLA.OQ", side: Buy, usd: 300_000, bps: 80 },
    ],
  },
  {
    account: "ACC-EU-01",
    trader: "carol",
    positions: [
      ["VOD.L", 2_500_000],
      ["SAPG.DE", 1_800_000],
      ["ASML.AS", -1_400_000],
      ["AAL.L", 900_000],
      ["NESN.S", -600_000],
    ],
    orders: [
      { kind: "market", ric: "SAPG.DE", side: Buy, usd: 40_000 },
      { kind: "market", ric: "VOD.L", side: Sell, usd: 30_000 },
      { kind: "limit", ric: "ASML.AS", side: Buy, usd: 160_000, ticks: 8 },
      { kind: "limit", ric: "AAL.L", side: Sell, usd: 90_000, ticks: 12 },
      { kind: "twap", ric: "SAPG.DE", side: Buy, usd: 300_000 },
    ],
  },
  {
    account: "ACC-EU-02",
    trader: "dave",
    positions: [
      ["LVMH.PA", 1_200_000],
      ["ROG.S", -700_000],
      ["ENI.MI", 400_000],
    ],
    orders: [
      { kind: "market", ric: "LVMH.PA", side: Buy, usd: 30_000 },
      { kind: "limit", ric: "ROG.S", side: Buy, usd: 100_000, ticks: 10 },
    ],
  },
  {
    account: "ACC-ASIA-01",
    trader: "erin",
    positions: [
      ["0005.HK", 2_200_000],
      ["0001.HK", -1_100_000],
      ["0003.HK", 800_000],
    ],
    orders: [
      { kind: "market", ric: "0005.HK", side: Buy, usd: 40_000 },
      { kind: "limit", ric: "0001.HK", side: Buy, usd: 120_000, ticks: 10 },
      { kind: "limit", ric: "0003.HK", side: Sell, usd: 80_000, ticks: 12 },
      { kind: "twap", ric: "0005.HK", side: Sell, usd: 250_000 },
    ],
  },
  {
    account: "ACC-ASIA-02",
    trader: "erin",
    positions: [
      ["0011.HK", -600_000],
      ["0006.HK", 400_000],
    ],
    orders: [
      { kind: "market", ric: "0011.HK", side: Buy, usd: 20_000 },
      { kind: "limit", ric: "0006.HK", side: Sell, usd: 60_000, ticks: 10 },
    ],
  },
];

/** Names for the users with no account of their own. */
const DESK_RICS = ["AAPL.OQ", "VOD.L", "0005.HK", "SAPG.DE"];

/** The order the instrument channels are filled in: red first. */
const CHANNELS = ["red", "green", "blue", "yellow"] as const;

const quantityFor = (instrument: InstrumentDef, usd: number, px: number) =>
  Math.max(
    instrument.lotSize,
    roundToLot(
      Math.abs(usd) / (px * usdPerUnit(instrument)),
      instrument.lotSize,
    ),
  );

/** Closing prices of a ric's candles of one interval, by end time. */
const barCloses = (td: TradingTestData, intervalMs: number) => {
  const { data, map } = td.exchange.getTable("bars");
  const label = `${intervalMs / 1000}s`;
  const closes = new Map<string, Map<number, number>>();
  for (const row of data) {
    if (row[map.interval] !== label) continue;
    const ric = String(row[map.ric]);
    let byTime = closes.get(ric);
    if (!byTime) {
      byTime = new Map();
      closes.set(ric, byTime);
    }
    byTime.set(Number(row[map.end]), Number(row[map.close]));
  }
  return closes;
};

/**
 * Positions held since the start of the day, marked through the last half
 * hour's candles so the P&L charts have a history that matches the prices.
 */
const seedPositions = (td: TradingTestData) => {
  const { omsService, sim } = td;
  const { pnlHistory } = omsService;
  const intervalMs = pnlHistory?.options.intervalMs ?? 10_000;
  const closes = barCloses(td, intervalMs);
  const now = sim.clock();
  const times = [
    ...new Set([...closes.values()].flatMap((byTime) => [...byTime.keys()])),
  ]
    .filter((time) => time <= now)
    .sort((a, b) => a - b)
    .slice(-(pnlHistory?.options.length ?? 0) + 1);

  const positions = SEED_BOOK.flatMap(({ account, positions }) =>
    positions.flatMap(([ric, usd]): Position[] => {
      const instrument = sim.getInstrument(ric);
      if (!instrument || !sim.isSimulated(ric)) return [];
      const byTime = closes.get(ric);
      const openPx =
        (times.length > 0 ? byTime?.get(times[0]) : undefined) ??
        instrument.refPrice;
      const size = quantityFor(instrument, usd, openPx);
      const state = {
        ...FLAT_POSITION,
        quantity: Math.sign(usd) * size,
        boughtQty: usd > 0 ? size : 0,
        soldQty: usd < 0 ? size : 0,
        avgCost: openPx,
      };
      return [
        {
          id: positionKey(account, ric),
          account,
          ric,
          currency: instrument.currency,
          // restoreState fills in the instrument, USD and Greek fields
          exchange: "",
          sector: "",
          instrumentType: "",
          underlying: "",
          marketValueUsd: 0,
          totalPnlUsd: 0,
          delta: 0,
          deltaUsd: 0,
          gamma: 0,
          vegaUsd: 0,
          ...state,
          ...markPosition(state, openPx, contractMultiplierOf(instrument)),
          lastUpdate: now,
        },
      ];
    }),
  );

  if (pnlHistory)
    for (const time of times)
      pnlHistory.sample(
        time,
        positions.map((position) => {
          const px = closes.get(position.ric)?.get(time) ?? position.markPx;
          return {
            ...position,
            ...markPosition(
              position,
              px,
              contractMultiplierOf(sim.getInstrument(position.ric)),
            ),
          };
        }),
      );

  omsService.engine.restoreState({
    version: 1,
    orderSeq: 0,
    parents: [],
    children: [],
    fills: [],
    positions,
  });
  omsService.mark();
};

const orderRequest = (
  td: TradingTestData,
  account: string,
  order: SeedOrder,
): CreateOrderRequest | undefined => {
  const { ric, side, usd } = order;
  const instrument = td.sim.getInstrument(ric);
  const top = td.sim.gateway.getTopOfBook(ric);
  if (!instrument || !top || !(top.bid > 0 && top.ask > 0)) return undefined;
  const sign = side === Buy ? 1 : -1;
  const near = side === Buy ? top.bid : top.ask;
  const schedule = tickScheduleOf(instrument);
  const base = {
    account,
    ric,
    side,
    quantity: quantityFor(instrument, usd, near),
  };
  switch (order.kind) {
    case "market":
      return {
        ...base,
        ordType: OrdType.Market,
        timeInForce: TimeInForce.ImmediateOrCancel,
      };
    case "limit":
      return {
        ...base,
        ordType: OrdType.Limit,
        price: stepTicks(near, schedule, -sign * order.ticks),
        timeInForce: TimeInForce.Day,
      };
    case "stop":
      return {
        ...base,
        ordType: OrdType.Stop,
        stopPrice: roundToTick(near * (1 + (sign * order.bps) / 1e4), schedule),
        timeInForce: TimeInForce.Day,
      };
    case "twap":
      return {
        ...base,
        ordType: OrdType.Market,
        timeInForce: TimeInForce.Day,
        strategy: AlgoStrategy.Twap,
        durationMins: 60,
      };
  }
};

const seedOrders = (td: TradingTestData) => {
  const { engine } = td.omsService;
  for (const { account, orders, trader } of SEED_BOOK)
    for (const order of orders) {
      const request = orderRequest(td, account, order);
      if (!request) continue;
      const result = engine.createOrder(request, { user: trader });
      if (result.ok && order.kind === "limit" && order.cancelled)
        engine.cancelOrder({ orderId: result.value.orderId }, { user: trader });
    }
};

/** A draft for each flow trader, and an increase waiting for Sam. */
const seedBasketsAndRequests = ({ omsService, sim }: TradingTestData) => {
  const authorizations = ["trading-view", "trading-execute"];
  for (const [name, account, side] of [
    ["alice", "ACC-US-01", Buy],
    ["carol", "ACC-EU-01", Sell],
  ] as const)
    omsService.baskets.create(
      { name, authorizations },
      {
        account,
        definitionId: "UK100",
        notional: 2_000_000,
        side,
        // VWAP, the default, needs a session close, which this market has not
        strategy: AlgoStrategy.Twap,
      },
    );
  const limitKey = limitKeyOf("ACC-US-02", LimitMetric.PositionNotional);
  omsService.limitMonitor.requestIncrease(
    {
      limitKey,
      soft: 7_500_000,
      expiresAt: sim.clock() + 4 * 3_600_000,
      reason: "Client block in TSLA, to be worked this afternoon",
    },
    { user: "bob" },
  );
};

/**
 * The UK 100 more than doubles the books. Trade the names that only the
 * basket needs slowly, so the market costs little more than without them.
 */
const quietenBasketBooks = ({ sim }: TradingTestData) => {
  const { activeInstruments } = sim.config;
  for (const { instrument, ric } of sim.books.slice(activeInstruments)) {
    if (instrument.exchange !== "XLON") continue;
    for (const simulated of sim.instrumentsFor(ric)) {
      simulated.mmRate = QUIET_MM_RATE;
      simulated.takerRate = QUIET_TAKER_RATE;
    }
  }
};

/**
 * Fill a new market with a demo: positions with a P&L history, orders in
 * every state, a position near its limit, a limit increase to approve and
 * draft baskets. Call it once, with books already trading (warmUpMs, or
 * `advance` with a manual clock) and before any order: it replaces the OMS's
 * positions and orders.
 */
export const seedDemo = (td: TradingTestData) => {
  seedPositions(td);
  seedOrders(td);
  seedBasketsAndRequests(td);
  td.omsService.mark();
};

/** createTradingTestData for a demo: the larger market, already seeded. */
export const createDemoTradingData = ({
  exchange,
  oms,
  ...options
}: TradingTestDataOptions = {}): TradingTestData => {
  const td = createTradingTestData({
    warmUpMs: DEMO_WARM_UP_MS,
    ...options,
    exchange: { ...DEMO_EXCHANGE, ...exchange },
    oms: { ...DEMO_OMS, ...oms },
  });
  if (td.clock) td.advance(DEMO_WARM_UP_MS);
  quietenBasketBooks(td);
  seedDemo(td);
  return td;
};

/**
 * The instrument each channel starts on for a user: their largest
 * positions, or a name from each region for a supervisor.
 */
export const demoChannels = (
  td: TradingTestData,
  username: string,
): Record<string, InstrumentDef> => {
  const own = SEED_BOOK.filter(({ trader }) => trader === username).flatMap(
    ({ positions }) => positions.map(([ric]) => ric),
  );
  const instruments = [...new Set(own.length > 0 ? own : DESK_RICS)]
    .map((ric) => td.sim.getInstrument(ric))
    .filter((instrument) => instrument !== undefined);
  return Object.fromEntries(
    CHANNELS.slice(0, instruments.length).map((channel, i) => [
      channel,
      instruments[i],
    ]),
  );
};
