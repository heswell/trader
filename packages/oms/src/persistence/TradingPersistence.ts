import type {
  ExchangeJournalEntry,
  ExchangeSimulator,
  ExchangeState,
  ExecutionReport,
} from "@heswell/exchange-sim/engine";
import type { PersistenceStore } from "@heswell/trading-persistence";
import type {
  OmsEngine,
  OmsJournalBatch,
  OmsState,
  ReconcileResult,
} from "../engine/OmsEngine";

import {
  archiveRecords,
  type OrderRows,
  type RetentionPolicy,
  selectExpired,
} from "./retention";

export const EXCHANGE_STREAM = "exchange";
export const OMS_STREAM = "oms";
/** Recent gateway reports kept in each snapshot (see `recover`). */
export const RECENT_REPORTS = 2_000;
/** Wait after a failed snapshot before the journal's size triggers another. */
const SNAPSHOT_RETRY_MS = 60_000;

interface Meta {
  version: 1;
  /** Clock time of the snapshot. */
  savedAt: number;
  /** Saved with a retention policy, so already backed up before trimming. */
  retention?: true;
}

/** What a snapshot holds, per stream. */
export interface TradingSnapshot {
  meta: Meta;
  exchange: ExchangeState;
  oms: OmsState;
  /**
   * The last gateway reports (oldest first). Replayed into the OMS on
   * recovery so reports still in flight (gateway latency) when the snapshot
   * was taken are not lost; already-applied ones are skipped.
   */
  reports: ExecutionReport[];
}

export interface RecoveryReport {
  /** False when the store was empty (fresh start). */
  restored: boolean;
  store: string;
  snapshotSeq?: number;
  journalEntries: number;
  warnings: string[];
  /** When the state was last persisted (snapshot or last journal entry). */
  lastActiveAt?: number;
  workingOrders: number;
  restoredBookOrders: number;
  fills: number;
  positions: number;
  tradeSeq: number;
  reconcile?: ReconcileResult;
  /** Exchange orders expired: instrument gone, orphans, DAY expiry across a close. */
  expiredExchangeOrders: string[];
  /** DAY orders expired because a market close passed while down. */
  dayExpired: string[];
}

export interface TradingPersistenceOptions {
  store: PersistenceStore;
  sim: ExchangeSimulator;
  engine: OmsEngine;
  /** Periodic snapshot interval (ms); 0 = only on demand / shutdown. */
  snapshotIntervalMs?: number;
  /** Snapshot once this many journal entries accumulate; 0 = off. */
  snapshotEveryEntries?: number;
  /** Expire live exchange orders with no OMS owner after a restore (default true). */
  cancelOrphans?: boolean;
  /** Which finished orders to keep (default: all of them). */
  retention?: RetentionPolicy;
  log?: (message: string) => void;
}

const emptyOmsState = (): OmsState => ({
  version: 1,
  orderSeq: 0,
  parents: [],
  children: [],
  fills: [],
  positions: [],
});

/** Fold OMS journal batches (row upserts, fills keyed by execId) into a state. */
export const applyOmsBatches = (
  base: OmsState,
  batches: readonly OmsJournalBatch[],
): OmsState => {
  const parents = new Map(base.parents.map((p) => [p.orderId, p]));
  const children = new Map(base.children.map((c) => [c.orderId, c]));
  const positions = new Map(base.positions.map((p) => [p.id, p]));
  const fills = [...base.fills];
  const execIds = new Set(fills.map((f) => f.execId));
  let { orderSeq } = base;
  const extensions = { ...base.extensions };
  for (const batch of batches) {
    orderSeq = Math.max(orderSeq, batch.orderSeq);
    Object.assign(extensions, batch.extensions);
    for (const p of batch.parents ?? []) parents.set(p.orderId, p);
    for (const c of batch.children ?? []) children.set(c.orderId, c);
    for (const p of batch.positions ?? []) positions.set(p.id, p);
    for (const f of batch.fills ?? []) {
      if (execIds.has(f.execId)) continue;
      execIds.add(f.execId);
      fills.push(f);
    }
  }
  return {
    version: 1,
    orderSeq,
    parents: [...parents.values()],
    children: [...children.values()],
    fills,
    positions: [...positions.values()],
    extensions,
  };
};

/**
 * Makes the exchange simulator and the OMS durable through one store: a
 * single write-ahead journal (streams "exchange" and "oms", interleaved in
 * causal order) plus periodic snapshots of both. See docs/persistence.md.
 *
 * Lifecycle: `recover()` once, before tables attach / timers start; then
 * `start()` for periodic snapshots; `close()` on shutdown (final snapshot).
 */
export class TradingPersistence {
  readonly store: PersistenceStore;
  readonly sim: ExchangeSimulator;
  readonly engine: OmsEngine;
  readonly #options: TradingPersistenceOptions;
  readonly #log: (message: string) => void;
  #recent: ExecutionReport[] = [];
  #timer: ReturnType<typeof setInterval> | undefined;
  #pendingSnapshot: ReturnType<typeof setTimeout> | undefined;
  #attached = false;
  #closed = false;
  /** After a failed snapshot, none by entry count until this clock time. */
  #retryAt = 0;
  /** Snapshots written (for tests / logs). */
  snapshots = 0;

  constructor(options: TradingPersistenceOptions) {
    this.#options = options;
    this.store = options.store;
    this.sim = options.sim;
    this.engine = options.engine;
    this.#log = options.log ?? ((m) => console.info(`[persistence] ${m}`));
  }

  /**
   * Load the store (backing it up first if a retention policy is about to
   * trim it for the first time), remove the orders the policy no longer
   * keeps and rebuild both sides, then:
   * 1. replay gateway reports (snapshot `reports` + journal) into the OMS;
   *    each child skips reports it already applied (`lastExecSeq`), so a
   *    crash between the exchange journaling a report and the OMS journaling
   *    its effect is repaired;
   * 2. `OmsEngine.reconcile`: resolve requests lost in the restart, expire
   *    working orders the exchange no longer has, log discrepancies;
   * 3. expire orphan exchange orders (no OMS owner) and live orders on
   *    instruments no longer simulated;
   * 4. catch up the trading session (DAY orders expire if a close passed);
   * 5. snapshot, so the next start begins from a compact store.
   */
  recover(): RecoveryReport {
    const { store, sim, engine } = this;
    const loaded = store.load();
    for (const warning of loaded.warnings) this.#log(`warning: ${warning}`);
    const data = loaded.snapshot?.data as Partial<TradingSnapshot> | undefined;
    const exchangeEntries: ExchangeJournalEntry[] = [];
    const omsBatches: OmsJournalBatch[] = [];
    let lastActiveAt = loaded.snapshot?.ts;
    for (const entry of loaded.entries) {
      lastActiveAt = Math.max(lastActiveAt ?? 0, entry.ts);
      if (entry.stream === EXCHANGE_STREAM)
        exchangeEntries.push(entry.data as ExchangeJournalEntry);
      else if (entry.stream === OMS_STREAM)
        omsBatches.push(entry.data as OmsJournalBatch);
      else
        this.#log(`warning: ignored entry of unknown stream ${entry.stream}`);
    }
    const restored = data !== undefined || loaded.entries.length > 0;
    const report: RecoveryReport = {
      restored,
      store: `${store.kind}:${store.location}`,
      snapshotSeq: loaded.snapshot?.seq,
      journalEntries: loaded.entries.length,
      warnings: loaded.warnings,
      lastActiveAt,
      workingOrders: 0,
      restoredBookOrders: 0,
      fills: 0,
      positions: 0,
      tradeSeq: sim.tradeCount,
      expiredExchangeOrders: [],
      dayExpired: [],
    };
    if (!restored) {
      this.#attach();
      this.snapshot();
      this.#log(`no persisted state in ${report.store}: fresh start`);
      return report;
    }

    if (this.#options.retention && !data?.meta?.retention && store.backup) {
      const seq = loaded.entries.at(-1)?.seq ?? loaded.snapshot?.seq ?? 0;
      // If this throws, the server doesn't start and nothing is trimmed.
      const backup = store.backup(`before-retention-${seq}-${Date.now()}`);
      this.#log(
        `retention is new to this data: kept a copy from before it in ${backup} (delete it once you no longer need it)`,
      );
    }
    const exchange = sim.restoreState(data?.exchange, exchangeEntries);
    const reports = [
      ...(data?.reports ?? []),
      ...exchangeEntries.flatMap((e) => (e.k === "report" ? [e.r] : [])),
    ];
    engine.restoreState(
      this.#trimState(
        applyOmsBatches(data?.oms ?? emptyOmsState(), omsBatches),
        reports,
      ),
    );
    for (const r of reports) engine.applyExecutionReport(r);
    this.#recent = reports.slice(-RECENT_REPORTS);

    this.#attach();
    const expire = (id: string, text: string) => {
      if (sim.gateway.expireOrder(id, text))
        report.expiredExchangeOrders.push(id);
    };
    for (const id of exchange.droppedOrders) {
      this.#log(`exchange order ${id}: instrument not simulated, expired`);
      expire(id, "instrument not available after restart");
    }
    report.reconcile = engine.reconcile({
      getOrder: (id) => sim.gateway.getOrder(id),
      liveOrders: () => sim.gateway.liveOrders(),
    });
    if (this.#options.cancelOrphans ?? true) {
      for (const id of report.reconcile.orphans)
        expire(id, "no OMS order after restart");
    }
    if (lastActiveAt !== undefined) {
      report.dayExpired = sim.catchUpSession(lastActiveAt);
      report.expiredExchangeOrders.push(...report.dayExpired);
    }
    engine.flushJournal();
    this.snapshot();

    report.workingOrders = engine.liveOrders().length;
    report.restoredBookOrders = exchange.restoredOrders;
    report.fills = engine.fills.length;
    report.positions = engine.positions.size;
    report.tradeSeq = sim.tradeCount;
    this.#log(
      `restored from ${report.store}: snapshot seq ${report.snapshotSeq ?? "-"}, ${report.journalEntries} journal entries, ` +
        `${report.workingOrders} working orders, ${report.restoredBookOrders} resting at the exchange, ` +
        `${report.fills} fills, ${report.positions} positions, last trade id ${report.tradeSeq}, ` +
        `${report.reconcile.discrepancies.length} discrepancies, ${report.expiredExchangeOrders.length} exchange orders expired`,
    );
    return report;
  }

  #attach() {
    if (this.#attached) return;
    this.#attached = true;
    const { store, sim, engine } = this;
    const every = this.#options.snapshotEveryEntries ?? 0;
    const appended = () => {
      if (every > 0 && store.entriesSinceSnapshot >= every)
        this.#scheduleSnapshot();
    };
    engine.setJournal((batch) => {
      store.append(OMS_STREAM, batch, sim.clock());
      appended();
    });
    sim.setJournal((entry) => {
      // OMS changes made before this exchange event go first (causal order).
      engine.flushJournal();
      store.append(EXCHANGE_STREAM, entry, sim.clock());
      if (entry.k === "report") {
        this.#recent.push(entry.r);
        if (this.#recent.length > RECENT_REPORTS * 2)
          this.#recent = this.#recent.slice(-RECENT_REPORTS);
      }
      appended();
    });
  }

  #scheduleSnapshot() {
    // Never mid-operation: wait for the current tick to finish.
    if (this.#pendingSnapshot || this.#closed) return;
    if (this.sim.clock() < this.#retryAt) return;
    this.#pendingSnapshot = setTimeout(() => {
      this.#pendingSnapshot = undefined;
      this.#trySnapshot();
    }, 0);
  }

  /**
   * A snapshot that fails leaves the last one and the journal in place, so
   * nothing is lost: log it and try again later, rather than stop the server.
   */
  #trySnapshot() {
    try {
      this.snapshot();
      this.#retryAt = 0;
    } catch (err) {
      this.#retryAt = this.sim.clock() + SNAPSHOT_RETRY_MS;
      this.#log(
        `error: snapshot failed, will try again (the last one and the journal are kept): ${err}`,
      );
    }
  }

  /** Remove what the policy no longer keeps from a state being restored. */
  #trimState(state: OmsState, reports: readonly ExecutionReport[]): OmsState {
    const policy = this.#options.retention;
    if (!policy) return state;
    // Reports about to be replayed need their orders.
    const exchangeIds = new Set<string>();
    const clOrdIds = new Set<string>();
    for (const report of reports) {
      exchangeIds.add(report.exchangeOrderId);
      clOrdIds.add(report.clOrdId.replace(/\.[rc]\d+$/, ""));
    }
    const expired = selectExpired(
      state,
      policy,
      this.sim.clock(),
      (child) =>
        clOrdIds.has(child.orderId) ||
        (child.exchangeOrderId !== undefined &&
          exchangeIds.has(child.exchangeOrderId)),
    );
    if (!this.#archive(expired, true)) return state;
    this.#forget(expired);
    const removed = new Set<unknown>([
      ...expired.parents,
      ...expired.children,
      ...expired.fills,
    ]);
    const kept = <T>(rows: T[]) => rows.filter((row) => !removed.has(row));
    return {
      ...state,
      parents: kept(state.parents),
      children: kept(state.children),
      fills: kept(state.fills),
    };
  }

  /** Remove what the policy no longer keeps from the running engine. */
  #trim() {
    const policy = this.#options.retention;
    if (!policy) return;
    const { engine } = this;
    const expired = selectExpired(
      {
        parents: engine.parents.values(),
        children: engine.children.values(),
        fills: engine.fills,
      },
      policy,
      this.sim.clock(),
    );
    if (!this.#archive(expired)) return;
    engine.removeFinished(expired);
    this.#forget(expired);
  }

  /**
   * Archive users' orders before they are removed. False if there is nothing
   * to remove, or if archiving failed, when everything has to stay.
   */
  #archive(expired: OrderRows, log = false) {
    const { parents, children, fills } = expired;
    if (parents.length + fills.length === 0) return false;
    let archived = 0;
    try {
      if (this.store.archive) {
        for (const [day, records] of archiveRecords(expired)) {
          this.store.archive(day, records);
          archived += records.length;
        }
      }
    } catch (err) {
      this.#log(
        `error: could not archive old orders, so none were removed: ${err}`,
      );
      return false;
    }
    // Simulated orders go every minute: only worth a line at startup.
    if (!log && archived === 0) return true;
    this.#log(
      `retention: removing ${parents.length} orders, ${children.length} child orders and ${fills.length} fills (${archived} records archived)`,
    );
    return true;
  }

  #forget({ children }: OrderRows) {
    this.sim.gateway.forget(
      children.map(({ account, orderId, exchangeOrderId }) => ({
        account,
        clOrdId: orderId,
        exchangeOrderId,
      })),
    );
  }

  /** Start periodic snapshots. */
  start() {
    const interval = this.#options.snapshotIntervalMs ?? 0;
    if (this.#timer || interval <= 0) return;
    this.#timer = setInterval(() => this.#trySnapshot(), interval);
    this.#timer.unref?.();
  }

  /**
   * Snapshot both sides now (synchronously, so they are mutually
   * consistent) and compact the journal, after removing the orders the
   * retention policy no longer keeps. Must not be called from inside an
   * exchange / OMS operation.
   */
  snapshot() {
    if (this.#closed) return;
    const { store, sim, engine } = this;
    engine.flushJournal();
    this.#trim();
    const now = sim.clock();
    const snapshot: TradingSnapshot = {
      meta: {
        version: 1,
        savedAt: now,
        ...(this.#options.retention ? { retention: true as const } : undefined),
      },
      exchange: sim.exportState(),
      oms: engine.exportState(),
      reports: this.#recent.slice(-RECENT_REPORTS),
    };
    store.snapshot(snapshot as unknown as Record<string, unknown>, now);
    this.snapshots++;
  }

  stop() {
    clearInterval(this.#timer);
    clearTimeout(this.#pendingSnapshot);
    this.#timer = undefined;
    this.#pendingSnapshot = undefined;
  }

  /** Graceful shutdown: final snapshot, detach the hooks, close the store. */
  close() {
    if (this.#closed) return;
    this.stop();
    try {
      this.snapshot();
    } finally {
      this.#closed = true;
      this.sim.setJournal(undefined);
      this.engine.setJournal(undefined);
      this.store.close();
    }
  }
}
