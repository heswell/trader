import {
  compareWithLimitTemplate,
  LIMIT_METRIC_INFO,
  LimitSetupStatus,
  type LimitTemplateComparison,
  type LimitTemplateLimit,
  LimitTemplateMatch,
  type LimitTemplateTarget,
} from "@heswell/trading-schemas";
import type { EditSession } from "@vuu-ui/vuu-data-editing";
import type {
  VuuEditValue,
  VuuRowDataItemType,
} from "@vuu-ui/vuu-protocol-types";

type Row = Record<string, VuuRowDataItemType>;

/** An entity's limit as the edit session leaves it. */
export interface SessionLimit extends LimitTemplateTarget {
  /** Why it is locked. */
  note: string;
  /** Marked for removal in the session. */
  removed?: boolean;
}

/**
 * Finds a limit as the edit session leaves it: the limitSetup row (or the
 * row added in the session) with the session's edits.
 */
export const sessionLimitOf =
  (
    editSession: Pick<EditSession, "getRowAction" | "getEditedValues">,
    rows: ReadonlyMap<string, Row>,
    added: ReadonlyMap<string, Row>,
  ) =>
  (limitKey: string): SessionLimit | undefined => {
    const action = editSession.getRowAction(limitKey);
    const row = action === "addRow" ? added.get(limitKey) : rows.get(limitKey);
    if (!row) return undefined;
    const values = { ...row, ...editSession.getEditedValues(limitKey) };
    const limit = {
      period: String(values.period) as SessionLimit["period"],
      warnPct: Number(values.warnPct),
      soft: Number(values.soft),
      hardPct: Number(values.hardPct),
    };
    if (action === "deleteRow") {
      return {
        ...limit,
        note: "marked for removal in this session",
        removed: true,
        status: LimitSetupStatus.Pending,
      };
    }
    return {
      ...limit,
      note: String(row.note ?? ""),
      status: (row.status || LimitSetupStatus.Active) as SessionLimit["status"],
    };
  };

/** missing: only add what an entity lacks. match: also change what differs. */
export type ApplyTemplateMode = "missing" | "match";

export interface TemplatePlan {
  /** What applying would add or change. */
  apply: LimitTemplateComparison[];
  /** Locked limits that are not as the template has them. */
  skipped: LimitTemplateComparison[];
  /** Limits that differ, changed only when matching the template. */
  differ: number;
}

/** What applying a template to these entities would do. */
export const planLimitTemplate = (
  entityIds: readonly string[],
  limits: readonly LimitTemplateLimit[],
  mode: ApplyTemplateMode,
  limitOf: (limitKey: string) => SessionLimit | undefined,
): TemplatePlan => {
  const lines = entityIds.flatMap((id) =>
    compareWithLimitTemplate(id, limits, limitOf),
  );
  const { Differs, Locked, Missing } = LimitTemplateMatch;
  return {
    apply: lines.filter(
      ({ match }) =>
        match === Missing || (mode === "match" && match === Differs),
    ),
    skipped: lines.filter(
      ({ fields, limitKey, match }) =>
        match === Locked && (fields.length > 0 || limitOf(limitKey)?.removed),
    ),
    differ: lines.filter(({ match }) => match === Differs).length,
  };
};

/** The limitSetup row a template adds to an entity. */
const addedRow = ({
  entityId,
  limitKey,
  template,
}: LimitTemplateComparison): Row => {
  const { currency, hardPct, metric, period, scope, soft, warnPct } = template;
  return {
    limitKey,
    entityId,
    metric,
    scope,
    ric: "",
    period,
    currency: LIMIT_METRIC_INFO[metric].unit === "USD" ? currency : "",
    warnPct,
    soft,
    hardPct,
  };
};

/**
 * Put a plan's limits in the edit session: missing ones as added rows, the
 * rest as cell edits. Stops (throws) at the first the server refuses; those
 * before it stay in the session, each reported to `onApplied`.
 */
export const applyTemplatePlan = async (
  editSession: Pick<EditSession, "addRow" | "commitChange">,
  lines: readonly LimitTemplateComparison[],
  onApplied: (line: LimitTemplateComparison, added?: Row) => void,
) => {
  for (const line of lines) {
    const { current, fields, limitKey, template } = line;
    const added = current ? undefined : addedRow(line);
    const result = added
      ? await editSession.addRow(added)
      : await editSession.commitChange(
          fields.map((column) => ({
            key: limitKey,
            column,
            previous: current?.[column] as VuuEditValue,
            value: template[column],
          })),
        );
    if (result.type === "ERROR_RESULT") {
      throw Error(`${limitKey}: ${result.errorMessage}`);
    }
    onApplied(line, added);
  }
};
