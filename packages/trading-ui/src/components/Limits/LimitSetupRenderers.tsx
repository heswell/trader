import {
  LIMIT_METRIC_INFO,
  LimitChangeAction,
  LimitPeriod,
  type LimitMetric,
  LimitScope,
  LimitSetupStatus,
} from "@heswell/trading-schemas";
import { useEditSession, useRowAction } from "@vuu-ui/vuu-data-editing";
import { StatusTag } from "./LimitChangeParts";
import type { TableCellRendererProps } from "@vuu-ui/vuu-table-types";
import { registerComponent } from "@vuu-ui/vuu-utils";
import type { FunctionComponent } from "react";

/** Cell renderers of the limitSetup table (registered by registerLimitSetupRenderers). */
export const LimitSetupRenderer = Object.freeze({
  /**
   * warnPct, soft or hardPct: the value, and the value in force struck
   * through before it when a pending change or a temporary increase alters
   * it (wasWarnPct, wasSoft, wasHardPct).
   */
  Value: "trading.limit-setup-value",
  /** The status tag and its note; in an edit session, the row's change. */
  Status: "trading.limit-setup-status",
  /** The unit of a limit (its currency, qty or /s), from metric. */
  Unit: "trading.limit-setup-unit",
  /** effectiveFrom to effectiveTo, as dates. */
  Effective: "trading.limit-setup-effective",
  /** A LimitScope as text. */
  Scope: "trading.limit-setup-scope",
  /** A LimitPeriod as text. */
  Period: "trading.limit-setup-period",
} as const);

/** Row class name generator: pending and temporary rows are locked. */
export const LIMIT_SETUP_LOCKED_ROWS = "trading.limit-setup-locked";

/** An epoch time as a date: 1 Dec 2026. */
export const formatDate = (epoch: number) =>
  new Date(epoch).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

const num = (value: unknown) => (typeof value === "number" ? value : 0);
const text = (value: unknown) => (typeof value === "string" ? value : "");

/** 80 -> "80%", 112.5 -> "112.5%". */
export const formatPct = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value)
    ? `${+value.toFixed(2)}%`
    : "";

/** A limit in full: 2,500,000. */
export const formatLimit = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value)
    ? value.toLocaleString(undefined, { maximumFractionDigits: 2 })
    : "";

export const SCOPE_LABEL: Readonly<Record<string, string>> = {
  [LimitScope.PerOrder]: "Each order",
  [LimitScope.All]: "All",
  [LimitScope.PerRic]: "Each RIC",
  [LimitScope.Underlying]: "Underlying",
};

/** A limit's scope, with its RIC when a carve-out: "One RIC · BARC.L". */
export const scopeLabel = (scope: unknown, ric?: unknown) => {
  const r = text(ric);
  if (r && scope === LimitScope.PerRic) return `One RIC · ${r}`;
  if (r && scope === LimitScope.Underlying) return `Underlying · ${r}`;
  return SCOPE_LABEL[text(scope)] ?? text(scope);
};

const PERIOD_LABEL: Readonly<Record<string, string>> = {
  [LimitPeriod.None]: "None",
  [LimitPeriod.Intraday]: "Intraday",
  [LimitPeriod.Overnight]: "Overnight",
  [LimitPeriod.Day]: "Day",
  [LimitPeriod.RollingSecond]: "Rolling 1s",
};
/** A LimitPeriod as text: "Intraday". */
export const periodLabel = (period: unknown) =>
  PERIOD_LABEL[text(period)] ?? text(period);

/** USD, qty or /s; the limit's currency for a USD metric. */
export const limitUnit = (metric: unknown, currency?: unknown) => {
  const unit = LIMIT_METRIC_INFO[metric as LimitMetric]?.unit;
  return unit === "USD" ? text(currency) || "USD" : (unit ?? "");
};

const WAS_COLUMN: Readonly<Record<string, string>> = {
  warnPct: "wasWarnPct",
  soft: "wasSoft",
  hardPct: "wasHardPct",
};

/** A warnPct / soft / hardPct value as shown: 80% or 2,500,000. */
export const formatSetupValue = (column: string, value: unknown) =>
  column === "soft" ? formatLimit(value) : formatPct(value);

const ValueCell = ({ column, dataRow }: TableCellRendererProps) => {
  const value = dataRow[column.name];
  const wasColumn = WAS_COLUMN[column.name];
  const was = wasColumn ? num(dataRow[wasColumn]) : 0;
  const changed = was > 0 && was !== value;
  return (
    <span className="tradingLimitSetup-value">
      {changed ? (
        <s className="tradingLimitSetup-was">
          {formatSetupValue(column.name, was)}
        </s>
      ) : null}
      <span className={changed ? "tradingLimitSetup-now" : undefined}>
        {formatSetupValue(column.name, value)}
      </span>
    </span>
  );
};

const STATUS_TAG: Readonly<Record<string, string>> = {
  [LimitSetupStatus.Pending]: "Pending",
  [LimitSetupStatus.Temporary]: "Temporary",
};
const PENDING_TAG: Readonly<Record<string, string>> = {
  [LimitChangeAction.New]: "Pending new",
  [LimitChangeAction.Remove]: "Pending removal",
};
const SESSION_TAG = {
  addRow: ["New", "new"],
  deleteRow: ["Remove", "remove"],
  editCell: ["Changed", "changed"],
} as const;

const StatusCell = ({ dataRow }: TableCellRendererProps) => {
  const action = useRowAction(useEditSession(), text(dataRow.limitKey));
  if (action) {
    const [label, kind] = SESSION_TAG[action];
    return <StatusTag kind={kind} label={label} />;
  }
  const status = text(dataRow.status);
  if (status === "" || status === LimitSetupStatus.Active) return null;
  const label =
    status === LimitSetupStatus.Pending
      ? (PENDING_TAG[text(dataRow.pendingAction)] ?? STATUS_TAG[status])
      : (STATUS_TAG[status] ?? status);
  return (
    <span className="tradingLimitSetup-status" title={text(dataRow.note)}>
      <StatusTag kind={status.toLowerCase()} label={label} />
      <span className="tradingLimitSetup-note">{text(dataRow.note)}</span>
    </span>
  );
};

const UnitCell = ({ dataRow }: TableCellRendererProps) => (
  <span>{limitUnit(dataRow.metric, dataRow.currency)}</span>
);

const EffectiveCell = ({ dataRow }: TableCellRendererProps) => {
  const from = num(dataRow.effectiveFrom);
  const to = num(dataRow.effectiveTo);
  const fromText = from > 0 ? formatDate(from) : "Now";
  return <span>{to > 0 ? `${fromText} – ${formatDate(to)}` : fromText}</span>;
};

const ScopeCell = ({ dataRow }: TableCellRendererProps) => (
  <span>{scopeLabel(dataRow.scope, dataRow.ric)}</span>
);

const PeriodCell = ({ column, dataRow }: TableCellRendererProps) => (
  <span>{periodLabel(dataRow[column.name])}</span>
);

const lockedRows = (dataRow: Record<string, unknown>) =>
  dataRow.status === LimitSetupStatus.Pending ||
  dataRow.status === LimitSetupStatus.Temporary
    ? "tradingLimitSetup-locked"
    : undefined;

let registered = false;

/**
 * Registers the LimitSetupRenderer cell renderers and the locked rows
 * class name generator with vuu (once). LimitSetup calls it.
 */
export const registerLimitSetupRenderers = () => {
  if (registered) return;
  registered = true;
  const register = (
    name: string,
    Cell: FunctionComponent<TableCellRendererProps>,
  ) => registerComponent(name, Cell, "cell-renderer", { userCanAssign: false });
  register(LimitSetupRenderer.Value, ValueCell);
  register(LimitSetupRenderer.Status, StatusCell);
  register(LimitSetupRenderer.Unit, UnitCell);
  register(LimitSetupRenderer.Effective, EffectiveCell);
  register(LimitSetupRenderer.Scope, ScopeCell);
  register(LimitSetupRenderer.Period, PeriodCell);
  registerComponent(
    LIMIT_SETUP_LOCKED_ROWS,
    { fn: lockedRows, id: LIMIT_SETUP_LOCKED_ROWS },
    "row-class-generator",
  );
};
