import { TradingRpcError } from "../../data/tradingRpc";

/** A failed RPC or edit as text to show. */
export const limitErrorText = (err: unknown) =>
  err instanceof TradingRpcError
    ? err.text || err.message
    : err instanceof Error
      ? err.message
      : String(err);
