import type { OmsService, TradingUser } from "@heswell/oms/engine";
import {
  LIMIT_SETUP_EDITABLE_COLUMNS,
  validateLimitSetupValue,
} from "@heswell/trading-schemas";
import type { EditHooks } from "@heswell/vuu-data-engine-local";
import type { RpcResult } from "@vuu-ui/vuu-protocol-types";

const EDITABLE: readonly string[] = LIMIT_SETUP_EDITABLE_COLUMNS;

type Prepared = Parameters<NonNullable<EditHooks["applySessionSave"]>>[1];

/** A limit session's changes, each with its session row's values. */
export const sessionChanges = ({ sourceTable, changes }: Prepared) =>
  changes.map(({ action, key, row, cellUpdates }) => ({
    action,
    key,
    values: {
      ...Object.fromEntries(
        sourceTable.schema.columns.map(({ name }) => [
          name,
          row[sourceTable.map[name]],
        ]),
      ),
      ...cellUpdates,
    },
  }));

/**
 * Edit-session parity with the server's OmsRpcHandler (packages/oms) on
 * limitSetup: only the setup columns can be edited, and only in a session;
 * locked rows (pending, temporary) refuse edits; saving needs
 * trading-supervisor and a staged reason (setLimitChangeReason), and makes a
 * change set instead of writing the session rows to the source table.
 */
export const limitSetupEditHooks = (omsService: OmsService): EditHooks => {
  const actorOf = (user: unknown) => {
    const u = user as TradingUser;
    return { user: u.name, access: omsService.accessFor(u) };
  };
  return {
    canEditSource: () => false,
    isEditableColumn: (_table, column, ctx) =>
      ctx.sessionTable !== undefined && EDITABLE.includes(column),
    validateCellEdit: ({ column, key, value }) =>
      omsService.limitSetup.lockOf(key) ??
      validateLimitSetupValue(column, value),
    canSaveSession: (prepared, { user }) => {
      const actor = actorOf(user);
      const checked = omsService.limitSetup.prepare(
        sessionChanges(prepared),
        actor,
        omsService.canSeeLimitEntity(actor),
      );
      return checked.ok || `${checked.reason}: ${checked.text}`;
    },
    applySessionSave: (_sessionTable, prepared, { user }): RpcResult => {
      const actor = actorOf(user);
      const saved = omsService.limitSetup.save(
        sessionChanges(prepared),
        actor,
        omsService.canSeeLimitEntity(actor),
      );
      return saved.ok
        ? {
            type: "SUCCESS_RESULT",
            data: { changeSetId: saved.value.changeSetId },
          }
        : {
            type: "ERROR_RESULT",
            errorMessage: `${saved.reason}: ${saved.text}`,
          };
    },
  };
};
