import {
  isLockedLimitCell,
  LIMIT_METRIC_INFO,
  LIMIT_TREE_METRICS,
  type LimitCapBreach,
  LimitCellState,
  LimitRule,
  type LimitSetupValueRow,
  type LimitTreeMetric,
  type LimitValues,
  limitCapBreachText,
  limitKeyOf,
  limitSetupValue,
} from "@heswell/trading-schemas";
import { formatLimit, formatPct, periodLabel } from "./LimitSetupRenderers";
import {
  keyParts,
  type LimitValueChanges,
  type SetupRow,
} from "./limitSessionSync";

// What the tree says about a row: its status, or in an edit session the
// session's changes to it.

/** The limits behind the tree, with the edit session's changes if in one. */
export interface LimitTreeState {
  inSession: boolean;
  /** limitSetup's rows, by limitKey. */
  rows: ReadonlyMap<string, SetupRow>;
  /** Rows added in the session, by limitKey. */
  added: ReadonlyMap<string, SetupRow>;
  /** The session's edits to a limit's columns. */
  editedValues: (limitKey: string) => Readonly<Record<string, unknown>>;
  /** The limits the session gives a new value, or none. */
  changes: LimitValueChanges;
  /** The limits as the session leaves them. */
  values: LimitValues;
  /** Values the session puts over a cap, by limitKey. */
  breaches: ReadonlyMap<string, LimitCapBreach>;
  /** Active kill switches, by entityId. */
  stopped: ReadonlyMap<string, { activatedBy: string; activatedAt: number }>;
  /** Each entity's parent. */
  parents: ReadonlyMap<string, string>;
  now: number;
}

export const formatTime = (epoch: number) =>
  new Date(epoch).toLocaleTimeString(undefined, {
    hour: "2-digit",
    hour12: false,
    minute: "2-digit",
  });

/** A row's limits, by metric. */
const nodeLimits = (nodeId: string) => {
  const { entityId, metric: ric } = keyParts(nodeId);
  return LIMIT_TREE_METRICS.map((m) => ({
    ...m,
    entityId,
    ric,
    label: LIMIT_METRIC_INFO[m.metric].label,
    limitKey: limitKeyOf(entityId, m.metric, ric),
  }));
};

const stateOf = (row: SetupRow | undefined, now: number) =>
  row
    ? limitSetupValue(row as unknown as LimitSetupValueRow, now).state
    : LimitCellState.None;

/** Whether a limit is locked: pending, or a temporary increase. */
export const isLimitLocked = (
  limitKey: string,
  { rows, now }: Pick<LimitTreeState, "rows" | "now">,
) => isLockedLimitCell(stateOf(rows.get(limitKey), now));

const temporaryText = (label: string, row: SetupRow) => {
  const until = Number(row.temporaryUntil);
  return `${label} is a temporary increase${until ? ` to ${formatTime(until)}` : ""}`;
};

const PCT = [
  ["warnPct", "wasWarnPct", "warn"],
  ["hardPct", "wasHardPct", "hard"],
] as const;

export interface LimitTreeStatus {
  /** The tag's kind, for its colour: stopped, off, pending. */
  kind: string;
  label: string;
  note: string;
}

/** The Status of a row in view mode. */
export const limitTreeStatus = (
  nodeId: string,
  enabled: boolean,
  state: Pick<LimitTreeState, "now" | "parents" | "rows" | "stopped">,
): LimitTreeStatus => {
  const notes: string[] = [];
  const sets = new Set<string>();
  let pending = 0;
  let pendingNew = 0;
  for (const { label, limitKey } of nodeLimits(nodeId)) {
    const row = state.rows.get(limitKey);
    const cell = stateOf(row, state.now);
    if (!row || !isLockedLimitCell(cell)) continue;
    if (cell === LimitCellState.Temporary) {
      notes.push(temporaryText(label, row));
      continue;
    }
    pending += 1;
    if (cell === LimitCellState.PendingNew) pendingNew += 1;
    if (row.changeSetId) sets.add(`set #${row.changeSetId}`);
    if (cell !== LimitCellState.Pending) continue;
    for (const [column, wasColumn, name] of PCT) {
      const was = Number(row[wasColumn]);
      if (was > 0 && was !== row[column]) {
        notes.push(
          `${label} ${name} ${formatPct(was)} → ${formatPct(row[column])}`,
        );
      }
    }
  }
  notes.unshift(...sets);
  const tag = (kind: string, label: string, first: string[] = []) => ({
    kind,
    label,
    note: [...first, ...notes].join(" · "),
  });

  const { entityId, metric: ric } = keyParts(nodeId);
  const seen = new Set<string>();
  // a carve-out's account shows it
  let id: string | undefined = ric ? undefined : entityId;
  while (id && !seen.has(id)) {
    seen.add(id);
    const stop = state.stopped.get(id);
    if (stop) {
      const where = id === entityId ? "" : `${id} `;
      return tag("stopped", "Stopped", [
        `${where}by ${stop.activatedBy} ${formatTime(stop.activatedAt)}`,
      ]);
    }
    id = state.parents.get(id);
  }
  if (!enabled) return tag("off", "Disabled");
  if (pending === 0) return tag("", "");
  return tag("pending", pendingNew === pending ? "Pending new" : "Pending");
};

export interface LimitTreeMessage {
  text: string;
  /** Over a cap: Save is off until it's put right. */
  invalid: boolean;
  /** Whether the session changes any of the row's limits. */
  changed: boolean;
}

const FIELD = { warnPct: "warn", hardPct: "hard" } as const;

/** The Message of a row in an edit session. */
export const limitTreeMessage = (
  nodeId: string,
  state: LimitTreeState,
): LimitTreeMessage => {
  const invalid: string[] = [];
  const changed: string[] = [];
  const locked: string[] = [];
  for (const limit of nodeLimits(nodeId)) {
    const { entityId, label, limitKey, metric, ric } = limit;
    const row = state.rows.get(limitKey);
    const cell = stateOf(row, state.now);
    const breach = state.breaches.get(limitKey);
    if (breach) invalid.push(limitCapBreachText(breach));
    if (row && cell === LimitCellState.Temporary) {
      locked.push(`${temporaryText(label, row)}, read-only`);
    } else if (row && isLockedLimitCell(cell)) {
      locked.push(
        `${label} is locked${row.changeSetId ? ` in set #${row.changeSetId}` : ""}`,
      );
    }
    const inherited = formatLimit(
      state.values.inherited(entityId, metric, ric)?.value,
    );
    if (state.changes.has(limitKey)) {
      const value = state.changes.get(limitKey);
      if (value === null) {
        changed.push(
          `${label} ${formatLimit(row?.soft)} cleared, ${inherited ? `inherits ${inherited}` : "no limit"}`,
        );
        continue;
      }
      if (row) changed.push(`${label} was ${formatLimit(row.soft)}`);
      else if (ric) {
        changed.push(
          `New carve-out${inherited ? `, overrides ${inherited}` : ""}`,
        );
      } else {
        changed.push(
          `${label} ${inherited ? `was inheriting ${inherited}` : "had no limit"}`,
        );
      }
    }
    const edited = state.editedValues(limitKey);
    const before = row ?? state.added.get(limitKey);
    for (const [column, to] of Object.entries(edited)) {
      if (column === "soft") continue;
      const from = before?.[column];
      const text =
        column in FIELD
          ? `${FIELD[column as keyof typeof FIELD]} ${formatPct(from)} → ${formatPct(Number(to))}`
          : column === "period"
            ? `period ${periodLabel(from)} → ${periodLabel(to)}`
            : `${column} ${from || "none"} → ${to || "none"}`;
      changed.push(`${label} ${text}`);
    }
  }
  return {
    text: [...invalid, ...changed, ...locked].join(" · "),
    invalid: invalid.length > 0,
    changed: changed.length > 0,
  };
};

export interface LimitDetails {
  /** "ACC-US-01 · Position notional" */
  title: string;
  /** The limit's row, with the session's edits; none when inherited. */
  row?: SetupRow;
  value: number | null;
  was: number | null;
  state: LimitCellState;
  /** "Override: replaces FIRM's 15,000,000" */
  rule: string;
}

/** What the details popover shows for a cell. */
export const limitDetails = (
  nodeId: string,
  { metric }: Pick<LimitTreeMetric, "metric">,
  state: LimitTreeState,
): LimitDetails => {
  const { entityId, metric: ric } = keyParts(nodeId);
  const limitKey = limitKeyOf(entityId, metric, ric);
  const info = LIMIT_METRIC_INFO[metric];
  const source = state.rows.get(limitKey);
  const before = source ?? state.added.get(limitKey);
  const removed = state.changes.get(limitKey) === null;
  const row =
    before && !removed
      ? ({ ...before, ...state.editedValues(limitKey) } as SetupRow)
      : undefined;
  const cell = source
    ? limitSetupValue(source as unknown as LimitSetupValueRow, state.now)
    : undefined;
  const value = cell && isLockedLimitCell(cell.state) ? cell.value : row?.soft;
  const inherited = state.values.inherited(entityId, metric, ric);
  const from = inherited
    ? `${inherited.entityId}'s${inherited.ric ? ` ${inherited.ric}` : ""} ${formatLimit(inherited.value)}`
    : "";
  const isCap = info.rule === LimitRule.Cap;
  const was =
    cell && cell.was !== null
      ? cell.was
      : source && Number(source.soft) !== Number(value)
        ? Number(source.soft)
        : null;
  const rule =
    value === undefined || value === null
      ? from
        ? `${isCap ? "Cap" : "Override"}: inherits ${from}`
        : "No limit applies"
      : from
        ? isCap
          ? `Cap: at most ${from}`
          : `Override: replaces ${from}`
        : isCap
          ? "Cap: applies to everything below"
          : "Override: applies where nothing below sets one";
  return {
    title: [entityId, ric, info.label].filter(Boolean).join(" · "),
    row,
    value: value === undefined || value === null ? null : Number(value),
    was,
    state: cell?.state ?? LimitCellState.None,
    rule,
  };
};
