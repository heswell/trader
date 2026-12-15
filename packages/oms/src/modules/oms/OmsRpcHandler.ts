import {
  type CanSaveSessionResult,
  type CellEdit,
  CreateSessionTableRpcHandler,
  type DataTable,
  InMemSessionDataTable,
  type PreparedSessionSave,
  type RequestContext,
  type RpcParams,
  type SessionSaveResult,
  type TableContainer,
  type Viewport,
} from "@heswell/vuu-server";
import {
  BASKET_EDITABLE_COLUMNS,
  BASKET_LINE_EDITABLE_COLUMNS,
  BASKET_RPC_NAMES,
  basketLinePrices,
  basketLines,
  baskets,
  CLIENT_ADMIN_RPC_NAMES,
  LIMIT_SETUP_EDITABLE_COLUMNS,
  LIMIT_TEMPLATE_EDITABLE_COLUMNS,
  LIMIT_TREE_NOT_SAVED,
  LIMITS_RPC_NAMES,
  limitSetup,
  limitOwnValuesBelow,
  limitKeyOf,
  limitTemplateLimits,
  limitTree,
  type LimitTreeRow,
  limitTreeMetricOf,
  OMS_RPC_NAMES,
  ORDER_ENTRY_EDITABLE_COLUMNS,
  ORDER_ENTRY_RPC_NAMES,
  orderEntry,
  orderEntryPrices,
  PARENT_ORDER_PROGRESS_COLUMNS,
  parentOrders,
  RejectReason,
  resolveLimitTree,
  RpcName,
  validateAmend,
  validateLimitSetupValue,
  validateLimitTreeValue,
} from "@heswell/trading-schemas";
import type { RpcResult } from "@vuu-ui/vuu-protocol-types";
import type { OmsService } from "../../engine/OmsService";
import type { SessionChange } from "../../limits/LimitSetup";
import type { TradingUser } from "../../permissions/access";
import { handleClientAdminRpc } from "./clientAdminRpc";
import { handleLimitsRpc } from "./limitsRpc";
import { handleOrderEntryRpc } from "../../entry/orderEntryRpc";
import { type BasketEditTable, handleBasketRpc } from "../../baskets/basketRpc";
import { handleOmsRpc } from "./omsRpc";

export { handleOmsRpc, type OmsRpcName } from "./omsRpc";

const EDITABLE_COLUMNS = ["quantity", "price", "stopPrice"] as const;
const SESSION_RPCS = new Set(["beginEditSession", "createSessionTable"]);

const error = (errorMessage: string): RpcResult => ({
  type: "ERROR_RESULT",
  errorMessage,
});

/**
 * The table's name, or its source table's for a session table. A
 * createSessionTable session has its blueprint's name (`edit-limitSetup`),
 * a beginEditSession one its source table's.
 */
const sourceName = (table: DataTable) =>
  (table instanceof InMemSessionDataTable ? table.sourceTable : table).tableDef
    .name;

const isParentOrders = (table: DataTable) =>
  sourceName(table) === parentOrders.name;

const isLimitSetup = (table: DataTable) =>
  sourceName(table) === limitSetup.name;

const isTemplateLimits = (table: DataTable) =>
  sourceName(table) === limitTemplateLimits.name;

const isLimitTree = (table: DataTable) => sourceName(table) === limitTree.name;

const SESSION_TABLES =
  "only parentOrders, limitSetup, limitTree and limitTemplateLimits support edit sessions";

/** vuu's inherited-value-cell: the rows below that set their own value. */
const OWN_VALUES_BELOW = "getOwnValuesBelow";
/** Requests that can change the values a limitTree session inherits. */
const TREE_CHANGES = new Set(["addRow", "editCell", "undoRowChange"]);

/** A table row (an array by columnMap) as column -> value. */
const rowValues = (table: DataTable, row: readonly unknown[]) =>
  Object.fromEntries(
    Object.entries(table.columnMap).map(([column, i]) => [column, row[i]]),
  );

/** orderEntry, or the orderEntryPrices join the ticket edits through. */
const isOrderEntry = (table: DataTable) =>
  table.tableDef.name === orderEntryPrices.name ||
  table.tableDef.name === orderEntry.name;

/**
 * baskets, or basketLines / the basketLinePrices join the weights grid edits
 * through: the table BasketService writes. Undefined for any other table.
 */
const basketTableOf = (table: DataTable): BasketEditTable | undefined => {
  const name = table.tableDef.name;
  if (name === baskets.name) return "baskets";
  if (name === basketLines.name || name === basketLinePrices.name) {
    return "basketLines";
  }
  return undefined;
};

/**
 * Vuu RPC handler for every OMS table (and positionPrices): the order RPCs
 * plus an edit session on parentOrders, where saving the session turns
 * edited quantity / price / stopPrice into amendOrder and deleted rows into cancelOrder
 * (see README "Blotter inline edit").
 *
 * vuu-server's edit RPCs are secure by default: edits only reach a session
 * table owned by the caller, rows hidden by the permission filter cannot be
 * edited, deleted or copied, and a save fails with "stale update" when a
 * source row changed after it was copied into the session. This class only
 * adds the OMS rules: sessions on parentOrders only, no addRow, quantity and
 * price editable, order validation, trading-execute to save.
 *
 * Stale check: every parentOrders column is compared (the vuu-server
 * default) except PARENT_ORDER_PROGRESS_COLUMNS. The other columns only
 * change on an order event (ack, fill, replace, cancel, reject), and every
 * such event changes what an amend is based on (a fill moves cumQty /
 * leavesQty, another amend bumps version). targetQty ticks with an algo's
 * schedule on the algo timer, so it would make every algo amend stale.
 */
export class OmsRpcHandler extends CreateSessionTableRpcHandler {
  constructor(
    tableContainer: TableContainer,
    readonly oms: OmsService,
  ) {
    super(tableContainer);
    for (const rpcName of OMS_RPC_NAMES) {
      this.registerRpc(rpcName, ({ namedParams, ctx }) =>
        handleOmsRpc(oms, rpcName, namedParams, ctx.user),
      );
    }
    for (const rpcName of ORDER_ENTRY_RPC_NAMES) {
      this.registerRpc(rpcName, ({ namedParams, ctx }) =>
        handleOrderEntryRpc(oms, rpcName, namedParams, ctx.user),
      );
    }
    for (const rpcName of BASKET_RPC_NAMES) {
      this.registerRpc(rpcName, ({ namedParams, ctx }) =>
        handleBasketRpc(oms, rpcName, namedParams, ctx.user),
      );
    }
    for (const rpcName of LIMITS_RPC_NAMES) {
      this.registerRpc(rpcName, ({ namedParams, ctx }) =>
        handleLimitsRpc(oms, rpcName, namedParams, ctx.user),
      );
    }
    for (const rpcName of CLIENT_ADMIN_RPC_NAMES) {
      this.registerRpc(rpcName, ({ namedParams, ctx }) =>
        handleClientAdminRpc(oms, rpcName, namedParams, ctx.user),
      );
    }
  }

  protected getStaleColumns(
    ...args: Parameters<CreateSessionTableRpcHandler["getStaleColumns"]>
  ) {
    return super
      .getStaleColumns(...args)
      .filter((name) => !PARENT_ORDER_PROGRESS_COLUMNS.includes(name));
  }

  processRpcRequest(
    rpcName: string,
    params: RpcParams,
  ): RpcResult | Promise<RpcResult> {
    const table = params.viewport.dataTable;
    if (
      SESSION_RPCS.has(rpcName) &&
      !isParentOrders(table) &&
      !isLimitSetup(table) &&
      !isLimitTree(table) &&
      !isTemplateLimits(table)
    ) {
      return error(`${rpcName}: ${SESSION_TABLES}`);
    }
    if (
      rpcName === "addRow" &&
      !isLimitSetup(table) &&
      !isLimitTree(table) &&
      !isTemplateLimits(table)
    ) {
      return error("addRow: use createOrder to enter orders");
    }
    if (rpcName === OWN_VALUES_BELOW && isLimitTree(table)) {
      // a session has only the rows its user can see
      if (!(table instanceof InMemSessionDataTable)) {
        return error(`${rpcName}: needs an edit session`);
      }
      const { key, column } = params.namedParams;
      const data = limitOwnValuesBelow(
        tableRows(table),
        String(key),
        String(column),
      );
      return { type: "SUCCESS_RESULT", data };
    }
    const result = super.processRpcRequest(rpcName, params);
    if (
      !TREE_CHANGES.has(rpcName) ||
      !isLimitTree(table) ||
      !(table instanceof InMemSessionDataTable)
    ) {
      return result;
    }
    if (result instanceof Promise) {
      return result.finally(() => resolveTreeSession(table));
    }
    resolveTreeSession(table);
    return result;
  }

  /**
   * Order ticket rows are edited directly (no session), through the
   * orderEntryPrices join: the edit is written to orderEntry by
   * OrderEntryService (applyCellEdit), as vuu-websocket's basket
   * constituent join does. Basket drafts likewise, by BasketService.
   */
  protected canEditSource(viewport: Viewport) {
    return (
      isOrderEntry(viewport.dataTable) ||
      basketTableOf(viewport.dataTable) !== undefined
    );
  }

  protected isEditableColumn(table: DataTable, column: string) {
    const basketTable = basketTableOf(table);
    if (basketTable) {
      const editable: readonly string[] =
        basketTable === "baskets"
          ? BASKET_EDITABLE_COLUMNS
          : BASKET_LINE_EDITABLE_COLUMNS;
      return editable.includes(column);
    }
    if (isOrderEntry(table)) {
      return (ORDER_ENTRY_EDITABLE_COLUMNS as readonly string[]).includes(
        column,
      );
    }
    if (!(table instanceof InMemSessionDataTable)) return false;
    if (isLimitSetup(table)) {
      return (LIMIT_SETUP_EDITABLE_COLUMNS as readonly string[]).includes(
        column,
      );
    }
    if (isLimitTree(table)) return limitTreeMetricOf(column) !== undefined;
    if (isTemplateLimits(table)) {
      return (LIMIT_TEMPLATE_EDITABLE_COLUMNS as readonly string[]).includes(
        column,
      );
    }
    return (
      isParentOrders(table) &&
      (EDITABLE_COLUMNS as readonly string[]).includes(column)
    );
  }

  protected applyCellEdit(edit: CellEdit) {
    const basketTable = basketTableOf(edit.table);
    if (basketTable) {
      const result = this.oms.baskets.editCell(
        edit.ctx.user as TradingUser,
        basketTable,
        edit.key,
        edit.column,
        edit.value,
      );
      if (!result.ok) throw Error(`${result.reason}: ${result.text}`);
      return;
    }
    if (!isOrderEntry(edit.table)) return super.applyCellEdit(edit);
    const result = this.oms.orderEntry.editCell(
      edit.ctx.user as TradingUser,
      edit.key,
      edit.column,
      edit.value,
    );
    if (!result.ok) throw Error(`${result.reason}: ${result.text}`);
  }

  /** The amendOrder validation (lot size, tick, filled quantity, market price). */
  protected validateCellEdit({ column, ctx, key, table, value }: CellEdit) {
    const basketTable = basketTableOf(table);
    if (basketTable) {
      return this.oms.baskets.checkEdit(
        ctx.user as TradingUser,
        basketTable,
        key,
        column,
        value,
      );
    }
    if (isOrderEntry(table)) {
      return this.oms.orderEntry.checkEdit(
        ctx.user as TradingUser,
        key,
        column,
        value,
      );
    }
    if (isLimitSetup(table)) {
      return (
        this.oms.limitSetup.lockOf(key) ??
        validateLimitSetupValue(column, value)
      );
    }
    if (isLimitTree(table)) {
      const row = treeRow(table, key);
      const metric = limitTreeMetricOf(column)?.metric ?? "";
      const limitKey = limitKeyOf(
        String(row.entityId),
        metric,
        String(row.ric),
      );
      return (
        this.oms.limitSetup.lockOf(limitKey) ??
        validateLimitTreeValue(row, column, value)
      );
    }
    if (isTemplateLimits(table)) {
      return validateLimitSetupValue(column, value);
    }
    const order = this.oms.engine.getOrder(key);
    const instrument = order && this.oms.gateway.getInstrument(order.ric);
    if (!order || !instrument) return undefined;
    const invalid = validateAmend({ [column]: value }, instrument, {
      ordType: order.ordType,
      cumQty: order.state.cumQty,
      side: order.side,
      price: order.state.price,
      stopPrice: order.stopPrice,
    });
    return invalid ? `${invalid.reason}: ${invalid.text}` : undefined;
  }

  protected canSaveSession(
    _viewport: Viewport,
    prepared: PreparedSessionSave,
    ctx: RequestContext,
  ): CanSaveSessionResult {
    const user = ctx.user as TradingUser;
    if (isLimitTree(prepared.sourceTable)) return LIMIT_TREE_NOT_SAVED;
    if (isLimitSetup(prepared.sourceTable)) {
      const actor = { user: user.name, access: this.oms.accessFor(user) };
      const checked = this.oms.limitSetup.prepare(
        sessionChanges(prepared),
        actor,
        this.oms.canSeeLimitEntity(actor),
      );
      return checked.ok ? true : `${checked.reason}: ${checked.text}`;
    }
    if (isTemplateLimits(prepared.sourceTable)) {
      const checked = this.oms.limitTemplates.prepare(
        sessionChanges(prepared),
        { user: user.name, access: this.oms.accessFor(user) },
      );
      return checked.ok ? true : `${checked.reason}: ${checked.text}`;
    }
    if (!isParentOrders(prepared.sourceTable)) {
      return `endEditSession: ${SESSION_TABLES}`;
    }
    if (!this.oms.accessFor(user).canExecute) {
      return `${RejectReason.PermissionDenied}: ${user.name} may not trade`;
    }
    return true;
  }

  /**
   * Save = amend / cancel through the OMS. The source rows are only changed
   * by the resulting execution reports. Any OMS reject fails the save, so
   * the session stays open (requests that were accepted are not undone).
   */
  protected applySessionSave(
    sessionTable: InMemSessionDataTable,
    prepared: PreparedSessionSave,
    ctx?: RequestContext,
  ): SessionSaveResult {
    const user = ctx?.user as TradingUser | undefined;
    if (!user) return error("endEditSession: save not authorised");
    if (isLimitSetup(prepared.sourceTable)) {
      const actor = { user: user.name, access: this.oms.accessFor(user) };
      const saved = this.oms.limitSetup.save(
        sessionChanges(prepared),
        actor,
        this.oms.canSeeLimitEntity(actor),
      );
      if (!saved.ok) return error(`${saved.reason}: ${saved.text}`);
      this.tableContainer.removeSessionTable(sessionTable.name);
      return {
        type: "SUCCESS_RESULT",
        data: { changeSetId: saved.value.changeSetId },
      };
    }
    if (isTemplateLimits(prepared.sourceTable)) {
      const saved = this.oms.limitTemplates.save(sessionChanges(prepared), {
        user: user.name,
        access: this.oms.accessFor(user),
      });
      if (!saved.ok) return error(`${saved.reason}: ${saved.text}`);
      this.tableContainer.removeSessionTable(sessionTable.name);
      return {
        type: "SUCCESS_RESULT",
        data: { templateIds: saved.value.map((t) => t.templateId) },
      };
    }
    const errors: string[] = [];
    const results: { orderId: string; action: string; status?: string }[] = [];
    for (const { action, key, cellUpdates } of prepared.changes) {
      const isCancel = action === "deleteRow";
      const rpcName = isCancel ? RpcName.CancelOrder : RpcName.AmendOrder;
      const params: Record<string, unknown> = { orderId: key };
      if (!isCancel) {
        for (const column of EDITABLE_COLUMNS) {
          if (column in cellUpdates) params[column] = cellUpdates[column];
        }
        if (Object.keys(params).length === 1) continue;
      }
      const result = handleOmsRpc(this.oms, rpcName, params, user);
      if (result.type === "ERROR_RESULT") {
        errors.push(`${key}: ${result.errorMessage}`);
      } else {
        const data = (result as { data?: { status?: string } }).data;
        results.push({ orderId: key, action: rpcName, status: data?.status });
      }
    }
    if (errors.length > 0) return error(errors.join("; "));
    this.tableContainer.removeSessionTable(sessionTable.name);
    return { type: "SUCCESS_RESULT", data: { results } };
  }
}

const treeRow = (table: DataTable, key: string): LimitTreeRow =>
  rowValues(table, table.getRowAtKey(key));

const tableRows = (table: DataTable): LimitTreeRow[] =>
  table.rows.map((row) => rowValues(table, row));

/**
 * Bring the inherited values of a limitTree session up to date. Rows are
 * updated without naming a column, so they don't count as edited.
 */
const resolveTreeSession = (table: InMemSessionDataTable) => {
  for (const [nodeId, values] of resolveLimitTree(tableRows(table))) {
    const index = table.rowIndexAtKey(nodeId);
    const row = table.rows[index].slice();
    for (const [column, value] of Object.entries(values)) {
      row[table.columnMap[column]] = value as (typeof row)[number];
    }
    table.update(index, row);
  }
};

/**
 * A limit session's changes, each with its session row's values. An
 * edited row comes with a blank action and its edits in cellUpdates.
 */
const sessionChanges = (prepared: PreparedSessionSave): SessionChange[] =>
  prepared.changes.flatMap(({ action: a, key, row, cellUpdates }) => {
    const action =
      a || (Object.keys(cellUpdates).length > 0 ? "editCell" : undefined);
    return action
      ? [
          {
            action,
            key,
            values: { ...rowValues(prepared.sourceTable, row), ...cellUpdates },
          },
        ]
      : [];
  });
