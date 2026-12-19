import type {
  RpcName,
  RpcRequestParams,
  RpcResponseData,
} from "@heswell/trading-schemas";
import type { DataSource } from "@vuu-ui/vuu-data-types";
import type { VuuRowDataItemType } from "@vuu-ui/vuu-protocol-types";
import { useCallback, useMemo, useState } from "react";
import { useTradingConnectionStatus } from "../../connection/useTradingConnectionStatus";
import {
  sendTradingRpc,
  TradingRpcError,
  withRpcTimeout,
} from "../../data/tradingRpc";
import { useTradingRows } from "../../data/useTradingRows";
import {
  BASKET_COLUMNS,
  BASKET_LINE_COLUMNS,
  type Basket,
  type BasketLine,
  toBasket,
  toBasketLine,
} from "./basketModel";

/**
 * The baskets the user can see: their own drafts, and sent baskets on
 * accounts they can see. `dataSource` carries the basket RPCs.
 */
export const useBaskets = () => {
  const { rows, dataSource } = useTradingRows("baskets", {
    columns: BASKET_COLUMNS,
    rowCount: 500,
  });
  const baskets = useMemo(() => rows.map(toBasket), [rows]);
  return { baskets, dataSource };
};

/**
 * One basket's lines with their prices (basketLinePrices). Edits on this
 * data source write the basket's lines.
 */
export const useBasketLines = (basketId: string | undefined) => {
  const { rows, dataSource } = useTradingRows("basketLinePrices", {
    columns: BASKET_LINE_COLUMNS,
    filter: `basketId = "${basketId ?? ""}"`,
    rowCount: 500,
    enabled: basketId !== undefined,
  });
  const lines = useMemo(
    () => (basketId === undefined ? [] : rows.map(toBasketLine)),
    [basketId, rows],
  );
  return { lines, dataSource };
};

export interface BasketDefinitionRow {
  basketId: string;
  name: string;
  currency: string;
  constituentCount: number;
  weightSource: string;
}

/** The built-in indices first, in this order; others after, by name. */
const BUILT_IN = ["UK100", "US100", "HK80"];
const order = (id: string) => {
  const index = BUILT_IN.indexOf(id);
  return index < 0 ? BUILT_IN.length : index;
};

/** The index definitions a basket can start from (EXCHANGE basketDefinitions). */
export const useBasketDefinitions = (enabled = true) => {
  const { rows } = useTradingRows("basketDefinitions", {
    columns: [
      "basketId",
      "name",
      "currency",
      "constituentCount",
      "weightSource",
    ],
    rowCount: 50,
    enabled,
  });
  return useMemo<BasketDefinitionRow[]>(
    () =>
      rows
        .map((r) => ({
          basketId: String(r.basketId ?? ""),
          name: String(r.name ?? ""),
          currency: String(r.currency ?? ""),
          constituentCount: Number(r.constituentCount ?? 0),
          weightSource: String(r.weightSource ?? ""),
        }))
        .sort(
          (a, b) =>
            order(a.basketId) - order(b.basketId) ||
            a.name.localeCompare(b.name),
        ),
    [rows],
  );
};

const errorText = (err: unknown) =>
  err instanceof TradingRpcError ? err.text || err.message : String(err);

/** Vuu's built-in cell edit RPC (not one of the trading contracts). */
const EDIT_CELL = "editCell" as RpcName;

interface EditResult {
  type?: string;
  errorMessage?: string;
}

/**
 * Basket RPCs and cell edits, keeping the last error for the page to show.
 * `rpc` sends through the baskets data source; `edit` writes one cell of a
 * basket (table "baskets") or a line (on the lines' data source).
 */
export const useBasketActions = (
  basketSource: DataSource,
  lineSource?: DataSource,
) => {
  const { state: connectionState } = useTradingConnectionStatus();
  const [error, setError] = useState("");

  const rpc = useCallback(
    async <N extends RpcName>(
      rpcName: N,
      params: RpcRequestParams<N>,
    ): Promise<RpcResponseData<N> | undefined> => {
      try {
        const data = await sendTradingRpc(basketSource, rpcName, params, {
          connectionState,
        });
        setError("");
        return data;
      } catch (err) {
        setError(errorText(err));
        return undefined;
      }
    },
    [basketSource, connectionState],
  );

  const edit = useCallback(
    async (
      table: "baskets" | "lines",
      key: string,
      column: string,
      value: VuuRowDataItemType,
    ): Promise<boolean> => {
      const source = table === "baskets" ? basketSource : lineSource;
      if (!source?.editCell) {
        setError("Editing is not available");
        return false;
      }
      if (connectionState !== "connected") {
        setError(`Not connected to the server (${connectionState})`);
        return false;
      }
      try {
        const result = (await withRpcTimeout(
          Promise.resolve(source.editCell(key, column, value)),
          EDIT_CELL,
        )) as EditResult | undefined;
        if (result?.type === "ERROR_RESULT") {
          throw new TradingRpcError(
            EDIT_CELL,
            result.errorMessage ?? "INTERNAL_ERROR: edit refused",
          );
        }
        setError("");
        return true;
      } catch (err) {
        setError(errorText(err));
        return false;
      }
    },
    [basketSource, connectionState, lineSource],
  );

  return { rpc, edit, error, setError };
};

export type BasketActions = ReturnType<typeof useBasketActions>;

/** The basket with `basketId`, if the user can see it. */
export const findBasket = (
  baskets: readonly Basket[],
  basketId: string | undefined,
) =>
  basketId === undefined
    ? undefined
    : baskets.find((b) => b.basketId === basketId);

export type { Basket, BasketLine };
