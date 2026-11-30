import {
  inEffectiveDates,
  LIMIT_METRIC_INFO,
  LIMIT_TREE_METRICS,
  LIMIT_TREE_RIC,
  type LimitMetric,
  LimitScope,
  type LimitSetupValueRow,
  type LimitValue,
  LimitValues,
  limitKeyOf,
  limitNodeIdOf,
  limitSetupValue,
} from "@heswell/trading-schemas";
import {
  type EditSession,
  SupersededEditError,
} from "@vuu-ui/vuu-data-editing";
import type { DataSource } from "@vuu-ui/vuu-data-types";
import type {
  VuuEditValue,
  VuuRowDataItemType,
} from "@vuu-ui/vuu-protocol-types";

// The setup's List and Tree views edit different tables, so each has its own
// vuu edit session. The List's (limitSetup) is the one that is saved. The
// Tree's (limitTree) is never saved: LimitSessionSync makes its changes in
// the List's session, and puts the List's changes in the Tree's.

export type SetupRow = Record<string, VuuRowDataItemType>;

export type ListSession = Pick<
  EditSession,
  | "addRow"
  | "changedRowKeys"
  | "commit"
  | "dataSource"
  | "deleteSelectedRows"
  | "getEditedValues"
  | "getRowAction"
  | "hasRowChanges"
  | "isCellEdited"
  | "on"
  | "removeListener"
  | "undoRowChange"
>;
export type TreeSession = Omit<
  ListSession,
  "dataSource" | "deleteSelectedRows"
>;

/** The limits a session changes, by limitKey: the new value, null = none. */
export type LimitValueChanges = Map<string, number | null>;

export const keyParts = (limitKey: string) => {
  const [entityId = "", metric = "", ric = ""] = limitKey.split(":");
  return { entityId, metric, ric };
};

const treeColumnOf = (metric: string) =>
  LIMIT_TREE_METRICS.find((m) => m.metric === metric)?.column ?? "";

const toValue = (value: unknown) =>
  value === null || value === undefined || value === "" ? null : Number(value);

/** The limit values changed in the List's session. */
export const listValueChanges = (
  list: Pick<
    ListSession,
    "changedRowKeys" | "getEditedValues" | "getRowAction" | "isCellEdited"
  >,
  added: ReadonlyMap<string, SetupRow>,
): LimitValueChanges => {
  const changes: LimitValueChanges = new Map();
  for (const key of list.changedRowKeys) {
    const action = list.getRowAction(key);
    if (action === "deleteRow") {
      changes.set(key, null);
    } else if (list.isCellEdited(key, "soft")) {
      changes.set(key, toValue(list.getEditedValues(key).soft));
    } else if (action === "addRow") {
      changes.set(key, toValue(added.get(key)?.soft));
    }
  }
  return changes;
};

/** The limit values changed in the Tree's session; `added`: its new rows. */
export const treeValueChanges = (
  tree: Pick<
    TreeSession,
    "changedRowKeys" | "getEditedValues" | "isCellEdited"
  >,
  added: ReadonlyMap<string, SetupRow>,
): LimitValueChanges => {
  const changes: LimitValueChanges = new Map();
  for (const nodeId of tree.changedRowKeys) {
    const { entityId, metric: ric } = keyParts(nodeId);
    const edited = tree.getEditedValues(nodeId);
    const newRow = added.get(nodeId);
    for (const { column, metric } of LIMIT_TREE_METRICS) {
      const limitKey = limitKeyOf(entityId, metric, ric);
      if (tree.isCellEdited(nodeId, column)) {
        const value = toValue(edited[column]);
        // a new row's cleared limit is no change: it had none before
        if (value !== null || !newRow) changes.set(limitKey, value);
      } else if (newRow) {
        const value = toValue(newRow[column]);
        if (value !== null) changes.set(limitKey, value);
      }
    }
  }
  return changes;
};

/** The limits as they stand, for inheritance and caps. */
export const setupLimitValues = (
  rows: Iterable<SetupRow>,
  entities: Iterable<{ entityId: unknown; parentId: unknown }>,
  now: number,
) =>
  new LimitValues(
    new Map(
      [...entities].map((e) => [String(e.entityId), String(e.parentId ?? "")]),
    ),
    [...rows].map((row) =>
      limitSetupValue(row as unknown as LimitSetupValueRow, now),
    ),
  );

/** A session's value changes as limits, to check them. */
export const changedLimitValues = (
  changes: LimitValueChanges,
  rows: ReadonlyMap<string, SetupRow>,
  now: number,
): LimitValue[] =>
  [...changes].map(([limitKey, value]) => {
    const { entityId, metric, ric } = keyParts(limitKey);
    const row = rows.get(limitKey) as unknown as LimitSetupValueRow | undefined;
    return {
      entityId,
      metric: metric as LimitMetric,
      ric,
      value,
      inForce: !row || inEffectiveDates(row, now) ? value : null,
    };
  });

/** The limitSetup row of a limit first set in the Tree. */
const newLimitRow = (limitKey: string, soft: number): SetupRow => {
  const { entityId, metric, ric } = keyParts(limitKey);
  const { period, scope, unit } = LIMIT_METRIC_INFO[metric as LimitMetric];
  return {
    limitKey,
    entityId,
    metric,
    scope,
    ric,
    period,
    currency: unit === "USD" ? "USD" : "",
    warnPct: 80,
    soft,
    hardPct: scope === LimitScope.PerOrder ? 100 : 110,
  };
};

/** `result`: the edit just made; undefined once it has been answered. */
type CommitListener = (result?: Promise<unknown>) => void;
const commitListeners = new WeakMap<object, Set<CommitListener>>();

/**
 * Calls `listener` when an edit is made, and again once it is answered.
 * EditSession's cellEditChanged only tells when a cell becomes edited or
 * unedited, not when an edited one changes again. Every edit, undo and reset
 * goes through `commit`. Returns a function that stops it.
 */
export const watchCommits = (
  session: Pick<EditSession, "commit">,
  listener: CommitListener,
) => {
  let listeners = commitListeners.get(session);
  if (!listeners) {
    const own = new Set<CommitListener>();
    listeners = own;
    commitListeners.set(session, own);
    const commit = session.commit.bind(session);
    const notify = (result?: Promise<unknown>) => {
      for (const fn of [...own]) fn(result);
    };
    session.commit = (...args) => {
      const result = commit(...args);
      notify(result);
      result.then(
        () => notify(),
        () => notify(),
      );
      return result;
    };
  }
  const all = listeners;
  all.add(listener);
  return () => {
    all.delete(listener);
  };
};

type EditFilter = (nodeId: string, column: string) => boolean;
const editFilters = new WeakMap<object, { canEdit: EditFilter }>();

/**
 * Leaves cells that can't be edited out of block edits. vuu only leaves out
 * whole columns; a refused edit of a locked cell would stay invalid, with no
 * input to put it right.
 */
export const filterBlockEdits = (
  session: Pick<EditSession, "commitChange">,
  canEdit: EditFilter,
) => {
  const existing = editFilters.get(session);
  if (existing) {
    existing.canEdit = canEdit;
    return;
  }
  const filter = { canEdit };
  editFilters.set(session, filter);
  const commitChange = session.commitChange.bind(session);
  session.commitChange = (edits, options) =>
    commitChange(
      edits.filter(({ key, column }) => filter.canEdit(key, column)),
      options,
    );
};

const check = (
  limitKey: string,
  result: { type: string; errorMessage?: string } | undefined,
) => {
  if (result?.type === "ERROR_RESULT") {
    throw Error(`${limitKey}: ${result.errorMessage}`);
  }
};

type SelectRequest = Parameters<NonNullable<DataSource["select"]>>[0];

/**
 * Set a cell without adding to the undo history. `source`: its value before
 * the session. If refused, the cell goes back to what it was: left invalid
 * in the view that isn't showing, it would stop Save with nothing to fix.
 */
const setCell = async (
  session: TreeSession,
  key: string,
  column: string,
  source: unknown,
  value: unknown,
) => {
  const before = session.isCellEdited(key, column)
    ? session.getEditedValues(key)[column]
    : source;
  const commit = (to: unknown) =>
    session.commit(
      key,
      column,
      source as VuuEditValue,
      to as VuuEditValue,
      true,
      { recordChange: false },
    );
  try {
    const result = await commit(value);
    if (result?.type === "ERROR_RESULT") {
      await commit(before);
      check(key, result);
    }
  } catch (error) {
    // a later edit of the cell replaced this one, and is copied in turn
    if (!(error instanceof SupersededEditError)) throw error;
  }
};

export interface LimitSessionSyncOptions {
  list: ListSession;
  tree: TreeSession;
  /** The limitSetup rows, by limitKey. */
  rows: () => ReadonlyMap<string, SetupRow>;
  /** The rows added in the List's session, by limitKey (kept up to date). */
  added: Map<string, SetupRow>;
  /** Called after each copy. */
  onChange?: () => void;
  onError: (error: unknown) => void;
}

/**
 * Keeps the Tree's and the List's edit sessions the same. Tree edits are
 * copied to the List as they are made; the List's are copied to the Tree by
 * toTree. Work is queued, so the two never change each other at once, and
 * waits for edits to be answered. A copy only takes what changed in the
 * session it copies from since the last one: a late one can't undo newer
 * edits, and one that was refused (reported) isn't tried again until that
 * limit changes.
 */
export class LimitSessionSync {
  /** The rows added in the Tree's session, by nodeId. */
  readonly treeAdded = new Map<string, SetupRow>();
  /** What a limit added, then cleared in the Tree had, if that's undone. */
  readonly #removed = new Map<string, SetupRow>();
  /** Each session's values, as last copied from or to. */
  readonly #seen = {
    list: new Map<string, number | null | undefined>(),
    tree: new Map<string, number | null | undefined>(),
  };
  /** Limits that couldn't be copied, so differ. */
  readonly #failed = new Set<string>();
  /** Edits not answered yet, in either session. */
  readonly #pending = new Set<Promise<unknown>>();
  readonly #stops: (() => void)[];
  #stopped = false;
  readonly #o: LimitSessionSyncOptions;
  #queue: Promise<void> = Promise.resolve();
  #toListQueued = false;

  constructor(options: LimitSessionSyncOptions) {
    this.#o = options;
    const { list, tree } = options;
    const track = (result: Promise<unknown>) => {
      const done = () => this.#pending.delete(result);
      this.#pending.add(result);
      result.then(done, done);
    };
    const copy = () => void this.toList();
    tree.on("cellEditChanged", copy);
    tree.on("rowActionChanged", copy);
    this.#stops = [
      watchCommits(list, (result) => {
        if (result) track(result);
      }),
      watchCommits(tree, (result) => {
        if (!result) return;
        track(result);
        copy();
      }),
      () => {
        tree.removeListener("cellEditChanged", copy);
        tree.removeListener("rowActionChanged", copy);
      },
    ];
  }

  /** Stop copying: the sessions are ending. */
  stop() {
    this.#stopped = true;
    for (const stop of this.#stops) stop();
  }

  #enqueue(work: () => Promise<void>) {
    this.#queue = this.#queue
      .then(() => (this.#stopped ? undefined : work()))
      .catch(this.#o.onError)
      .then(() => this.#o.onChange?.());
    return this.#queue;
  }

  /** The limits that couldn't be copied, so differ between the sessions. */
  get failedKeys() {
    return [...this.#failed];
  }

  #changes() {
    const { list, tree, added } = this.#o;
    const treeChanges = treeValueChanges(tree, this.treeAdded);
    // set, then cleared again: vuu may have kept undefined as the original
    for (const [limitKey, value] of treeChanges) {
      if (value === null && !this.#o.rows().has(limitKey)) {
        treeChanges.delete(limitKey);
      }
    }
    return { list: listValueChanges(list, added), tree: treeChanges };
  }

  /** Resolves once all the work queued is done. */
  idle(): Promise<void> {
    const queue = this.#queue;
    return queue.then(() => (queue === this.#queue ? undefined : this.idle()));
  }

  /** Make the Tree's changes in the List's session. */
  toList() {
    if (this.#toListQueued) return this.#queue;
    this.#toListQueued = true;
    return this.#enqueue(async () => {
      this.#toListQueued = false;
      await this.#copy("tree", "list", (limitKey, value) =>
        this.#setInList(limitKey, value),
      );
    });
  }

  /** Make the List's changes in the Tree's session. */
  toTree() {
    return this.#enqueue(() =>
      this.#copy("list", "tree", (limitKey, value) =>
        this.#setInTree(limitKey, value),
      ),
    );
  }

  /** Undo every change to a row's limits, in both sessions. */
  undoNode(nodeId: string) {
    return this.#enqueue(async () => {
      const { list, tree, added } = this.#o;
      const { entityId, metric: ric } = keyParts(nodeId);
      if (tree.hasRowChanges(nodeId) || tree.getRowAction(nodeId)) {
        const action = tree.getRowAction(nodeId) ?? "editCell";
        check(nodeId, await tree.undoRowChange(nodeId, action));
        this.treeAdded.delete(nodeId);
      }
      for (const { metric } of LIMIT_TREE_METRICS) {
        const limitKey = limitKeyOf(entityId, metric, ric);
        this.#removed.delete(limitKey);
        this.#failed.delete(limitKey);
        this.#seen.list.delete(limitKey);
        this.#seen.tree.delete(limitKey);
        const action = list.getRowAction(limitKey);
        if (!action && !list.hasRowChanges(limitKey)) continue;
        check(
          limitKey,
          await list.undoRowChange(limitKey, action ?? "editCell"),
        );
        added.delete(limitKey);
      }
    });
  }

  async #copy(
    from: "list" | "tree",
    to: "list" | "tree",
    set: (limitKey: string, value: number | null | undefined) => Promise<void>,
  ) {
    while (this.#pending.size > 0) {
      await Promise.allSettled([...this.#pending]);
    }
    const changes = this.#changes();
    const keys = new Set([...changes[from].keys(), ...this.#seen[from].keys()]);
    for (const limitKey of keys) {
      if (this.#stopped) return;
      const value = changes[from].get(limitKey);
      if (value === this.#seen[from].get(limitKey)) continue;
      this.#seen[from].set(limitKey, value);
      try {
        if (value !== changes[to].get(limitKey)) await set(limitKey, value);
        this.#seen[to].set(limitKey, value);
        this.#failed.delete(limitKey);
      } catch (error) {
        this.#failed.add(limitKey);
        this.#o.onError(error);
      }
    }
  }

  /** undefined: as it was before the session. */
  async #setInList(limitKey: string, value: number | null | undefined) {
    const { list, added } = this.#o;
    const row = this.#o.rows().get(limitKey);
    const action = list.getRowAction(limitKey);

    if (row && value === null) {
      await this.#removeFromList(limitKey);
      return;
    }
    if (row) {
      const edited = list.getEditedValues(limitKey);
      if (action === "deleteRow") {
        // undoing the removal also undoes edits to its other columns
        const kept = Object.entries(edited).filter(
          ([column]) =>
            column !== "soft" && list.isCellEdited(limitKey, column),
        );
        check(limitKey, await list.undoRowChange(limitKey, "deleteRow"));
        for (const [column, to] of kept) {
          await setCell(list, limitKey, column, row[column], to);
        }
      }
      await setCell(list, limitKey, "soft", row.soft, value ?? row.soft);
      return;
    }
    if (value === null || value === undefined) {
      if (action !== "addRow") return;
      this.#removed.set(limitKey, {
        ...added.get(limitKey),
        ...(list.getEditedValues(limitKey) as SetupRow),
      });
      check(limitKey, await list.undoRowChange(limitKey, "addRow"));
      added.delete(limitKey);
      return;
    }
    if (action === "addRow") {
      await setCell(list, limitKey, "soft", added.get(limitKey)?.soft, value);
      return;
    }
    const newRow = {
      ...newLimitRow(limitKey, value),
      ...this.#removed.get(limitKey),
      soft: value,
    };
    this.#removed.delete(limitKey);
    check(limitKey, await list.addRow(newRow));
    added.set(limitKey, newRow);
  }

  /** EditSession only removes selected rows. */
  async #removeFromList(limitKey: string) {
    const { list } = this.#o;
    // rows ticked in the List would be removed too
    await list.dataSource?.select?.({ type: "DESELECT_ALL" });
    await list.dataSource?.select?.({
      preserveExistingSelection: false,
      rowKey: limitKey,
      type: "SELECT_ROW",
    } as SelectRequest);
    check(limitKey, await list.deleteSelectedRows());
    if (list.getRowAction(limitKey) !== "deleteRow") {
      throw Error(`${limitKey}: not removed`);
    }
  }

  async #setInTree(limitKey: string, value: number | null | undefined) {
    const { tree } = this.#o;
    const { entityId, metric, ric } = keyParts(limitKey);
    const nodeId = limitNodeIdOf(entityId, ric);
    const column = treeColumnOf(metric);
    const rows = this.#o.rows();
    const newRow = this.treeAdded.get(nodeId);
    const isNode =
      !ric ||
      newRow !== undefined ||
      [...rows.keys()].some((key) => {
        const row = keyParts(key);
        return row.entityId === entityId && row.ric === ric;
      });
    if (!isNode) {
      if (value === null || value === undefined) return;
      const row: SetupRow = {
        nodeId,
        parentId: entityId,
        entityId,
        ric,
        label: ric,
        entityType: LIMIT_TREE_RIC,
        enabled: true,
        pending: 0,
        temporary: 0,
      };
      for (const m of LIMIT_TREE_METRICS) {
        row[m.column] = m.column === column ? value : (null as never);
        row[m.effectiveColumn] = null as never;
        row[m.stateColumn] = "";
        row[m.wasColumn] = null as never;
      }
      check(limitKey, await tree.addRow(row));
      this.treeAdded.set(nodeId, row);
      return;
    }
    const source = newRow
      ? toValue(newRow[column])
      : toValue(rows.get(limitKey)?.soft);
    const next = value === undefined ? (newRow ? null : source) : value;
    await setCell(tree, nodeId, column, source, next);
    if (newRow) {
      const left = treeValueChanges(tree, this.treeAdded);
      const isEmpty = LIMIT_TREE_METRICS.every(
        (m) => !left.has(limitKeyOf(entityId, m.metric, ric)),
      );
      if (isEmpty) {
        check(limitKey, await tree.undoRowChange(nodeId, "addRow"));
        this.treeAdded.delete(nodeId);
      }
    }
  }
}
