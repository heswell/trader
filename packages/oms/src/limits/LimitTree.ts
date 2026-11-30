import {
  LIMIT_TREE_METRICS,
  LIMIT_TREE_RIC,
  LimitCellState,
  LimitEntityType,
  type LimitSetupValueRow,
  LimitValues,
  isLockedLimitCell,
  limitKeyOf,
  limitMetricApplies,
  limitNodeIdOf,
  limitSetupValue,
} from "@heswell/trading-schemas";
import type { LimitBook } from "./LimitBook";

/** Where LimitTree writes its rows (TableSink). */
export interface LimitTreeSink {
  limitTree?(row: object): void;
  deleteRow?(table: "limitTree", key: string): void;
}

export interface LimitTreeOptions {
  book: LimitBook;
  sink: LimitTreeSink;
  clock: () => number;
  /** The limitSetup rows: limits in force and those change sets propose. */
  setupRows: () => Iterable<Record<string, unknown>>;
  /** Whether an account is enabled (default: yes). */
  isEnabled?: (account: string) => boolean;
}

type Row = Record<string, string | number | boolean | null>;

/**
 * The limitTree rows: each entity, and each RIC with limits of its own
 * below its entity, with a column per metric. The values come from the
 * limitSetup rows. Only rows that changed are written.
 */
export class LimitTree {
  #o: LimitTreeOptions;
  /** The rows last written, by nodeId, as JSON. */
  #written = new Map<string, string>();
  #scheduled = false;
  /** When a limit's effective dates next start or end (epoch ms). */
  #nextDate = Infinity;

  constructor(options: LimitTreeOptions) {
    this.#o = options;
  }

  /** Refresh once the current changes are done (a change set has several). */
  schedule() {
    if (this.#scheduled) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      if (this.#scheduled) this.refresh();
    });
  }

  /** Refresh if a limit has come into force, or ended, by date. */
  tick(now: number) {
    if (now >= this.#nextDate) this.refresh();
  }

  /** Write the rows that changed, and delete those that are gone. */
  refresh() {
    this.#scheduled = false;
    const rows = this.rows();
    const { sink } = this.#o;
    for (const [nodeId, row] of rows) {
      const json = JSON.stringify(row);
      if (this.#written.get(nodeId) === json) continue;
      this.#written.set(nodeId, json);
      sink.limitTree?.(row);
    }
    for (const nodeId of [...this.#written.keys()]) {
      if (rows.has(nodeId)) continue;
      this.#written.delete(nodeId);
      sink.deleteRow?.("limitTree", nodeId);
    }
  }

  /** The rows by nodeId, each after its parent. */
  rows(): Map<string, Row> {
    const { book, isEnabled = () => true } = this.#o;
    const now = this.#o.clock();
    this.#nextDate = Infinity;
    const cells = new Map<string, ReturnType<typeof limitSetupValue>>();
    const rics = new Map<string, Set<string>>();
    for (const setupRow of this.#o.setupRows()) {
      const row = setupRow as unknown as LimitSetupValueRow;
      for (const date of [row.effectiveFrom, row.effectiveTo]) {
        if (date > now) this.#nextDate = Math.min(this.#nextDate, date);
      }
      const { entityId, metric, ric } = row;
      cells.set(limitKeyOf(entityId, metric, ric), limitSetupValue(row, now));
      if (!ric) continue;
      const own = rics.get(entityId);
      if (own) own.add(ric);
      else rics.set(entityId, new Set([ric]));
    }
    const parents = new Map(
      [...book.entities.values()].map((e) => [e.entityId, e.parentId]),
    );
    const values = new LimitValues(parents, cells.values());

    const rows = new Map<string, Row>();
    for (const entity of book.entities.values()) {
      const { entityId, entityType, name, parentId } = entity;
      const isAccount = entityType === LimitEntityType.Account;
      const accounts =
        entityType === LimitEntityType.Desk
          ? `${book.accountsUnder(entityId).length} accounts`
          : "";
      const detail = name === entityId ? accounts : name;
      rows.set(entityId, {
        nodeId: entityId,
        parentId,
        entityId,
        ric: "",
        label:
          entityType === LimitEntityType.Firm
            ? name
            : [entityId, detail].filter(Boolean).join(" · "),
        entityType,
        enabled: !isAccount || isEnabled(entityId),
        pending: 0,
        temporary: 0,
      });
      for (const ric of [...(rics.get(entityId) ?? [])].sort()) {
        const nodeId = limitNodeIdOf(entityId, ric);
        rows.set(nodeId, {
          nodeId,
          parentId: entityId,
          entityId,
          ric,
          label: ric,
          entityType: LIMIT_TREE_RIC,
          enabled: true,
          pending: 0,
          temporary: 0,
        });
      }
    }
    for (const row of rows.values()) {
      const entityId = String(row.entityId);
      const ric = String(row.ric);
      let pending = 0;
      let temporary = 0;
      for (const m of LIMIT_TREE_METRICS) {
        const cell = cells.get(limitKeyOf(entityId, m.metric, ric));
        const value = cell?.value ?? null;
        const inherited = limitMetricApplies(m.metric, ric)
          ? values.inherited(entityId, m.metric, ric)?.value
          : undefined;
        row[m.column] = value;
        row[m.effectiveColumn] = value ?? inherited ?? null;
        row[m.stateColumn] = cell?.state ?? LimitCellState.None;
        row[m.wasColumn] = cell?.was ?? null;
        if (cell?.state === LimitCellState.Temporary) temporary += 1;
        else if (isLockedLimitCell(cell?.state)) pending += 1;
      }
      // counted on every row above too, so a filter keeps the path to them
      let node: Row | undefined = row;
      for (let depth = 0; node && depth <= rows.size; depth++) {
        node.pending = Number(node.pending) + pending;
        node.temporary = Number(node.temporary) + temporary;
        node = node.parentId ? rows.get(String(node.parentId)) : undefined;
      }
    }
    return rows;
  }
}
