import {
  basketConstituentKey,
  basketConstituents as constituentsDef,
  basketDefinitions as definitionsDef,
} from "@heswell/trading-schemas";
import type { BasketDefinition } from "../reference/baskets";
import { type PublishTable, RowLayout } from "./rows";

/**
 * Write the basket reference tables: one basketDefinitions row per
 * definition and one basketConstituents row per name. `liveBooks` holds the
 * ids named in exchangeSim.basketBooks. Written once, at attach.
 */
export const publishBaskets = (
  tables: { basketDefinitions: PublishTable; basketConstituents: PublishTable },
  definitions: readonly BasketDefinition[],
  liveBooks: ReadonlySet<string>,
) => {
  const defs = new RowLayout(tables.basketDefinitions, definitionsDef);
  const names = new RowLayout(tables.basketConstituents, constituentsDef);
  for (const d of definitions) {
    const row = defs.row();
    row[defs.idx.basketId] = d.id;
    row[defs.idx.name] = d.name;
    row[defs.idx.currency] = d.currency;
    row[defs.idx.exchange] = d.exchange;
    row[defs.idx.constituentCount] = d.constituents.length;
    row[defs.idx.weightSource] = d.weightSource;
    row[defs.idx.liveBooks] = liveBooks.has(d.id);
    tables.basketDefinitions.insert(row);
    for (const [i, c] of d.constituents.entries()) {
      const r = names.row();
      r[names.idx.key] = basketConstituentKey(d.id, c.ric);
      r[names.idx.basketId] = d.id;
      r[names.idx.ric] = c.ric;
      r[names.idx.weight] = c.weight;
      r[names.idx.rank] = i + 1;
      tables.basketConstituents.insert(r);
    }
  }
};
