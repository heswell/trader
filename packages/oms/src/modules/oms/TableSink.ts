import {
  accounts,
  childOrders,
  fills,
  omsTables,
  parentOrders,
  positions,
  type TableDefinition,
  toRowArray,
} from "@heswell/trading-schemas";
import type { OmsSink, RemovedKeys } from "../../engine/OmsEngine";
import type {
  AccountPnlHistoryRow,
  PnlHistoryRow,
  PnlHistorySink,
} from "../../engine/PnlHistory";

type RowValue = string | number | boolean;

/** Structural subset of a vuu-server DataTable used by the OMS. */
export interface OmsTable {
  readonly columnMap: Record<string, number>;
  readonly columns: readonly unknown[];
  insert(row: RowValue[]): unknown;
  updateByKey(key: string, values: Record<string, RowValue>): unknown;
  rowIndexAtKey(key: string): number;
  delete(key: string): unknown;
}

export type OmsTableName = keyof typeof omsTables;

/**
 * OmsSink writing to the Vuu tables. Rows emitted before a table's provider
 * has loaded are buffered (latest per key) and written on attach.
 */
export class TableSink implements OmsSink, PnlHistorySink {
  #tables: Partial<Record<OmsTableName, OmsTable>> = {};
  #pending = new Map<OmsTableName, Map<string, Record<string, unknown>>>();
  /** Rows written (insert + update + delete) per table, for perf stats. */
  readonly writes: Record<OmsTableName, number> = {
    accounts: 0,
    parentOrders: 0,
    childOrders: 0,
    fills: 0,
    positions: 0,
    pnlHistory: 0,
    accountPnlHistory: 0,
    clientBots: 0,
    clientBotParams: 0,
    orderEntry: 0,
    baskets: 0,
    basketLines: 0,
    limitEntities: 0,
    limits: 0,
    limitUtilisation: 0,
    limitBreaches: 0,
    limitBreachEvents: 0,
    limitRequests: 0,
    killSwitches: 0,
    limitOverrides: 0,
    limitSetup: 0,
    limitChangeSets: 0,
    limitChanges: 0,
    limitTemplates: 0,
    limitTemplateLimits: 0,
    limitTemplateUses: 0,
    limitTree: 0,
  };

  attach(name: OmsTableName, table: OmsTable) {
    this.#tables[name] = table;
    const pending = this.#pending.get(name);
    this.#pending.delete(name);
    if (pending) for (const row of pending.values()) this.#write(name, row);
  }

  get attached() {
    return Object.keys(this.#tables) as OmsTableName[];
  }

  #write(name: OmsTableName, values: Record<string, unknown>) {
    const def: TableDefinition = omsTables[name];
    const key = String(values[def.keyField]);
    const table = this.#tables[name];
    if (!table) {
      let pending = this.#pending.get(name);
      if (!pending) {
        pending = new Map();
        this.#pending.set(name, pending);
      }
      pending.set(key, values);
      return;
    }
    this.writes[name]++;
    if (table.rowIndexAtKey(key) === -1) {
      const ordered = toRowArray(def, values as never);
      const row: RowValue[] = new Array(table.columns.length).fill(0);
      // an explicit null stays empty (optional columns, e.g. clientBotParams.min)
      def.columns.forEach(({ name: column }, i) => {
        row[table.columnMap[column]] =
          values[column] === null ? (null as never) : ordered[i];
      });
      table.insert(row);
    } else {
      table.updateByKey(key, values as Record<string, RowValue>);
    }
  }

  account = (row: object) =>
    this.#write(accounts.name as OmsTableName, { ...row });
  parentOrder = (row: Record<string, unknown>) =>
    this.#write(parentOrders.name as OmsTableName, row);
  childOrder = (row: Record<string, unknown>) =>
    this.#write(childOrders.name as OmsTableName, row);
  fill = (row: object) => this.#write(fills.name as OmsTableName, { ...row });
  position = (row: object) =>
    this.#write(positions.name as OmsTableName, { ...row });
  pnlHistory = (row: PnlHistoryRow) => this.#write("pnlHistory", { ...row });
  accountPnlHistory = (row: AccountPnlHistoryRow) =>
    this.#write("accountPnlHistory", { ...row });

  clientBot = (row: object) => this.#write("clientBots", { ...row });
  clientBotParam = (row: object) => this.#write("clientBotParams", { ...row });
  limitEntity = (row: object) => this.#write("limitEntities", { ...row });
  limit = (row: object) => this.#write("limits", { ...row });
  limitUtilisation = (row: object) =>
    this.#write("limitUtilisation", { ...row });
  limitBreach = (row: object) => this.#write("limitBreaches", { ...row });
  limitBreachEvent = (row: object) =>
    this.#write("limitBreachEvents", { ...row });
  limitRequest = (row: object) => this.#write("limitRequests", { ...row });
  killSwitch = (row: object) => this.#write("killSwitches", { ...row });
  limitOverride = (row: object) => this.#write("limitOverrides", { ...row });
  limitSetup = (row: object) => this.#write("limitSetup", { ...row });
  limitChangeSet = (row: object) => this.#write("limitChangeSets", { ...row });
  limitChange = (row: object) => this.#write("limitChanges", { ...row });
  limitTemplate = (row: object) => this.#write("limitTemplates", { ...row });
  limitTemplateLimit = (row: object) =>
    this.#write("limitTemplateLimits", { ...row });
  limitTemplateUse = (row: object) =>
    this.#write("limitTemplateUses", { ...row });
  limitTree = (row: object) => this.#write("limitTree", { ...row });
  /** An orderEntry row (a full row to insert, or the changed columns). */
  orderEntry = (row: Record<string, unknown>) => this.#write("orderEntry", row);
  /** A baskets row (a full row to insert, or the changed columns). */
  basket = (row: Record<string, unknown>) => this.#write("baskets", row);
  /** A basketLines row (a full row to insert, or the changed columns). */
  basketLine = (row: Record<string, unknown>) =>
    this.#write("basketLines", row);

  removed = (keys: RemovedKeys) => {
    for (const key of keys.fills) this.deleteRow("fills", key);
    for (const key of keys.childOrders) this.deleteRow("childOrders", key);
    for (const key of keys.parentOrders) this.deleteRow("parentOrders", key);
  };

  /** Delete a row (or drop it from the pre-attach buffer). */
  deleteRow = (name: OmsTableName, key: string) => {
    const table = this.#tables[name];
    if (!table) {
      this.#pending.get(name)?.delete(key);
      return;
    }
    if (table.rowIndexAtKey(key) === -1) return;
    table.delete(key);
    this.writes[name]++;
  };
}
