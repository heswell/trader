import {
  isLockedLimitCell,
  LIMIT_METRIC_INFO,
  LIMIT_TREE_METRICS,
  LIMIT_TREE_RIC,
  LimitCellState,
  LimitEntityType,
  type LimitMetric,
  LimitPeriod,
  LimitRule,
  LimitScope,
  type LimitTreeMetric,
  limitKeyOf,
  limitMetricApplies,
  limitTreeMetricOf,
} from "@heswell/trading-schemas";
import {
  Link,
  Overlay,
  OverlayHeader,
  OverlayPanel,
  OverlayPanelContent,
  OverlayTrigger,
} from "@salt-ds/core";
import { InheritedValueCell } from "@vuu-ui/vuu-table";
import type {
  ColumnDescriptor,
  TableCellRendererProps,
} from "@vuu-ui/vuu-table-types";
import { getTypedValue, registerComponent } from "@vuu-ui/vuu-utils";
import { parseQuantity } from "../OrderTicket/orderTicketModel";
import cx from "clsx";
import { createContext, type MouseEvent, useContext } from "react";
import { StatusTag } from "./LimitChangeParts";
import {
  formatLimit,
  formatPct,
  limitUnit,
  periodLabel,
  scopeLabel,
} from "./LimitSetupRenderers";
import {
  type LimitTreeState,
  limitDetails,
  limitTreeMessage,
  limitTreeStatus,
} from "./limitTreeText";

// The tree's cells; not exported from the package.

export interface LimitTreeView extends LimitTreeState {
  /** The cell whose details are open, as nodeId|column. */
  details?: string;
  closeDetails: () => void;
  /** Whether the session added this row. */
  isAdded: (nodeId: string) => boolean;
  /** Undo the session's changes to a row's limits. */
  undoNode: (nodeId: string) => void;
}

export const LimitTreeContext = createContext<LimitTreeView | undefined>(
  undefined,
);

const classBase = "tradingLimitTree";

const VALUE = "trading.limit-tree-value";
const STATUS = "trading.limit-tree-status";
const TYPE = "trading.limit-tree-type";
const METRIC_HEADER = "trading.limit-tree-header";
const ROW_CLASS = "trading.limit-tree-rows";

const TYPE_LABEL: Readonly<Record<string, string>> = {
  [LimitEntityType.Firm]: "Firm",
  [LimitEntityType.Desk]: "Desk",
  [LimitEntityType.Account]: "Account",
  [LIMIT_TREE_RIC]: "RIC",
};

const STATE_TAG: Readonly<Record<string, readonly [string, string]>> = {
  [LimitCellState.Pending]: ["pending", "Pending"],
  [LimitCellState.PendingNew]: ["pending", "Pending new"],
  [LimitCellState.PendingRemove]: ["pending", "Pending removal"],
  [LimitCellState.Temporary]: ["temporary", "Temporary"],
  [LimitCellState.Scheduled]: ["off", "Scheduled"],
};

const DetailsOverlay = ({
  metric,
  nodeId,
  view,
}: {
  metric: LimitTreeMetric;
  nodeId: string;
  view: LimitTreeView;
}) => {
  const { row, rule, state, title, value, was } = limitDetails(
    nodeId,
    metric,
    view,
  );
  const info = LIMIT_METRIC_INFO[metric.metric];
  const period = row?.period ?? info.period;
  const tag = STATE_TAG[state];
  const hard = row ? (Number(row.hardPct) * Number(row.soft)) / 100 : 0;
  return (
    <Overlay
      onOpenChange={(open) => {
        if (!open) view.closeDetails();
      }}
      open
      placement="bottom"
    >
      <OverlayTrigger>
        <span aria-hidden className={`${classBase}-anchor`} />
      </OverlayTrigger>
      <OverlayPanel className={`tradingLimits-details ${classBase}-details`}>
        <OverlayHeader
          header={title}
          actions={tag ? <StatusTag kind={tag[0]} label={tag[1]} /> : undefined}
        />
        <OverlayPanelContent>
          <dl>
            <dt>Limit</dt>
            <dd>
              {value === null ? (
                "Not set here"
              ) : (
                <>
                  <b>{formatLimit(value)}</b>{" "}
                  {limitUnit(metric.metric, row?.currency)}
                </>
              )}
              {was !== null ? (
                <span className="tradingLimits-muted">
                  {" "}
                  was {formatLimit(was)}
                </span>
              ) : null}
            </dd>
            <dt>Scope</dt>
            <dd>
              {scopeLabel(row?.scope ?? info.scope, row?.ric)}
              {period === LimitPeriod.None
                ? ""
                : ` · ${periodLabel(period).toLowerCase()}`}
            </dd>
            {row ? (
              <>
                <dt>Warn · hard</dt>
                <dd>
                  {formatPct(Number(row.warnPct))} ·{" "}
                  {formatPct(Number(row.hardPct))} (hard at {formatLimit(hard)})
                </dd>
              </>
            ) : null}
            <dt>Rule</dt>
            <dd>{rule}</dd>
            {row?.changeSetId ? (
              <>
                <dt>Change set</dt>
                <dd>{String(row.note)} · takes effect on approval</dd>
              </>
            ) : null}
            {row ? (
              <>
                <dt>Owner</dt>
                <dd>{String(row.owner || "None")}</dd>
              </>
            ) : null}
          </dl>
          <p className="tradingLimits-muted">
            Esc closes · List view shows every field as a column
          </p>
        </OverlayPanelContent>
      </OverlayPanel>
    </Overlay>
  );
};

const LockedValue = ({
  effective,
  inSession,
  state,
  value,
  was,
}: {
  effective: unknown;
  inSession: boolean;
  state: LimitCellState;
  value: unknown;
  was: unknown;
}) => {
  const removed = state === LimitCellState.PendingRemove;
  const temporary = state === LimitCellState.Temporary;
  return (
    <span
      className={cx(`${classBase}-value`, {
        [`${classBase}-temporary`]: temporary,
        [`${classBase}-locked`]: inSession && !temporary,
      })}
    >
      {!temporary && !inSession && typeof was === "number" ? (
        <s className="tradingLimitSetup-was">{formatLimit(was)}</s>
      ) : null}
      <span className={removed ? `${classBase}-inherited` : undefined}>
        {formatLimit(removed ? effective : value)}
      </span>
    </span>
  );
};

/** Typed like the order ticket's quantity: 40,000 or 40k, 1.5m. */
const INPUT_FORMAT = {
  formatValue: (value?: unknown) => formatLimit(value),
  parseValue: (text: string, throwIfInvalid: boolean) => {
    const value = parseQuantity(text);
    // for its error, when it isn't a number
    if (Number.isNaN(value)) {
      return throwIfInvalid
        ? getTypedValue(text, "double", true)
        : getTypedValue(text, "double");
    }
    return value;
  },
};

/**
 * A limit's value, or the one inherited. The anchor spans are the cell's own
 * children, as vuu's keep / reset prompt needs its anchor to be.
 */
const ValueCell = (props: TableCellRendererProps) => {
  const { column, dataRow } = props;
  const view = useContext(LimitTreeContext);
  const metric = limitTreeMetricOf(column.name);
  if (!metric || !view) return null;
  const nodeId = String(dataRow.nodeId);
  const ric = String(dataRow.ric ?? "");
  if (!limitMetricApplies(metric.metric, ric)) {
    return <span className={`${classBase}-na`}>–</span>;
  }
  const cell = `${nodeId}|${column.name}`;
  const state = dataRow[metric.stateColumn] as LimitCellState;
  const breach = view.breaches.get(
    limitKeyOf(String(dataRow.entityId), metric.metric, ric),
  );
  return (
    <>
      <span
        aria-hidden
        className={cx(`${classBase}-marker`, {
          [`${classBase}-pending`]:
            !view.inSession &&
            isLockedLimitCell(state) &&
            state !== LimitCellState.Temporary,
          [`${classBase}-invalid`]: breach,
        })}
        data-limit-cell={cell}
      />
      {isLockedLimitCell(state) ? (
        <LockedValue
          effective={dataRow[metric.effectiveColumn]}
          inSession={view.inSession}
          state={state}
          value={dataRow[column.name]}
          was={dataRow[metric.wasColumn]}
        />
      ) : (
        <InheritedValueCell {...props} {...INPUT_FORMAT} />
      )}
      {view.details === cell ? (
        <DetailsOverlay metric={metric} nodeId={nodeId} view={view} />
      ) : null}
    </>
  );
};

/** View: the status tag and notes. Session: what it changes on the row. */
const StatusCell = ({ dataRow }: TableCellRendererProps) => {
  const view = useContext(LimitTreeContext);
  if (!view) return null;
  const nodeId = String(dataRow.nodeId);
  if (!view.inSession) {
    const { kind, label, note } = limitTreeStatus(
      nodeId,
      dataRow.enabled !== false,
      view,
    );
    return (
      <span className="tradingLimitSetup-status" title={note}>
        {label ? <StatusTag kind={kind} label={label} /> : null}
        <span className="tradingLimitSetup-note">{note}</span>
      </span>
    );
  }
  const { changed, invalid, text } = limitTreeMessage(nodeId, view);
  const undo = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    view.undoNode(nodeId);
  };
  return (
    <span className="tradingLimitSetup-status" title={text}>
      <span
        className={cx("tradingLimitSetup-note", {
          [`${classBase}-invalidText`]: invalid,
        })}
      >
        {text}
      </span>
      {changed ? (
        <Link href="#" onClick={undo}>
          {view.isAdded(nodeId) ? "Remove" : "Undo"}
        </Link>
      ) : null}
    </span>
  );
};

const TypeCell = ({ dataRow }: TableCellRendererProps) => {
  const type = String(dataRow.entityType ?? "");
  return (
    <span className="tradingLimits-muted">{TYPE_LABEL[type] ?? type}</span>
  );
};

/** "per order", "cap · intraday": what a metric's limit applies to. */
const metricCaption = (metric: LimitMetric) => {
  const { period, rule, scope } = LIMIT_METRIC_INFO[metric];
  const applies =
    scope === LimitScope.PerOrder
      ? "per order"
      : rule === LimitRule.Cap && scope === LimitScope.Underlying
        ? "underlying"
        : scope === LimitScope.PerRic
          ? "per RIC"
          : periodLabel(period).toLowerCase();
  return rule === LimitRule.Cap ? `cap · ${applies}` : applies;
};

const MetricHeader = ({ column }: { column: ColumnDescriptor }) => {
  const metric = limitTreeMetricOf(column.name)?.metric;
  return (
    <div className={`${classBase}-header`}>
      <span>{column.label}</span>
      {metric ? (
        <small
          className={cx({
            [`${classBase}-cap`]:
              LIMIT_METRIC_INFO[metric].rule === LimitRule.Cap,
          })}
        >
          {metricCaption(metric)}
        </small>
      ) : null}
    </div>
  );
};

const rowClass = (dataRow: Record<string, unknown>) =>
  dataRow.entityType === LimitEntityType.Firm ||
  dataRow.entityType === LimitEntityType.Desk
    ? `${classBase}-group`
    : dataRow.enabled === false
      ? `${classBase}-off`
      : undefined;

let registered = false;

export const registerLimitTreeRenderers = () => {
  if (registered) return;
  registered = true;
  for (const [name, Cell] of [
    [VALUE, ValueCell],
    [STATUS, StatusCell],
    [TYPE, TypeCell],
  ] as const) {
    registerComponent(name, Cell, "cell-renderer", { userCanAssign: false });
  }
  registerComponent(
    METRIC_HEADER,
    MetricHeader,
    "column-header-label-renderer",
    {},
  );
  registerComponent(
    ROW_CLASS,
    { fn: rowClass, id: ROW_CLASS },
    "row-class-generator",
  );
};

export const LIMIT_TREE_ROW_CLASS = ROW_CLASS;

const readOnly = { editable: false } as const;

/** Metric labels too long for their column. */
const SHORT_LABEL: Readonly<Record<string, string>> = {
  orderQty: "Order qty",
  grossPosition: "Gross position",
};

/**
 * The tree's columns (the SetupTree board). Status is on `pending`, as an
 * edit session only shows columns of its table. `required: false` is what
 * lets Delete clear a value, so that it inherits.
 */
export const limitTreeColumns = (inSession: boolean): ColumnDescriptor[] => [
  { name: "label", label: "Entity", width: 232, ...readOnly },
  {
    name: "entityType",
    label: "Type",
    width: 80,
    type: { name: "string", renderer: { name: TYPE } },
    ...readOnly,
  },
  ...LIMIT_TREE_METRICS.map(
    ({ column, effectiveColumn, metric }): ColumnDescriptor => ({
      name: column,
      label: SHORT_LABEL[column] ?? LIMIT_METRIC_INFO[metric].label,
      align: "right",
      colHeaderLabelRenderer: METRIC_HEADER,
      editable: true,
      required: false,
      sortable: false,
      type: {
        name: "number",
        formatting: { decimals: 0, useLocaleString: true },
        renderer: { name: VALUE, associatedField: effectiveColumn },
      },
      width: 110,
    }),
  ),
  {
    name: "pending",
    align: "left",
    label: inSession ? "Message" : "Status",
    sortable: false,
    type: { name: "string", renderer: { name: STATUS } },
    width: 340,
    ...readOnly,
  },
  // the renderers read these; hidden
  ...[
    "nodeId",
    "parentId",
    "entityId",
    "ric",
    "enabled",
    "temporary",
    ...LIMIT_TREE_METRICS.flatMap((m) => [
      m.effectiveColumn,
      m.stateColumn,
      m.wasColumn,
    ]),
  ].map((name): ColumnDescriptor => ({ name, hidden: true, ...readOnly })),
];
