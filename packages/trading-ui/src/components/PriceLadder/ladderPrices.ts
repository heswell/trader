import {
  roundToTick,
  stepTicks,
  type TickSchedule,
  tickSizeAt,
} from "@heswell/trading-schemas";

/**
 * Prices of the ladder rows, top (highest) first: `rowCount` rows on tick
 * increments with `centre` at index `centreIndex(rowCount)`. Band-aware.
 */
export const ladderPrices = (
  centre: number,
  schedule: TickSchedule,
  rowCount: number,
): number[] => {
  const prices: number[] = new Array(rowCount);
  if (rowCount <= 0) return [];
  let price = stepTicks(
    roundToTick(centre, schedule),
    schedule,
    centreIndex(rowCount),
  );
  for (let i = 0; i < rowCount; i++) {
    prices[i] = price;
    price = stepTicks(price, schedule, -1);
  }
  return prices;
};

/** Index of the centre row of a ladder of `rowCount` rows. */
export const centreIndex = (rowCount: number) => Math.floor(rowCount / 2);

/**
 * The price the ladder centres on: mid (rounded to tick), else best bid /
 * ask, else last, else `fallback` (e.g. close / refPrice).
 */
export const ladderReferencePrice = (
  schedule: TickSchedule,
  {
    bestBid,
    bestAsk,
    last,
    fallback,
  }: {
    bestBid?: number;
    bestAsk?: number;
    last?: number;
    fallback?: number;
  },
): number | undefined => {
  const valid = (p: number | undefined): p is number =>
    typeof p === "number" && Number.isFinite(p) && p > 0;
  if (valid(bestBid) && valid(bestAsk)) {
    return roundToTick((bestBid + bestAsk) / 2, schedule, "down");
  }
  const price = [bestBid, bestAsk, last, fallback].find(valid);
  return price === undefined ? undefined : roundToTick(price, schedule);
};

/** Ticks mid may move from the centre row before the ladder follows. */
export const RECENTRE_BAND_TICKS = 2;

/**
 * How long mid must stay outside the band before the ladder follows it, so a
 * noisy market doesn't move every row on every update. The ladder follows at
 * once when the inside market would leave the view (`insideMarketOffScreen`).
 */
export const RECENTRE_DWELL_MS = 750;

/** Where the mid line is drawn: through a price, or under it. */
export interface MidMark {
  price: number;
  at: "on" | "below";
}

/**
 * How long the mid must stay away from its line before the line moves. On a
 * wide spread the mid can jump a few ticks and back many times a second,
 * which looks like two lines.
 */
export const MID_DWELL_MS = 300;

/** The exact place of the mid, or undefined without a spread. */
export const midMark = (
  schedule: TickSchedule,
  bestBid: number | undefined,
  spreadTicks: number,
): MidMark | undefined =>
  bestBid === undefined || !(spreadTicks > 0)
    ? undefined
    : {
        price: stepTicks(bestBid, schedule, Math.ceil(spreadTicks / 2)),
        at: spreadTicks % 2 === 0 ? "on" : "below",
      };

/** True while the line is between the best bid and offer, off their sizes. */
export const midMarkInSpread = (
  { price, at }: MidMark,
  schedule: TickSchedule,
  bestBid: number,
  bestAsk: number,
) =>
  at === "on"
    ? price > bestBid && price < bestAsk
    : price <= bestAsk && stepTicks(price, schedule, -1) >= bestBid;

/**
 * True when `reference` is more than `bandTicks` rows from the centre row,
 * i.e. following should move the ladder (and put mid back on the centre row).
 * Band-aware: counts rows, not price.
 */
export const needsRecentre = (
  prices: readonly number[],
  reference: number,
  bandTicks = RECENTRE_BAND_TICKS,
) => {
  if (prices.length === 0) return true;
  const centre = centreIndex(prices.length);
  const band = Math.max(0, Math.min(bandTicks, centre));
  const high = prices[centre - band];
  const low = prices[Math.min(prices.length - 1, centre + band)];
  return reference > high || reference < low;
};

/**
 * True when the best bid or offer (or `reference` without them) is outside
 * the rows (or within `margin` rows of the edge): following should not wait.
 */
export const insideMarketOffScreen = (
  prices: readonly number[],
  reference: number,
  bestBid?: number,
  bestAsk?: number,
  margin = 0,
) => {
  if (prices.length === 0) return true;
  const edge = Math.max(0, Math.min(margin, centreIndex(prices.length)));
  const top = prices[edge];
  const bottom = prices[prices.length - 1 - edge];
  const high = bestAsk ?? bestBid ?? reference;
  const low = bestBid ?? bestAsk ?? reference;
  return high > top || low < bottom;
};

/**
 * Round-number rows, as fixed reference points while the market moves:
 * "major" every 10 ticks, "minor" every 5 (band-aware).
 */
export const priceLandmark = (
  price: number,
  schedule: TickSchedule,
): "major" | "minor" | undefined => {
  const tick = tickSizeAt(schedule, price);
  if (!(tick > 0)) return undefined;
  const n = Math.round(price / tick);
  return n % 10 === 0 ? "major" : n % 5 === 0 ? "minor" : undefined;
};

/** A row of the compact ladder, top (highest price) first. */
export type CompactLadderRow =
  | {
      kind: "price";
      price: number;
      /** An empty price, shown because its gap is open. */
      open?: boolean;
    }
  | {
      /**
       * `gap`: empty prices left out between two levels. `spread`: the best
       * offer and bid are the neighbours; there even when it hides no price.
       */
      kind: "gap" | "spread";
      /** The prices above and below (exclusive). */
      high: number;
      low: number;
      /** Ticks from `low` to `high`: it hides `ticks - 1` prices. */
      ticks: number;
    };

/** The most prices an open gap shows; a wider one opens from both ends. */
export const OPEN_GAP_MAX_ROWS = 50;

/** Ticks from `low` up to `high` (band-aware). */
export const ticksBetween = (
  high: number,
  low: number,
  schedule: TickSchedule,
): number => {
  if (!(high > low)) return 0;
  const tick = tickSizeAt(schedule, low);
  if (!(tick > 0)) return 0;
  if (tick === tickSizeAt(schedule, stepTicks(high, schedule, -1))) {
    return Math.round((high - low) / tick);
  }
  let n = 0;
  for (let p = low; p < high && n < 1_000_000; n++) {
    p = stepTicks(p, schedule, 1);
  }
  return n;
};

/**
 * Rows of the compact ladder: a row per price in `levels`, a gap row where
 * prices were left out, and a spread row between the best offer and bid.
 * `open` (exclusive bounds) lists every tick of one gap.
 */
export const compactLadderRows = (
  schedule: TickSchedule,
  {
    levels,
    bestBid,
    bestAsk,
    open,
  }: {
    levels: readonly number[];
    bestBid?: number;
    bestAsk?: number;
    open?: { high: number; low: number };
  },
): CompactLadderRow[] => {
  const key = (p: number) => Number(p.toFixed(8));
  const byKey = new Map<number, { price: number; open: boolean }>();
  for (const price of levels) byKey.set(key(price), { price, open: false });
  if (open) {
    const hidden = ticksBetween(open.high, open.low, schedule) - 1;
    const add = (price: number) => {
      if (!byKey.has(key(price))) byKey.set(key(price), { price, open: true });
    };
    const fromTop = hidden > OPEN_GAP_MAX_ROWS ? OPEN_GAP_MAX_ROWS / 2 : hidden;
    for (let i = 1; i <= fromTop; i++) add(stepTicks(open.high, schedule, -i));
    if (hidden > OPEN_GAP_MAX_ROWS) {
      for (let i = 1; i <= fromTop; i++) add(stepTicks(open.low, schedule, i));
    }
  }
  const prices = [...byKey.values()].sort((a, b) => b.price - a.price);
  const same = (a: number, b: number | undefined) =>
    b !== undefined && key(a) === key(b);
  const rows: CompactLadderRow[] = [];
  prices.forEach(({ price, open: isOpen }, i) => {
    const high = prices[i - 1]?.price;
    if (high !== undefined) {
      const ticks = ticksBetween(high, price, schedule);
      if (same(high, bestAsk) && same(price, bestBid)) {
        rows.push({ kind: "spread", high, low: price, ticks });
      } else if (ticks > 1) {
        rows.push({ kind: "gap", high, low: price, ticks });
      }
    }
    rows.push(
      isOpen ? { kind: "price", price, open: true } : { kind: "price", price },
    );
  });
  return rows;
};
