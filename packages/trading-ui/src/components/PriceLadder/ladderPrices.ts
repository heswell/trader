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
