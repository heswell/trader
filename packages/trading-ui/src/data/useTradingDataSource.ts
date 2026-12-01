import type { TradingSchemaName } from "@heswell/trading-schemas";
import { useData } from "@vuu-ui/core";
import type {
  DataSource,
  DataSourceConstructorProps,
} from "@vuu-ui/vuu-data-types";
import { useEffect, useMemo, useRef } from "react";
import { tradingColumnNames, tradingVuuTable } from "./tradingTables";

export type TradingDataSourceOptions = Omit<
  DataSourceConstructorProps,
  "table"
>;

/**
 * engine-local 5.0.0's VuuDataSource ignores the `tree` option, so its rows
 * would be flat: set it on the config instead. Remove once engine-local
 * passes it on.
 */
const withTree = (
  dataSource: DataSource,
  tree: TradingDataSourceOptions["tree"],
) => {
  if (tree && !dataSource.config.tree) {
    dataSource.config = { ...dataSource.config, tree };
  }
  return dataSource;
};

/**
 * A DataSource for a trading table from the nearest data provider (local
 * test data, remote server or portal host - see TradingDataProvider).
 *
 * `options` (columns, sort, filterSpec, groupBy, aggregations, ...) are
 * initial config only: the data source is created once per table/provider.
 * Change config afterwards through the DataSource (`ds.sort = ...`) or let
 * a vuu Table drive it. Columns default to every column of the schema.
 * The data source is unsubscribed (a tick) after unmount.
 */
export const useTradingDataSource = (
  table: TradingSchemaName,
  options: TradingDataSourceOptions = {},
): DataSource => {
  const { VuuDataSource } = useData();
  // biome-ignore lint/correctness/useExhaustiveDependencies: options are initial config only
  const dataSource = useMemo(
    () =>
      withTree(
        new VuuDataSource({
          columns: tradingColumnNames(table),
          ...options,
          table: tradingVuuTable(table),
        }),
        options.tree,
      ),
    [VuuDataSource, table],
  );
  // Unsubscribe a tick after unmount, so StrictMode's simulated unmount and
  // remount keeps the subscription: engine-local drops a viewport's
  // subscription on unsubscribe and does not register it again on
  // resubscribe, so its viewport RPCs (createSessionTable) would fail.
  const pendingUnsubscribe = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    clearTimeout(pendingUnsubscribe.current);
    return () => {
      pendingUnsubscribe.current = setTimeout(() => dataSource.unsubscribe());
    };
  }, [dataSource]);
  return dataSource;
};
