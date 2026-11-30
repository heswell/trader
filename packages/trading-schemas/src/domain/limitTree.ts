import {
  LIMIT_METRIC_INFO,
  LimitChangeAction,
  LimitMetric,
  LimitRule,
  LimitScope,
  LimitSetupStatus,
  limitKeyOf,
} from "./limits";

/**
 * Limits by entity, as a tree (the limitTree table): the rules shared by the
 * OMS, its edit sessions (server and local) and the setup UI.
 */

/** How a cell of the tree stands (the `<column>State` columns). */
export const LimitCellState = Object.freeze({
  /** Set, or inherited when the entity sets none. */
  None: "",
  /** A pending change set edits it. */
  Pending: "PENDING",
  /** A pending change set adds it. */
  PendingNew: "PENDING_NEW",
  /** A pending change set removes it, so it will inherit. */
  PendingRemove: "PENDING_REMOVE",
  /** An approved temporary increase is in force. */
  Temporary: "TEMPORARY",
  /** Set, but outside its effective dates, so it doesn't apply now. */
  Scheduled: "SCHEDULED",
} as const);
export type LimitCellState =
  (typeof LimitCellState)[keyof typeof LimitCellState];

/** States a session can't edit. */
export const isLockedLimitCell = (state: unknown) =>
  state === LimitCellState.Pending ||
  state === LimitCellState.PendingNew ||
  state === LimitCellState.PendingRemove ||
  state === LimitCellState.Temporary;

/** The columns of one metric in limitTree. */
export interface LimitTreeMetric {
  metric: LimitMetric;
  /** The entity's own value (as shown), null when it sets none. */
  column: string;
  /** Own value, else the value inherited; null when there is no limit. */
  effectiveColumn: string;
  stateColumn: string;
  /** The value a pending change or a temporary increase replaces. */
  wasColumn: string;
}

const treeMetric = (metric: LimitMetric, column: string): LimitTreeMetric => ({
  metric,
  column,
  effectiveColumn: `${column}Eff`,
  stateColumn: `${column}State`,
  wasColumn: `${column}Was`,
});

/** The metrics of limitTree, in column order. */
export const LIMIT_TREE_METRICS: readonly LimitTreeMetric[] = Object.freeze([
  treeMetric(LimitMetric.OrderQty, "orderQty"),
  treeMetric(LimitMetric.OrderNotional, "orderNotional"),
  treeMetric(LimitMetric.PositionNotional, "positionNotional"),
  treeMetric(LimitMetric.GrossPositionNotional, "grossPosition"),
  treeMetric(LimitMetric.NetDelta, "netDelta"),
  treeMetric(LimitMetric.DailyLoss, "dailyLoss"),
  treeMetric(LimitMetric.OrderRate, "orderRate"),
]);

const METRIC_BY_COLUMN = new Map(LIMIT_TREE_METRICS.map((m) => [m.column, m]));

/** The metric a limitTree column holds the values of, if any. */
export const limitTreeMetricOf = (column: string) =>
  METRIC_BY_COLUMN.get(column);

/** The entityType of a carve-out's row: one RIC (or underlying). */
export const LIMIT_TREE_RIC = "RIC";

/** The key of an entity's row, or of its carve-out for one RIC. */
export const limitNodeIdOf = (entityId: string, ric = "") =>
  ric ? `${entityId}:${ric}` : entityId;

/** Whether a metric can be set on a row: a carve-out has only some. */
export const limitMetricApplies = (metric: LimitMetric, ric: string) => {
  const { scope } = LIMIT_METRIC_INFO[metric];
  return (
    ric === "" || scope === LimitScope.PerRic || scope === LimitScope.Underlying
  );
};

/** A limit's value, as inheritance and caps see it. */
export interface LimitValue {
  entityId: string;
  metric: LimitMetric;
  ric: string;
  /** The value set (proposed, when pending); null for none. */
  value: number | null;
  /** The value in force, which the entities below inherit; null for none. */
  inForce: number | null;
  /** In a change set: only the value in force is checked against caps. */
  pending?: boolean;
}

/** The value that applies, and where it is set. */
export interface LimitSource {
  value: number;
  entityId: string;
  ric: string;
}

/** A value above the cap its entity's parent has. */
export interface LimitCapBreach {
  limitKey: string;
  entityId: string;
  metric: LimitMetric;
  ric: string;
  value: number;
  /** The cap, and where it is set. */
  cap: LimitSource;
}

/**
 * The limits of an entity tree by value. As in the OMS's LimitBook, the
 * nearest value up the tree applies, and within an entity a RIC's own limit
 * comes before the entity's. Only values in force are inherited or cap.
 */
export class LimitValues {
  readonly #parents: ReadonlyMap<string, string>;
  readonly #values: ReadonlyMap<string, LimitValue>;

  /** `parents`: each entity's parent, "" for the Firm. */
  constructor(
    parents: ReadonlyMap<string, string>,
    values: Iterable<LimitValue>,
  ) {
    this.#parents = parents;
    this.#values = new Map(
      [...values].map((v) => [limitKeyOf(v.entityId, v.metric, v.ric), v]),
    );
  }

  /** These limits with some changed. */
  with(changes: Iterable<LimitValue>) {
    return new LimitValues(this.#parents, [
      ...this.#values.values(),
      ...changes,
    ]);
  }

  get(entityId: string, metric: LimitMetric, ric = "") {
    return this.#values.get(limitKeyOf(entityId, metric, ric));
  }

  #own(entityId: string, metric: LimitMetric, ric: string) {
    const value = this.get(entityId, metric, ric)?.inForce ?? null;
    return value === null ? undefined : { value, entityId, ric };
  }

  /** The value that applies to an entity (or a RIC on it). */
  effective(
    entityId: string,
    metric: LimitMetric,
    ric = "",
  ): LimitSource | undefined {
    const seen = new Set<string>();
    let id: string | undefined = entityId;
    while (id && !seen.has(id)) {
      seen.add(id);
      const own: LimitSource | undefined =
        (ric ? this.#own(id, metric, ric) : undefined) ??
        this.#own(id, metric, "");
      if (own) return own;
      id = this.#parents.get(id);
    }
    return undefined;
  }

  /** The value that would apply if it set none of its own. */
  inherited(
    entityId: string,
    metric: LimitMetric,
    ric = "",
  ): LimitSource | undefined {
    const parent = this.#parents.get(entityId) ?? "";
    return (
      (ric ? this.#own(entityId, metric, "") : undefined) ??
      this.effective(parent, metric, ric)
    );
  }

  /** Values above their parent's cap. */
  capBreaches(): LimitCapBreach[] {
    const breaches: LimitCapBreach[] = [];
    for (const [limitKey, limit] of this.#values) {
      const { entityId, metric, ric, pending } = limit;
      if (LIMIT_METRIC_INFO[metric]?.rule !== LimitRule.Cap) continue;
      const value = pending ? limit.inForce : limit.value;
      const parent = this.#parents.get(entityId);
      if (value === null || !parent) continue;
      const cap = this.effective(parent, metric, ric);
      if (cap && value > cap.value) {
        breaches.push({ limitKey, entityId, metric, ric, value, cap });
      }
    }
    return breaches;
  }
}

/**
 * The breaches `after` has and `before` hadn't. One that was there already,
 * at the same value and cap, doesn't stop other changes.
 */
export const newCapBreaches = (
  before: LimitValues,
  after: LimitValues,
): LimitCapBreach[] => {
  const id = (b: LimitCapBreach) => `${b.limitKey}|${b.value}|${b.cap.value}`;
  const known = new Set(before.capBreaches().map(id));
  return after.capBreaches().filter((b) => !known.has(id(b)));
};

/** "Daily loss is above the EQ-ASIA cap of 1,000,000" */
export const limitCapBreachText = ({ metric, cap }: LimitCapBreach) =>
  `${LIMIT_METRIC_INFO[metric].label} is above the ${cap.entityId} cap of ${cap.value.toLocaleString("en-US")}`;

/** The limitSetup columns a limit's place in the tree comes from. */
export interface LimitSetupValueRow {
  entityId: string;
  metric: string;
  ric: string;
  soft: number;
  wasSoft: number;
  status: string;
  pendingAction: string;
  effectiveFrom: number;
  effectiveTo: number;
}

/** Whether a limit's dates include `now` (0 = no bound). */
export const inEffectiveDates = (
  {
    effectiveFrom,
    effectiveTo,
  }: { effectiveFrom: number; effectiveTo: number },
  now: number,
) =>
  (effectiveFrom === 0 || effectiveFrom <= now) &&
  (effectiveTo === 0 || now < effectiveTo);

/** A limitSetup row as its cell in the tree, and as inheritance sees it. */
export const limitSetupValue = (
  row: LimitSetupValueRow,
  now: number,
): LimitValue & { state: LimitCellState; was: number | null } => {
  const base = {
    entityId: row.entityId,
    metric: row.metric as LimitMetric,
    ric: row.ric,
  };
  const dated = (value: number | null) =>
    inEffectiveDates(row, now) ? value : null;
  const was = row.wasSoft || null;
  if (row.status === LimitSetupStatus.Pending) {
    if (row.pendingAction === LimitChangeAction.New) {
      return {
        ...base,
        value: row.soft,
        inForce: null,
        pending: true,
        state: LimitCellState.PendingNew,
        was: null,
      };
    }
    if (row.pendingAction === LimitChangeAction.Remove) {
      return {
        ...base,
        value: null,
        inForce: dated(row.soft),
        pending: true,
        state: LimitCellState.PendingRemove,
        was: row.soft,
      };
    }
    return {
      ...base,
      value: row.soft,
      inForce: dated(was ?? row.soft),
      pending: true,
      state: LimitCellState.Pending,
      was,
    };
  }
  if (row.status === LimitSetupStatus.Temporary) {
    return {
      ...base,
      value: row.soft,
      inForce: row.soft,
      state: LimitCellState.Temporary,
      was,
    };
  }
  const inForce = dated(row.soft);
  return {
    ...base,
    value: row.soft,
    inForce,
    state: inForce === null ? LimitCellState.Scheduled : LimitCellState.None,
    was: null,
  };
};

// ---------------------------------------------------------- tree sessions

/** A limitTree row, as column -> value. */
export type LimitTreeRow = Readonly<Record<string, unknown>>;

const numberOrNull = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** The limits of limitTree rows: a session's, as edited so far. */
export const limitTreeValues = (rows: readonly LimitTreeRow[]) => {
  const parents = new Map<string, string>();
  const values: LimitValue[] = [];
  for (const row of rows) {
    const entityId = String(row.entityId ?? "");
    const ric = String(row.ric ?? "");
    if (!ric) parents.set(entityId, String(row.parentId ?? ""));
    for (const m of LIMIT_TREE_METRICS) {
      const value = numberOrNull(row[m.column]);
      const was = numberOrNull(row[m.wasColumn]);
      const state = row[m.stateColumn];
      const pending =
        isLockedLimitCell(state) && state !== LimitCellState.Temporary;
      if (value === null && was === null) continue;
      const inForce =
        state === LimitCellState.Scheduled ||
        state === LimitCellState.PendingNew
          ? null
          : pending
            ? (was ?? value)
            : value;
      values.push({ entityId, metric: m.metric, ric, value, inForce, pending });
    }
  }
  return new LimitValues(parents, values);
};

/**
 * The effective columns that need to change on limitTree rows, by nodeId,
 * e.g. after an edit in a session. Rows with none to change are left out.
 */
export const resolveLimitTree = (rows: readonly LimitTreeRow[]) => {
  const values = limitTreeValues(rows);
  const updates = new Map<string, Record<string, number | null>>();
  for (const row of rows) {
    const entityId = String(row.entityId ?? "");
    const ric = String(row.ric ?? "");
    const changed: Record<string, number | null> = {};
    for (const { metric, column, effectiveColumn } of LIMIT_TREE_METRICS) {
      const effective = limitMetricApplies(metric, ric)
        ? (numberOrNull(row[column]) ??
          values.inherited(entityId, metric, ric)?.value ??
          null)
        : null;
      if (numberOrNull(row[effectiveColumn]) !== effective) {
        changed[effectiveColumn] = effective;
      }
    }
    if (Object.keys(changed).length > 0) {
      updates.set(String(row.nodeId), changed);
    }
  }
  return updates;
};

/** A row below another that sets its own value (vuu's OwnValueBelow). */
export interface LimitOwnValue {
  key: string;
  value: number;
}

/**
 * The rows below a row, at any depth, that set their own value in a column,
 * so won't take the row's (vuu's getOwnValuesBelow RPC). Locked values can't
 * be reset, so they are left out.
 */
export const limitOwnValuesBelow = (
  rows: readonly LimitTreeRow[],
  nodeId: string,
  column: string,
): LimitOwnValue[] => {
  const metric = limitTreeMetricOf(column);
  if (!metric) return [];
  const children = new Map<string, LimitTreeRow[]>();
  for (const row of rows) {
    const parentId = String(row.parentId ?? "");
    const siblings = children.get(parentId);
    if (siblings) siblings.push(row);
    else children.set(parentId, [row]);
  }
  const found: LimitOwnValue[] = [];
  const seen = new Set([nodeId]);
  const visit = (parentId: string) => {
    for (const row of children.get(parentId) ?? []) {
      const key = String(row.nodeId);
      if (seen.has(key)) continue;
      seen.add(key);
      const value = numberOrNull(row[column]);
      if (value !== null && !isLockedLimitCell(row[metric.stateColumn])) {
        found.push({ key, value });
      }
      visit(key);
    }
  };
  visit(nodeId);
  return found;
};

/** Why a limitTree cell can't take a value, or undefined. null clears it. */
export const validateLimitTreeValue = (
  row: LimitTreeRow,
  column: string,
  value: unknown,
): string | undefined => {
  const treeMetric = limitTreeMetricOf(column);
  if (!treeMetric) return `${column} can't be edited`;
  if (!limitMetricApplies(treeMetric.metric, String(row.ric ?? ""))) {
    return `${LIMIT_METRIC_INFO[treeMetric.metric].label} can't be set for one RIC`;
  }
  if (value === null || value === "") return undefined;
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? undefined
    : "The limit must be over 0";
};

/** Why a limitTree session can't be saved. */
export const LIMIT_TREE_NOT_SAVED =
  "limitTree sessions are not saved: save the changes in a limitSetup session";
