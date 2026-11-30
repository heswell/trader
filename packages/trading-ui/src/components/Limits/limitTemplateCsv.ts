import {
  LIMIT_METRIC_INFO,
  LIMIT_PERIODS,
  limitTemplateIdOf,
  limitTemplateLimitKeyOf,
  validateLimitSetupValue,
} from "@heswell/trading-schemas";
import type { DataSource, TableSchema } from "@vuu-ui/vuu-data-types";
import type { VuuRowDataItemType } from "@vuu-ui/vuu-protocol-types";
import type { CsvUploadProps } from "@vuu-ui/vuu-table-extras";
import { tradingVuuTable } from "../../data/tradingTables";
import { rowsToCsv } from "../../utils/csv";

type Row = Record<string, VuuRowDataItemType>;

/** The columns of a limit template CSV file, exported and imported. */
export const LIMIT_TEMPLATE_CSV_COLUMNS = Object.freeze([
  "template",
  "metric",
  "period",
  "warnPct",
  "soft",
  "hardPct",
] as const);

/** Template limits as CSV, with plain values so the file can be imported. */
export const limitTemplatesToCsv = (
  limits: readonly Record<string, unknown>[],
) =>
  rowsToCsv(
    LIMIT_TEMPLATE_CSV_COLUMNS.map((name) => ({ name })),
    limits,
  );

/**
 * The schema an import file is checked against. A row's key comes from its
 * template and metric (withTemplateImportKeys), so the file has no key
 * column: vuu doesn't ask for one when the key is vuuRowNum.
 */
export const limitTemplateImportSchema = (): TableSchema => ({
  table: tradingVuuTable("limitTemplateLimits"),
  key: "vuuRowNum",
  columns: [
    { name: "vuuRowNum", serverDataType: "int" },
    { name: "template", serverDataType: "string", required: true },
    { name: "metric", serverDataType: "string", required: true },
    { name: "period", serverDataType: "string" },
    { name: "warnPct", serverDataType: "double" },
    { name: "soft", serverDataType: "double", required: true },
    { name: "hardPct", serverDataType: "double" },
  ],
});

/** Checks each value of an import file; a string is the row's error. */
export const limitTemplateImportValidators = (
  existingKeys: ReadonlySet<string>,
): NonNullable<CsvUploadProps["validators"]> => {
  const value = (raw: string, column: string) =>
    validateLimitSetupValue(column, Number(raw)) ?? true;
  return {
    template: (raw) =>
      limitTemplateIdOf(raw) !== "" || `'${raw}' is not a template name`,
    metric: (raw, _column, row) => {
      if (!Object.hasOwn(LIMIT_METRIC_INFO, raw)) {
        return `'${raw}' is not one of ${Object.keys(LIMIT_METRIC_INFO).join(", ")}`;
      }
      const name = row.template ?? "";
      return existingKeys.has(
        limitTemplateLimitKeyOf(limitTemplateIdOf(name), raw),
      )
        ? `${name} already has this limit; edit it in the template`
        : true;
    },
    period: (raw) =>
      (LIMIT_PERIODS as readonly string[]).includes(raw) ||
      `'${raw}' is not one of ${LIMIT_PERIODS.join(", ")}`,
    warnPct: value,
    soft: value,
    hardPct: value,
  };
};

const patched = new WeakSet<DataSource>();

/**
 * Makes the import sessions of `dataSource` (limitTemplateLimits) key each
 * row by its template and metric. Rows with errors have neither: vuu's
 * upload adds only their row number and message (and won't import them).
 */
export const withTemplateImportKeys = (dataSource: DataSource) => {
  const create = dataSource.createSessionDataSource?.bind(dataSource);
  if (!create || patched.has(dataSource)) return dataSource;
  patched.add(dataSource);
  dataSource.createSessionDataSource = async (...args) => {
    const session = await create(...args);
    const addRow = session?.addRow?.bind(session);
    if (session && addRow) {
      session.addRow = async (row: Row = {}) => {
        if (row.vuuMsg) {
          // vuu lists this message already, and again from the session row
          const { vuuMsg: _vuuMsg, ...rest } = row;
          return addRow({ ...rest, templateLimitKey: `row:${row.vuuRowNum}` });
        }
        const absent = ["template", "metric", "soft"].find(
          (name) => row[name] === undefined || row[name] === "",
        );
        if (absent) {
          return {
            type: "ERROR_RESULT",
            errorMessage: `the file needs a ${absent} column`,
          };
        }
        const templateId = limitTemplateIdOf(String(row.template));
        return addRow({
          ...row,
          templateId,
          templateLimitKey: limitTemplateLimitKeyOf(
            templateId,
            String(row.metric),
          ),
        });
      };
    }
    return session;
  };
  return dataSource;
};
