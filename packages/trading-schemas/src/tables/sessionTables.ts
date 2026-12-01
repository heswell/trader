import type { ColumnDefinition, TableDefinition } from "./tableDefinition";
import { limitSetup, limitTemplateLimits, limitTree } from "./tables";

/** What a session is for (vuu's SessionType, less `export`). */
export type EditSessionType = "edit" | "import";

/**
 * A blueprint for the session tables createSessionTable makes. vuu picks it
 * by name, `<type>-<source table>`, and only from a source table marked
 * editable: the server and the local data both register these, and mark
 * their source tables.
 */
export interface SessionTableDefinition {
  readonly name: string;
  readonly type: EditSessionType;
  readonly sourceTable: TableDefinition;
  readonly keyField: string;
  readonly columns: readonly ColumnDefinition[];
}

const defineSessionTable = (
  type: EditSessionType,
  sourceTable: TableDefinition,
  extraColumns: readonly ColumnDefinition[] = [],
): SessionTableDefinition =>
  Object.freeze({
    name: `${type}-${sourceTable.name}`,
    type,
    sourceTable,
    keyField: sourceTable.keyField,
    columns: [...sourceTable.columns, ...extraColumns],
  });

/** The OMS module's session tables. */
export const omsSessionTables: readonly SessionTableDefinition[] = [
  defineSessionTable("edit", limitSetup),
  defineSessionTable("edit", limitTree),
  defineSessionTable("edit", limitTemplateLimits),
  // vuu's CSV upload numbers the rows it adds
  defineSessionTable("import", limitTemplateLimits, [
    { name: "vuuRowNum", dataType: "int" },
  ]),
];

/** Whether a table's rows can be edited or imported in a session table. */
export const hasSessionTable = (tableName: string) =>
  omsSessionTables.some(({ sourceTable }) => sourceTable.name === tableName);
