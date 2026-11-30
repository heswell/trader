import type { DataSource } from "@vuu-ui/vuu-data-types";
import type { VuuRowDataItemType } from "@vuu-ui/vuu-protocol-types";

const patched = new WeakSet<DataSource>();

const isSuccess = (
  result: unknown,
): result is { type: "SUCCESS_RESULT"; data?: { key?: unknown } } =>
  typeof result === "object" &&
  result !== null &&
  (result as { type?: unknown }).type === "SUCCESS_RESULT";

/**
 * vuu's EditSession only tracks an added row (New tag, Undo, the change
 * count) when addRow answers with its key. vuu-server does
 * (`{ key }`); vuu-data-engine-local 5.0.0 answers `data: undefined`. Makes
 * the session data sources of `dataSource` answer the key of the row they
 * added, taken from its key column, when the engine leaves it out. Remove
 * once engine-local returns the key.
 */
export const withSessionAddRowKey = (dataSource: DataSource) => {
  const create = dataSource.createSessionDataSource?.bind(dataSource);
  if (!create || patched.has(dataSource)) return dataSource;
  patched.add(dataSource);
  dataSource.createSessionDataSource = async (...args) => {
    const session = await create(...args);
    const addRow = session?.addRow?.bind(session);
    if (session && addRow) {
      session.addRow = async (
        rowData: Record<string, VuuRowDataItemType> = {},
      ) => {
        const result = await addRow(rowData);
        if (!isSuccess(result) || result.data?.key != null) return result;
        const keyColumn = session.tableSchema?.key;
        const key = keyColumn ? rowData[keyColumn] : undefined;
        return key == null
          ? result
          : { ...result, data: { ...result.data, key: String(key) } };
      };
    }
    return session;
  };
  return dataSource;
};
