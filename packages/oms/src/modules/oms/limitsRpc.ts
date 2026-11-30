import {
  type LIMITS_RPC_NAMES,
  RejectReason,
  RpcName,
  type RpcRequestParams,
  rpcError,
  rpcSuccess,
  validateRpcParams,
} from "@heswell/trading-schemas";
import type { RpcResult } from "@vuu-ui/vuu-protocol-types";
import type { OmsService } from "../../engine/OmsService";
import type { LimitActor, LimitResult } from "../../limits/LimitMonitor";
import type { LimitTemplateRef } from "../../limits/LimitSetup";
import type { TradingUser } from "../../permissions/access";

export type LimitsRpcName = (typeof LIMITS_RPC_NAMES)[number];

const result = <T>(
  r: LimitResult<T>,
  ok: (value: T) => RpcResult,
): RpcResult => (r.ok ? ok(r.value) : rpcError(r.reason, r.text));

/** `templateId:entityId` pairs, comma separated; undefined if one isn't. */
const parseTemplateRefs = (text: string): LimitTemplateRef[] | undefined => {
  const refs = text
    .split(",")
    .map((ref) => ref.trim())
    .filter(Boolean)
    .map((ref) => {
      const [templateId = "", entityId = "", ...rest] = ref.split(":");
      return { templateId, entityId, ok: rest.length === 0 };
    });
  return refs.every((r) => r.ok && r.templateId && r.entityId)
    ? refs.map(({ templateId, entityId }) => ({ templateId, entityId }))
    : undefined;
};

const invoke = (
  oms: OmsService,
  rpcName: LimitsRpcName,
  params: unknown,
  actor: LimitActor,
): RpcResult => {
  const monitor = oms.limitMonitor;
  const breach = (r: LimitResult<{ breachId: string; status: string }>) =>
    result(r, ({ breachId, status }) =>
      rpcSuccess(rpcName as "acknowledgeBreach", { breachId, status }),
    );
  const request = (r: LimitResult<{ requestId: string; status: string }>) =>
    result(r, ({ requestId, status }) =>
      rpcSuccess(rpcName as "approveLimitRequest", { requestId, status }),
    );
  const changeSet = (r: LimitResult<{ changeSetId: string; status: string }>) =>
    result(r, ({ changeSetId, status }) =>
      rpcSuccess(rpcName as "approveLimitChanges", { changeSetId, status }),
    );
  switch (rpcName) {
    case RpcName.AcknowledgeBreach: {
      const p = params as RpcRequestParams<"acknowledgeBreach">;
      return breach(monitor.acknowledge(p.breachId, actor, p.comment));
    }
    case RpcName.EscalateBreach: {
      const p = params as RpcRequestParams<"escalateBreach">;
      return breach(monitor.escalate(p.breachId, actor, p.comment));
    }
    case RpcName.CommentBreach: {
      const p = params as RpcRequestParams<"commentBreach">;
      return breach(monitor.comment(p.breachId, actor, p.comment));
    }
    case RpcName.RequestLimitIncrease:
      return request(
        monitor.requestIncrease(
          params as RpcRequestParams<"requestLimitIncrease">,
          actor,
        ),
      );
    case RpcName.ApproveLimitRequest: {
      const p = params as RpcRequestParams<"approveLimitRequest">;
      return request(monitor.approve(p.requestId, actor, p.comment));
    }
    case RpcName.RejectLimitRequest: {
      const p = params as RpcRequestParams<"rejectLimitRequest">;
      return request(monitor.reject(p.requestId, actor, p.comment));
    }
    case RpcName.WithdrawLimitRequest: {
      const p = params as RpcRequestParams<"withdrawLimitRequest">;
      return request(monitor.withdraw(p.requestId, actor));
    }
    case RpcName.KillSwitch: {
      const r = monitor.kill(params as RpcRequestParams<"killSwitch">, actor);
      return result(r, ({ entityId, active, orderIds }) =>
        rpcSuccess(RpcName.KillSwitch, { entityId, active, orderIds }),
      );
    }
    case RpcName.CheckLimits: {
      const r = oms.checkLimits(
        params as RpcRequestParams<"checkLimits">,
        actor.access,
      );
      return result(r, (value) => rpcSuccess(RpcName.CheckLimits, value));
    }
    case RpcName.SetLimitChangeReason: {
      const p = params as RpcRequestParams<"setLimitChangeReason">;
      const denied = oms.limitSetup.canMake(actor);
      if (denied) return rpcError(RejectReason.PermissionDenied, denied);
      const templates = parseTemplateRefs(p.templates ?? "");
      if (!templates) {
        return rpcError(
          RejectReason.InvalidRequest,
          "templates must be templateId:entityId, comma separated",
        );
      }
      oms.limitSetup.stageReason(actor.user, p.reason, templates);
      return rpcSuccess(RpcName.SetLimitChangeReason, { reason: p.reason });
    }
    case RpcName.ApproveLimitChanges: {
      const p = params as RpcRequestParams<"approveLimitChanges">;
      const keys = p.limitKeys
        ?.split(",")
        .map((k) => k.trim())
        .filter(Boolean);
      return changeSet(
        oms.limitSetup.approve(
          p.changeSetId,
          actor,
          oms.canSeeLimitEntity(actor),
          p.comment,
          keys && keys.length > 0 ? keys : undefined,
        ),
      );
    }
    case RpcName.RejectLimitChanges: {
      const p = params as RpcRequestParams<"rejectLimitChanges">;
      return changeSet(
        oms.limitSetup.reject(
          p.changeSetId,
          actor,
          oms.canSeeLimitEntity(actor),
          p.comment,
        ),
      );
    }
    case RpcName.WithdrawLimitChanges: {
      const p = params as RpcRequestParams<"withdrawLimitChanges">;
      return changeSet(
        oms.limitSetup.withdraw(
          p.changeSetId,
          actor,
          oms.canSeeLimitEntity(actor),
        ),
      );
    }
    case RpcName.CreateLimitTemplate: {
      const p = params as RpcRequestParams<"createLimitTemplate">;
      return result(
        oms.limitTemplates.create(p.name, actor, p.copyOf),
        ({ templateId }) =>
          rpcSuccess(RpcName.CreateLimitTemplate, { templateId }),
      );
    }
    case RpcName.ReleaseKillSwitch: {
      const p = params as RpcRequestParams<"releaseKillSwitch">;
      return result(monitor.release(p.entityId, actor, p.comment), (row) =>
        rpcSuccess(RpcName.ReleaseKillSwitch, {
          entityId: row.entityId,
          active: row.active,
          orderIds: [],
        }),
      );
    }
  }
};

/**
 * Limits RPCs (breaches, temporary increases, kill switch, the pre-trade
 * check): validated, then applied by the OMS LimitMonitor (checkLimits by
 * the OmsService), which checks what the user may see and do.
 */
export const handleLimitsRpc = (
  oms: OmsService,
  rpcName: LimitsRpcName,
  params: unknown,
  user: TradingUser,
): RpcResult => {
  const validated = validateRpcParams(rpcName, params);
  if (!validated.ok) {
    return rpcError(RejectReason.InvalidRequest, validated.errors.join("; "));
  }
  try {
    return invoke(oms, rpcName, validated.value, {
      user: user.name,
      access: oms.accessFor(user),
    });
  } catch (err) {
    oms.logger.error(`${rpcName} failed`, err);
    return rpcError(RejectReason.InternalError, String(err));
  }
};
