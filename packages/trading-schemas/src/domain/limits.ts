/**
 * Trading limits: the metrics a limit can be set on, how a value set on an
 * entity applies to the entities below it, and the entity tree limits attach
 * to (Firm -> desk -> account).
 *
 * The string values are stored in Vuu `string` columns, so they must never be
 * renamed without a migration. The column names follow
 * `@heswell/vuu-module-limits` (`limitDefinitions`), so the two can merge.
 */

type ValueOf<T> = T[keyof T];

const values = <T extends Record<string, string>>(e: T) =>
  Object.freeze(Object.values(e)) as readonly ValueOf<T>[];

export const LimitMetric = Object.freeze({
  /** Quantity of one order. */
  OrderQty: "ORDER_QTY",
  /** USD notional of one order (an option's premium). */
  OrderNotional: "ORDER_NOTIONAL",
  /** Orders created per second, over a rolling second. */
  OrderRate: "ORDER_RATE",
  /** USD notional of the position in one RIC, worst case with working orders. */
  PositionNotional: "POSITION_NOTIONAL",
  /** Sum of the absolute USD notional of every position. */
  GrossPositionNotional: "GROSS_POSITION_NOTIONAL",
  /** Net USD delta on one underlying: the stock, its futures and options. */
  NetDelta: "NET_DELTA",
  /** Loss today, in USD: minus the total P&L of every position. */
  DailyLoss: "DAILY_LOSS",
} as const);
export type LimitMetric = ValueOf<typeof LimitMetric>;
export const LIMIT_METRICS = values(LimitMetric);

/** What one limit value is measured over. */
export const LimitScope = Object.freeze({
  PerOrder: "PER_ORDER",
  /** Everything the entity holds or does. */
  All: "ALL",
  /** Each RIC on its own; with `ric` set, that RIC only (a carve-out). */
  PerRic: "PER_RIC",
  /** Each underlying on its own; with `ric` set, that underlying only. */
  Underlying: "UNDERLYING",
} as const);
export type LimitScope = ValueOf<typeof LimitScope>;
export const LIMIT_SCOPES = values(LimitScope);

export const LimitPeriod = Object.freeze({
  /** A per-order limit has no period. */
  None: "NONE",
  Intraday: "INTRADAY",
  Overnight: "OVERNIGHT",
  Day: "DAY",
  RollingSecond: "ROLLING_1S",
} as const);
export type LimitPeriod = ValueOf<typeof LimitPeriod>;
export const LIMIT_PERIODS = values(LimitPeriod);

/**
 * How a value set on an entity applies to the entities below it.
 * - override: the nearest value up the tree applies, higher or lower.
 * - cap: an entity can only go lower than its parent; its own value must not
 *   be above its parent's effective value.
 */
export const LimitRule = Object.freeze({
  Override: "override",
  Cap: "cap",
} as const);
export type LimitRule = ValueOf<typeof LimitRule>;

export interface LimitMetricInfo {
  metric: LimitMetric;
  label: string;
  scope: LimitScope;
  period: LimitPeriod;
  rule: LimitRule;
  /** Unit of warning, soft and hard: USD, a quantity, or orders per second. */
  unit: "USD" | "qty" | "/s";
}

const info = (
  metric: LimitMetric,
  label: string,
  scope: LimitScope,
  period: LimitPeriod,
  rule: LimitRule,
  unit: LimitMetricInfo["unit"],
): LimitMetricInfo => ({ metric, label, scope, period, rule, unit });

/** Each metric's default scope and period, its rule and unit. */
export const LIMIT_METRIC_INFO: Readonly<Record<LimitMetric, LimitMetricInfo>> =
  Object.freeze({
    [LimitMetric.OrderQty]: info(
      LimitMetric.OrderQty,
      "Order quantity",
      LimitScope.PerOrder,
      LimitPeriod.None,
      LimitRule.Override,
      "qty",
    ),
    [LimitMetric.OrderNotional]: info(
      LimitMetric.OrderNotional,
      "Order notional",
      LimitScope.PerOrder,
      LimitPeriod.None,
      LimitRule.Override,
      "USD",
    ),
    [LimitMetric.OrderRate]: info(
      LimitMetric.OrderRate,
      "Order rate",
      LimitScope.All,
      LimitPeriod.RollingSecond,
      LimitRule.Override,
      "/s",
    ),
    [LimitMetric.PositionNotional]: info(
      LimitMetric.PositionNotional,
      "Position notional",
      LimitScope.PerRic,
      LimitPeriod.Intraday,
      LimitRule.Override,
      "USD",
    ),
    [LimitMetric.GrossPositionNotional]: info(
      LimitMetric.GrossPositionNotional,
      "Gross position notional",
      LimitScope.All,
      LimitPeriod.Intraday,
      LimitRule.Cap,
      "USD",
    ),
    [LimitMetric.NetDelta]: info(
      LimitMetric.NetDelta,
      "Net delta",
      LimitScope.Underlying,
      LimitPeriod.Intraday,
      LimitRule.Cap,
      "USD",
    ),
    [LimitMetric.DailyLoss]: info(
      LimitMetric.DailyLoss,
      "Daily loss",
      LimitScope.All,
      LimitPeriod.Day,
      LimitRule.Cap,
      "USD",
    ),
  });

export const LimitEntityType = Object.freeze({
  Firm: "FIRM",
  Desk: "DESK",
  Account: "ACCOUNT",
} as const);
export type LimitEntityType = ValueOf<typeof LimitEntityType>;

/** An entity limits attach to. */
export interface LimitEntity {
  entityId: string;
  entityType: LimitEntityType;
  name: string;
  /** The entity above this one, "" for the Firm. */
  parentId: string;
}

/** The id of the root entity. */
export const FIRM_ENTITY_ID = "FIRM";

/**
 * One limit. A breach is measured against `soft` (the limit); `warning` is
 * where utilisation turns amber and `hard` where nothing can override it.
 */
export interface LimitDefinition {
  limitKey: string;
  entityId: string;
  metric: LimitMetric;
  scope: LimitScope;
  /** PER_RIC / UNDERLYING: a single RIC or underlying, "" for each one. */
  ric: string;
  period: LimitPeriod;
  warning: number;
  soft: number;
  hard: number;
  currency: string;
  /** Epoch ms, 0 = no bound. */
  effectiveFrom: number;
  effectiveTo: number;
  owner: string;
  active: boolean;
}

export const LimitState = Object.freeze({
  Ok: "OK",
  Warning: "WARNING",
  SoftBreach: "SOFT_BREACH",
  HardBreach: "HARD_BREACH",
} as const);
export type LimitState = ValueOf<typeof LimitState>;

/** The state of `used` against a limit's thresholds. */
export const limitState = (
  used: number,
  limit: Pick<LimitDefinition, "warning" | "soft" | "hard">,
): LimitState => {
  if (used >= limit.hard && used > limit.soft) return LimitState.HardBreach;
  if (used > limit.soft) return LimitState.SoftBreach;
  if (used >= limit.warning) return LimitState.Warning;
  return LimitState.Ok;
};

/** Where a breach is in its life (limitBreaches.status). */
export const BreachStatus = Object.freeze({
  /** Not acknowledged yet. */
  Open: "OPEN",
  /** Acknowledged; still over the level it opened at. */
  Acknowledged: "ACKNOWLEDGED",
  /** Acknowledged and back under the level it opened at. */
  Closed: "CLOSED",
} as const);
export type BreachStatus = ValueOf<typeof BreachStatus>;
export const BREACH_STATUSES = values(BreachStatus);

/** What happened to a breach (limitBreachEvents.kind). */
export const BreachEventKind = Object.freeze({
  /** Crossed a level: warning, the limit or the hard limit. */
  Crossed: "CROSSED",
  Acknowledged: "ACKNOWLEDGED",
  Escalated: "ESCALATED",
  Comment: "COMMENT",
  KillSwitch: "KILL_SWITCH",
  IncreaseRequested: "INCREASE_REQUESTED",
  IncreaseApproved: "INCREASE_APPROVED",
  IncreaseRejected: "INCREASE_REJECTED",
  Closed: "CLOSED",
} as const);
export type BreachEventKind = ValueOf<typeof BreachEventKind>;

/** A request for a temporary limit increase (limitRequests.status). */
export const LimitRequestStatus = Object.freeze({
  Pending: "PENDING",
  /** Approved and in force until expiresAt. */
  Approved: "APPROVED",
  Rejected: "REJECTED",
  Withdrawn: "WITHDRAWN",
  /** Approved, and past expiresAt: the limit is back to its own value. */
  Expired: "EXPIRED",
} as const);
export type LimitRequestStatus = ValueOf<typeof LimitRequestStatus>;
export const LIMIT_REQUEST_STATUSES = values(LimitRequestStatus);

/** The user name the OMS acts as (an automatic kill switch, escalation). */
export const LIMITS_SYSTEM_USER = "system";

/** An unacknowledged breach escalates after this long (ms). */
export const BREACH_ESCALATE_MS = 5 * 60_000;

/** The state ranks, lowest first, for comparing two states. */
export const LIMIT_STATE_RANK: Readonly<Record<LimitState, number>> =
  Object.freeze({
    [LimitState.Ok]: 0,
    [LimitState.Warning]: 1,
    [LimitState.SoftBreach]: 2,
    [LimitState.HardBreach]: 3,
  });

/** Why a trader sends an order over a limit (soft breach) anyway. */
export const LimitOverrideReason = Object.freeze({
  ClientFacilitation: "CLIENT_FACILITATION",
  Hedging: "HEDGING",
  ReducingTomorrow: "REDUCING_TOMORROW",
  /** Needs a note. */
  Other: "OTHER",
} as const);
export type LimitOverrideReason = ValueOf<typeof LimitOverrideReason>;
export const LIMIT_OVERRIDE_REASONS = values(LimitOverrideReason);

export const LIMIT_OVERRIDE_REASON_LABEL: Readonly<
  Record<LimitOverrideReason, string>
> = Object.freeze({
  [LimitOverrideReason.ClientFacilitation]: "Client facilitation",
  [LimitOverrideReason.Hedging]: "Hedging another position",
  [LimitOverrideReason.ReducingTomorrow]: "Reducing tomorrow",
  [LimitOverrideReason.Other]: "Other",
});

/**
 * One limit as an order would leave it: the pre-trade limit check the
 * ticket shows (checkLimits, and the orderEntry limitCheck column). Values
 * are in the metric's unit; utilisation is against `soft` (the limit).
 */
export interface LimitCheckLine {
  limitKey: string;
  /** The entity the limit applies to: the account, its desk or the Firm. */
  entityId: string;
  metric: LimitMetric;
  /** PER_RIC / UNDERLYING: the RIC or underlying measured. */
  ric: string;
  /** Usage now and after the order. */
  before: number;
  after: number;
  warning: number;
  soft: number;
  hard: number;
  /** The state after the order. */
  state: LimitState;
  /**
   * The order breaks this limit: it adds to the usage and leaves it over
   * the limit (soft) or at the hard limit. An order that reduces a position
   * breaks nothing, whatever the state.
   */
  breach: boolean;
  /**
   * The largest quantity this order could have and stay under the hard
   * limit; absent when this limit sets no bound on it.
   */
  maxQty?: number;
}

/**
 * The state of a check: the worst breach, else WARNING when any limit is at
 * warning or over (an order that reduces never breaches), else OK.
 */
export const limitCheckState = (lines: readonly LimitCheckLine[]) => {
  let worst: LimitState = LimitState.Ok;
  for (const line of lines) {
    const state = line.breach
      ? line.state
      : LIMIT_STATE_RANK[line.state] >= LIMIT_STATE_RANK[LimitState.Warning]
        ? LimitState.Warning
        : LimitState.Ok;
    if (LIMIT_STATE_RANK[state] > LIMIT_STATE_RANK[worst]) worst = state;
  }
  return worst;
};

/** The orderEntry limitCheck value for a check ('' when there is none). */
export const encodeLimitCheck = (lines: readonly LimitCheckLine[]) =>
  lines.length === 0 ? "" : JSON.stringify(lines);

/** The lines of a limitCheck value; [] for '' or a value that isn't one. */
export const decodeLimitCheck = (
  value: string | null | undefined,
): LimitCheckLine[] => {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter(
          (l): l is LimitCheckLine =>
            !!l &&
            typeof l.limitKey === "string" &&
            typeof l.after === "number" &&
            typeof l.soft === "number" &&
            typeof l.state === "string",
        )
      : [];
  } catch {
    return [];
  }
};

// ------------------------------------------------------------------ setup

/** The key of a limit: entity, metric and RIC (or underlying). */
export const limitKeyOf = (entityId: string, metric: string, ric = "") =>
  ric ? `${entityId}:${metric}:${ric}` : `${entityId}:${metric}`;

/** Where a limit is in the setup (limitSetup.status). */
export const LimitSetupStatus = Object.freeze({
  Active: "ACTIVE",
  /** In a change set waiting for approval: locked until it is decided. */
  Pending: "PENDING",
  /** An approved temporary increase is in force: locked until it ends. */
  Temporary: "TEMPORARY",
} as const);
export type LimitSetupStatus = ValueOf<typeof LimitSetupStatus>;

/** What a change set does to a limit. */
export const LimitChangeAction = Object.freeze({
  Edit: "EDIT",
  New: "NEW",
  Remove: "REMOVE",
} as const);
export type LimitChangeAction = ValueOf<typeof LimitChangeAction>;

/** Where a change set is in its life (limitChangeSets.status). */
export const ChangeSetStatus = Object.freeze({
  Pending: "PENDING",
  Approved: "APPROVED",
  Rejected: "REJECTED",
  /** Withdrawn by its maker. */
  Withdrawn: "WITHDRAWN",
} as const);
export type ChangeSetStatus = ValueOf<typeof ChangeSetStatus>;

/**
 * The limitSetup columns an edit session can change on a limit. Warn % and
 * Hard % are percentages of the limit (soft); the limit stores absolute
 * values.
 */
export const LIMIT_SETUP_EDITABLE_COLUMNS = Object.freeze([
  "warnPct",
  "soft",
  "hardPct",
  "period",
  "owner",
  "effectiveFrom",
  "effectiveTo",
] as const);
export type LimitSetupField = (typeof LIMIT_SETUP_EDITABLE_COLUMNS)[number];

/** Columns a new limit also sets: what it is a limit on. */
export const LIMIT_SETUP_NEW_COLUMNS = Object.freeze([
  "limitKey",
  "entityId",
  "metric",
  "scope",
  "ric",
  "currency",
] as const);

export const LIMIT_SETUP_FIELD_LABEL: Readonly<
  Record<LimitSetupField, string>
> = Object.freeze({
  warnPct: "Warn %",
  soft: "Limit",
  hardPct: "Hard %",
  period: "Period",
  owner: "Owner",
  effectiveFrom: "Effective from",
  effectiveTo: "Until",
});

const pct = (value: number, soft: number) =>
  soft > 0 ? Math.round((value / soft) * 10_000) / 100 : 0;

/** Warn % and Hard % of a limit: its warning and hard as % of soft. */
export const limitPercentages = (
  limit: Pick<LimitDefinition, "warning" | "soft" | "hard">,
) => ({
  warnPct: pct(limit.warning, limit.soft),
  hardPct: pct(limit.hard, limit.soft),
});

/** Warning and hard from Warn % and Hard % of soft. */
export const limitLevelsOf = (
  soft: number,
  warnPct: number,
  hardPct: number,
) => ({
  warning: (soft * warnPct) / 100,
  soft,
  hard: (soft * hardPct) / 100,
});

/**
 * Why a setup value is not valid, or undefined: Warn % above 0 and under
 * 100, the limit above 0, Hard % at least 100 (a per-order limit's hard is
 * its limit), a known period.
 */
export const validateLimitSetupValue = (
  column: string,
  value: unknown,
): string | undefined => {
  const n = typeof value === "number" ? value : Number(value);
  switch (column) {
    case "warnPct":
      return Number.isFinite(n) && n > 0 && n < 100
        ? undefined
        : "Warn % must be over 0 and under 100";
    case "soft":
      return Number.isFinite(n) && n > 0
        ? undefined
        : "The limit must be over 0";
    case "hardPct":
      return Number.isFinite(n) && n >= 100 && n <= 1000
        ? undefined
        : "Hard % must be from 100 to 1000";
    case "period":
      return (LIMIT_PERIODS as readonly unknown[]).includes(value)
        ? undefined
        : `Unknown period ${String(value)}`;
    case "effectiveFrom":
    case "effectiveTo":
      return Number.isFinite(n) && n >= 0 ? undefined : "Not a date";
    case "metric":
      return (LIMIT_METRICS as readonly unknown[]).includes(value)
        ? undefined
        : `Unknown limit ${String(value)}`;
    case "scope":
      return (LIMIT_SCOPES as readonly unknown[]).includes(value)
        ? undefined
        : `Unknown scope ${String(value)}`;
    default:
      return undefined;
  }
};

// -------------------------------------------------------------- templates

/**
 * One limit of a template: a limit without an entity. A template has at most
 * one for each metric.
 */
export interface LimitTemplateLimit {
  metric: LimitMetric;
  scope: LimitScope;
  period: LimitPeriod;
  warnPct: number;
  soft: number;
  hardPct: number;
  currency: string;
}

/** The limitTemplateLimits columns an edit session can change. */
export const LIMIT_TEMPLATE_EDITABLE_COLUMNS = Object.freeze([
  "period",
  "warnPct",
  "soft",
  "hardPct",
] as const);
export type LimitTemplateField =
  (typeof LIMIT_TEMPLATE_EDITABLE_COLUMNS)[number];

/** The id of a template: its name in lower case, words joined with "-". */
export const limitTemplateIdOf = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** The key of a template's limit: template and metric. */
export const limitTemplateLimitKeyOf = (templateId: string, metric: string) =>
  `${templateId}:${metric}`;

/** How an entity's limit compares with a template's. */
export const LimitTemplateMatch = Object.freeze({
  Same: "SAME",
  /** The entity has no limit of its own for the metric. */
  Missing: "MISSING",
  Differs: "DIFFERS",
  /** Pending or temporary: applying a template skips it. */
  Locked: "LOCKED",
} as const);
export type LimitTemplateMatch = ValueOf<typeof LimitTemplateMatch>;

/** An entity's own limit, as compared with a template's (a limitSetup row). */
export type LimitTemplateTarget = Pick<
  LimitTemplateLimit,
  LimitTemplateField
> & { status: LimitSetupStatus };

export interface LimitTemplateComparison {
  limitKey: string;
  entityId: string;
  template: LimitTemplateLimit;
  /** The entity's own limit; absent when it has none. */
  current?: LimitTemplateTarget;
  match: LimitTemplateMatch;
  /** The fields that differ (DIFFERS, LOCKED). */
  fields: LimitTemplateField[];
}

/** Limits hold absolute levels, so percentages come back to 2 decimals. */
const comparable = (field: LimitTemplateField, value: string | number) =>
  field === "warnPct" || field === "hardPct"
    ? Math.round(Number(value) * 100)
    : value;

/**
 * Compare an entity's own limits with a template's, one line per template
 * limit. Limits the template doesn't have, and those for one RIC, are left
 * alone. `limitOf` finds the entity's own limit by limitKey.
 */
export const compareWithLimitTemplate = (
  entityId: string,
  limits: readonly LimitTemplateLimit[],
  limitOf: (limitKey: string) => LimitTemplateTarget | undefined,
): LimitTemplateComparison[] =>
  limits.map((template) => {
    const limitKey = limitKeyOf(entityId, template.metric);
    const current = limitOf(limitKey);
    const fields = current
      ? LIMIT_TEMPLATE_EDITABLE_COLUMNS.filter(
          (f) => comparable(f, current[f]) !== comparable(f, template[f]),
        )
      : [];
    const match = !current
      ? LimitTemplateMatch.Missing
      : current.status !== LimitSetupStatus.Active
        ? LimitTemplateMatch.Locked
        : fields.length > 0
          ? LimitTemplateMatch.Differs
          : LimitTemplateMatch.Same;
    return { limitKey, entityId, template, current, match, fields };
  });
