import type { OmsService } from "@heswell/oms/engine";
import {
  LIMIT_TREE_NOT_SAVED,
  limitKeyOf,
  limitOwnValuesBelow,
  type LimitTreeRow,
  limitTreeMetricOf,
  resolveLimitTree,
  validateLimitTreeValue,
} from "@heswell/trading-schemas";
import type { EditHooks, Table } from "@heswell/vuu-data-engine-local";

type TableRow = Table["data"][number];

const rowValues = (table: Table, row: TableRow): LimitTreeRow =>
  Object.fromEntries(
    table.schema.columns.map(({ name }) => [name, row[table.map[name]]]),
  );

const tableRows = (table: Table) =>
  table.data.map((row) => rowValues(table, row));

/**
 * Bring the inherited values of a limitTree session up to date, as
 * OmsRpcHandler does after each change.
 */
export const resolveTreeSession = (table: Table) => {
  for (const [nodeId, values] of resolveLimitTree(tableRows(table))) {
    for (const [column, value] of Object.entries(values)) {
      table.update(nodeId, column, value as never);
    }
  }
};

/** vuu's getOwnValuesBelow: the rows below that set their own value. */
export const treeOwnValuesBelow = (
  table: Table,
  { key, column }: { key?: unknown; column?: unknown },
) => limitOwnValuesBelow(tableRows(table), String(key), String(column));

/**
 * Edit-session parity with OmsRpcHandler on limitTree: only the limits can
 * be edited (null clears one), locked ones refuse edits, and a session is
 * never saved (its changes are made in a limitSetup session).
 */
export const limitTreeEditHooks = (omsService: OmsService): EditHooks => ({
  canEditSource: () => false,
  isEditableColumn: (_table, column, ctx) =>
    ctx.sessionTable !== undefined && limitTreeMetricOf(column) !== undefined,
  validateCellEdit: ({ column, row, table, value }) => {
    const values = rowValues(table, row);
    const limitKey = limitKeyOf(
      String(values.entityId),
      limitTreeMetricOf(column)?.metric ?? "",
      String(values.ric),
    );
    return (
      omsService.limitSetup.lockOf(limitKey) ??
      validateLimitTreeValue(values, column, value)
    );
  },
  canSaveSession: () => LIMIT_TREE_NOT_SAVED,
});
