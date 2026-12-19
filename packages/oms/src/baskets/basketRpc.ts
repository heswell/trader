import {
  type BASKET_RPC_NAMES,
  RejectReason,
  RpcName,
  type RpcRequestParams,
  rpcError,
  rpcSuccess,
  validateRpcParams,
} from "@heswell/trading-schemas";
import type { RpcResult } from "@vuu-ui/vuu-protocol-types";
import type { OmsResult } from "../engine/OmsEngine";
import type { OmsService } from "../engine/OmsService";
import type { TradingUser } from "../permissions/access";

export type BasketRpcName = (typeof BASKET_RPC_NAMES)[number];

/** The table an editCell on baskets / basketLines / basketLinePrices writes. */
export type BasketEditTable = "baskets" | "basketLines";

const toRpcResult = (rpcName: BasketRpcName, result: OmsResult<unknown>) =>
  result.ok
    ? rpcSuccess(rpcName, result.value as never)
    : rpcError(result.reason, result.text);

/**
 * Transport-independent basket RPCs (see BASKET_RPC_NAMES), for the
 * trading server's OmsRpcHandler and the engine-local data.
 */
export const handleBasketRpc = (
  oms: OmsService,
  rpcName: BasketRpcName,
  params: unknown,
  user: TradingUser,
): RpcResult => {
  const validated = validateRpcParams(rpcName, params);
  if (!validated.ok) {
    return rpcError(RejectReason.InvalidRequest, validated.errors.join("; "));
  }
  const baskets = oms.baskets;
  try {
    switch (rpcName) {
      case RpcName.CreateBasket:
        return toRpcResult(
          rpcName,
          baskets.create(
            user,
            validated.value as RpcRequestParams<"createBasket">,
          ),
        );
      case RpcName.AddBasketLine:
        return toRpcResult(
          rpcName,
          baskets.addLine(
            user,
            validated.value as RpcRequestParams<"addBasketLine">,
          ),
        );
      case RpcName.SendBasket:
        return toRpcResult(
          rpcName,
          baskets.send(user, validated.value as RpcRequestParams<"sendBasket">),
        );
      case RpcName.RetryBasketLines:
        return toRpcResult(
          rpcName,
          baskets.retry(
            user,
            validated.value as RpcRequestParams<"retryBasketLines">,
          ),
        );
      case RpcName.LeaveOutBasketLines:
        return toRpcResult(
          rpcName,
          baskets.leaveOut(
            user,
            validated.value as RpcRequestParams<"leaveOutBasketLines">,
          ),
        );
      case RpcName.ScaleBasketWeights:
      case RpcName.ResetBasketWeights:
      case RpcName.DeleteBasket:
      case RpcName.CheckBasket:
      case RpcName.CancelBasket: {
        const { basketId } =
          validated.value as RpcRequestParams<"deleteBasket">;
        const result =
          rpcName === RpcName.ScaleBasketWeights
            ? baskets.scaleWeights(user, basketId)
            : rpcName === RpcName.ResetBasketWeights
              ? baskets.resetWeights(user, basketId)
              : rpcName === RpcName.CheckBasket
                ? baskets.check(user, basketId)
                : rpcName === RpcName.CancelBasket
                  ? baskets.cancel(user, basketId)
                  : baskets.delete(user, basketId);
        return toRpcResult(rpcName, result);
      }
    }
  } catch (err) {
    oms.logger.error(`${rpcName} failed`, err);
    return rpcError(RejectReason.InternalError, String(err));
  }
};

/**
 * editCell on a draft basket (baskets) or one of its lines (basketLines, or
 * the basketLinePrices join), checked and applied by BasketService.
 */
export const handleBasketEditCell = (
  oms: OmsService,
  table: BasketEditTable,
  params: { key?: unknown; column?: unknown; data?: unknown },
  user: TradingUser,
): RpcResult => {
  const { key, column, data } = params;
  if (typeof key !== "string" || typeof column !== "string") {
    return rpcError(RejectReason.InvalidRequest, "editCell: key and column");
  }
  const result = oms.baskets.editCell(user, table, key, column, data);
  return result.ok
    ? { type: "SUCCESS_RESULT", data: undefined }
    : rpcError(result.reason, result.text);
};
