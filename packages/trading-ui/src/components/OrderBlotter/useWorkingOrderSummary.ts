import { useOptionalAuthenticatedUser } from "@vuu-ui/core";
import { useMemo } from "react";
import { useDataSourceRows } from "../../data/useDataSourceRows";
import { useTradingDataSource } from "../../data/useTradingDataSource";
import { filterString } from "../../utils/filters";
import { WORKING_STATUSES } from "../../utils/orderStatus";

export interface WorkingOrderSummary {
  /** Working parent orders the server's cancelAll would cancel. */
  count: number;
  /** Per-RIC counts, most orders first, then by RIC. */
  byRic: readonly { ric: string; count: number }[];
  /** Of those, placed by another trader (only with an account). */
  others: number;
  loaded: boolean;
}

/** The request cancelAll is sent with. */
export interface WorkingOrderScope {
  ric?: string;
  /** Everyone's orders on this account. Without it, the user's own. */
  account?: string;
}

const MAX_ROWS = 2_000;

/**
 * The filter cancelAll applies server side: live orders of the account when
 * there is one (whoever placed them), else of this trader.
 */
export const workingOrderSummaryFilter = (
  trader?: string,
  { account, ric }: WorkingOrderScope = {},
) =>
  [
    `status in [${WORKING_STATUSES.map((s) => `"${s}"`).join(", ")}]`,
    account
      ? `account = ${filterString(account)}`
      : trader
        ? `trader = ${filterString(trader)}`
        : "",
    ric ? `ric = ${filterString(ric)}` : "",
  ]
    .filter(Boolean)
    .join(" and ");

/**
 * What "Cancel all" would cancel: the current user's working parent orders
 * (every instrument and status tab, not only the blotter's rows), counted
 * per RIC, or the orders in `scope`. Informative only - the server decides when the request lands.
 */
export const useWorkingOrderSummary = (
  scope: WorkingOrderScope & { enabled?: boolean } = {},
): WorkingOrderSummary => {
  const { enabled = true } = scope;
  const trader = useOptionalAuthenticatedUser()?.userName;
  const filter = workingOrderSummaryFilter(trader, scope);
  const dataSource = useTradingDataSource("parentOrders", {
    columns: ["orderId", "ric", "status", "trader"],
  });
  const { rows, size, loaded } = useDataSourceRows(dataSource, {
    enabled,
    filter,
    rowCount: MAX_ROWS,
  });
  const byRic = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of rows) {
      const ric = String(row.ric);
      counts.set(ric, (counts.get(ric) ?? 0) + 1);
    }
    return [...counts]
      .map(([ric, count]) => ({ ric, count }))
      .sort((a, b) => b.count - a.count || a.ric.localeCompare(b.ric));
  }, [rows]);
  const others = useMemo(
    () => (trader ? rows.filter((row) => row.trader !== trader).length : 0),
    [rows, trader],
  );
  return { others, count: Math.max(size, rows.length), byRic, loaded };
};
