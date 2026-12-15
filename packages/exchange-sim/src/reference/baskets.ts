import { InstrumentType } from "@heswell/trading-schemas";
import type { InstrumentDef } from "./instruments";

/** Where a basket definition's weights come from. */
export type BasketWeightSource = "Simulated market value" | "File";

/** One name in a basket definition. */
export interface BasketConstituent {
  ric: string;
  /** Share of the basket's value, 0..1; a definition's weights sum to 1. */
  weight: number;
}

/**
 * An index a basket can be built from: its constituents and their weights,
 * largest weight first. Every constituent is a listed equity, and all of
 * them trade in one currency.
 */
export interface BasketDefinition {
  /** Short id, e.g. UK100. */
  id: string;
  /** Display name, e.g. UK 100. */
  name: string;
  currency: string;
  /** MIC of the constituents. */
  exchange: string;
  weightSource: BasketWeightSource;
  constituents: readonly BasketConstituent[];
}

/**
 * Basket definitions as a definitions file holds them (JSON): weights in any
 * positive unit (percent, fractions, market values); they are scaled to sum
 * to 1. A definition with the id of a built-in one replaces it.
 */
export interface BasketFileSpec {
  baskets: readonly {
    id: string;
    name?: string;
    constituents: readonly { ric: string; weight: number }[];
  }[];
}

/**
 * The built-in indices: every equity listed on one venue. Names are generic
 * (not real index brands) and weights are the simulated market values, so
 * they are not a real index's weights.
 */
export const BUILT_IN_BASKETS: readonly {
  id: string;
  name: string;
  exchange: string;
}[] = [
  { id: "UK100", name: "UK 100", exchange: "XLON" },
  { id: "US100", name: "US 100", exchange: "XNAS" },
  { id: "HK80", name: "HK 80", exchange: "XHKG" },
];

const isEquity = (i: InstrumentDef) =>
  (i.instrumentType ?? InstrumentType.Equity) === InstrumentType.Equity;

/** Market value in USD at the reference price (0 without fundamentals). */
const marketValueUsd = (i: InstrumentDef) =>
  (i.fundamentals?.sharesOutstanding ?? 0) * i.refPrice * i.usdPerPriceUnit;

/** Weights scaled to sum to 1, largest first (ties by ric). */
const normalise = (
  constituents: readonly BasketConstituent[],
): BasketConstituent[] => {
  const total = constituents.reduce((sum, c) => sum + c.weight, 0);
  return constituents
    .map((c) => ({ ric: c.ric, weight: c.weight / total }))
    .sort((a, b) => b.weight - a.weight || a.ric.localeCompare(b.ric));
};

/**
 * A built-in index: the venue's equities weighted by market value. Names
 * with no market value (no fundamentals) are left out; undefined when the
 * universe has no names on the venue (a small test universe).
 */
export const marketValueBasket = (
  spec: { id: string; name: string; exchange: string },
  universe: readonly InstrumentDef[],
): BasketDefinition | undefined => {
  const members = universe.filter(
    (i) => i.exchange === spec.exchange && isEquity(i) && marketValueUsd(i) > 0,
  );
  const [first] = members;
  if (!first) return undefined;
  return {
    id: spec.id,
    name: spec.name,
    currency: first.currency,
    exchange: first.exchange,
    weightSource: "Simulated market value",
    constituents: normalise(
      members.map((i) => ({ ric: i.ric, weight: marketValueUsd(i) })),
    ),
  };
};

/**
 * Check a definitions file against the universe. Throws one error listing
 * every problem found: an unknown or non-equity ric, a ric listed twice, a
 * weight that is not a positive number, or names in more than one currency.
 */
export const parseBasketFile = (
  file: BasketFileSpec,
  universe: readonly InstrumentDef[],
): BasketDefinition[] => {
  if (!file || !Array.isArray(file.baskets))
    throw Error("exchangeSim baskets file: expected { baskets: [...] }");
  const byRic = new Map(universe.map((i) => [i.ric, i]));
  const problems: string[] = [];
  const ids = new Set<string>();
  const result: BasketDefinition[] = [];
  for (const [n, spec] of file.baskets.entries()) {
    const id = typeof spec?.id === "string" ? spec.id.trim() : "";
    const label = id || `#${n + 1}`;
    if (!id) problems.push(`basket ${label} has no id`);
    else if (ids.has(id)) problems.push(`basket ${id} is defined twice`);
    ids.add(id);
    const list = Array.isArray(spec?.constituents) ? spec.constituents : [];
    if (list.length === 0) problems.push(`${label} has no constituents`);
    const seen = new Set<string>();
    const members: { def: InstrumentDef; weight: number }[] = [];
    for (const c of list) {
      const def = byRic.get(c?.ric);
      if (!def) problems.push(`${label}: unknown ric ${c?.ric}`);
      else if (!isEquity(def))
        problems.push(`${label}: ${c.ric} is not an equity`);
      else if (seen.has(c.ric))
        problems.push(`${label}: ${c.ric} is listed twice`);
      else if (!(typeof c.weight === "number" && c.weight > 0))
        problems.push(`${label}: ${c.ric} weight must be a positive number`);
      else {
        seen.add(c.ric);
        members.push({ def, weight: c.weight });
      }
    }
    const currencies = [...new Set(members.map((m) => m.def.currency))];
    if (currencies.length > 1)
      problems.push(`${label} mixes currencies (${currencies.join(", ")})`);
    const [first] = members;
    if (first && id)
      result.push({
        id,
        name: spec.name?.trim() || id,
        currency: first.def.currency,
        exchange: first.def.exchange,
        weightSource: "File",
        constituents: normalise(
          members.map((m) => ({ ric: m.def.ric, weight: m.weight })),
        ),
      });
  }
  if (problems.length > 0)
    throw Error(`exchangeSim baskets file: ${problems.join("; ")}`);
  return result;
};

/**
 * Every basket definition: the built-in indices, then those from a file. A
 * file definition with a built-in id takes its place.
 */
export const listBasketDefinitions = (
  universe: readonly InstrumentDef[],
  file?: BasketFileSpec,
): BasketDefinition[] => {
  const fromFile = file ? parseBasketFile(file, universe) : [];
  const byId = new Map(fromFile.map((d) => [d.id, d]));
  const builtIn = BUILT_IN_BASKETS.flatMap((spec) => {
    const def = byId.get(spec.id) ?? marketValueBasket(spec, universe);
    return def ? [def] : [];
  });
  const builtInIds = new Set(BUILT_IN_BASKETS.map((s) => s.id));
  return [...builtIn, ...fromFile.filter((d) => !builtInIds.has(d.id))];
};

/**
 * Constituents of the named baskets, in definition order, without
 * duplicates. Throws on an id that names no definition.
 */
export const basketBookRics = (
  definitions: readonly BasketDefinition[],
  ids: readonly string[],
): string[] => {
  const byId = new Map(definitions.map((d) => [d.id, d]));
  const rics = new Set<string>();
  for (const id of ids) {
    const def = byId.get(id);
    if (!def)
      throw Error(
        `exchangeSim.basketBooks: unknown basket ${id} (${[...byId.keys()].join(", ")})`,
      );
    for (const c of def.constituents) rics.add(c.ric);
  }
  return [...rics];
};
