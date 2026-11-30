import type { OmsService, TradingUser } from "@heswell/oms/engine";
import {
  LIMIT_TEMPLATE_EDITABLE_COLUMNS,
  validateLimitSetupValue,
} from "@heswell/trading-schemas";
import type { EditHooks } from "@heswell/vuu-data-engine-local";
import type { RpcResult } from "@vuu-ui/vuu-protocol-types";
import { sessionChanges } from "./limitSetupEditHooks";

const EDITABLE: readonly string[] = LIMIT_TEMPLATE_EDITABLE_COLUMNS;

/**
 * Edit-session parity with the server's OmsRpcHandler (packages/oms) on
 * limitTemplateLimits: edited only in a session, which a supervisor saves
 * straight to the templates (no approval: it changes no account's limits).
 */
export const limitTemplateEditHooks = (omsService: OmsService): EditHooks => {
  const actorOf = (user: unknown) => {
    const u = user as TradingUser;
    return { user: u.name, access: omsService.accessFor(u) };
  };
  return {
    canEditSource: () => false,
    isEditableColumn: (_table, column, ctx) =>
      ctx.sessionTable !== undefined && EDITABLE.includes(column),
    validateCellEdit: ({ column, value }) =>
      validateLimitSetupValue(column, value),
    canSaveSession: (prepared, { user }) => {
      const checked = omsService.limitTemplates.prepare(
        sessionChanges(prepared),
        actorOf(user),
      );
      return checked.ok || `${checked.reason}: ${checked.text}`;
    },
    applySessionSave: (_sessionTable, prepared, { user }): RpcResult => {
      const saved = omsService.limitTemplates.save(
        sessionChanges(prepared),
        actorOf(user),
      );
      return saved.ok
        ? {
            type: "SUCCESS_RESULT",
            data: { templateIds: saved.value.map((t) => t.templateId) },
          }
        : {
            type: "ERROR_RESULT",
            errorMessage: `${saved.reason}: ${saved.text}`,
          };
    },
  };
};
