import {
  type EditHooks,
  getCurrentUser,
  type PermissionFunction,
  type RpcService,
  type SessionTableDef,
  type Table,
  VuuModule,
  type VuuModuleUser,
} from "@heswell/vuu-data-engine-local";
import type { TableSchema } from "@vuu-ui/vuu-data-types";
import type { VuuLink } from "@vuu-ui/vuu-protocol-types";

export interface TradingLocalModuleConfig<T extends string> {
  name: string;
  schemas: Record<T, TableSchema>;
  tables: Record<T, Table>;
  services: Record<T, RpcService[] | undefined>;
  visualLinks: Record<T, VuuLink[] | undefined>;
  permissionFunctions?: Partial<Record<T, PermissionFunction>>;
  /** Called before every data source is created (used to lazily start the sim). */
  onCreateDataSource?: (tableName: T) => void;
  /**
   * Per-table edit hooks. Without them a table is read-only (as on the
   * server): no direct source edits and no editable session columns.
   */
  editHooks?: Partial<Record<T, EditHooks>>;
  /** Tables that createSessionTable can make edit and import sessions for. */
  editableTables?: readonly T[];
  /** Blueprints for createSessionTable, by name (`<type>-<source table>`). */
  sessionTableDefs?: Record<string, SessionTableDef>;
  /**
   * Called after a request that changes the rows of a table's session, e.g.
   * to update values worked out from them.
   */
  onSessionChange?: Partial<Record<T, (sessionTable: Table) => void>>;
}

/** The requests that change a session's rows. */
const SESSION_CHANGES = new Set(["addRow", "editCell", "undoRowChange"]);

/**
 * A config-driven engine-local VuuModule. Register it with a LocalEngine
 * (createTradingTestData does).
 */
export class TradingLocalModule<T extends string> extends VuuModule<T> {
  protected menus = undefined;
  protected menuServices = undefined;
  protected schemas: Record<T, TableSchema>;
  protected tables: Record<T, Table>;
  protected services: Record<T, RpcService[] | undefined>;
  protected visualLinks: Record<T, VuuLink[] | undefined>;
  protected editHooks: Partial<Record<T, EditHooks>>;
  protected editableTables?: readonly T[];
  protected sessionTableDefs?: Record<string, SessionTableDef>;
  #config: TradingLocalModuleConfig<T>;

  constructor(config: TradingLocalModuleConfig<T>) {
    super(config.name);
    this.#config = config;
    this.schemas = config.schemas;
    this.tables = config.tables;
    this.services = config.services;
    this.visualLinks = config.visualLinks;
    this.permissionFunctions = config.permissionFunctions;
    this.editHooks = config.editHooks ?? {};
    this.editableTables = config.editableTables;
    this.sessionTableDefs = config.sessionTableDefs;
  }

  protected beforeCreateDataSource(tableName: T) {
    this.#config.onCreateDataSource?.(tableName);
  }

  protected canEditSource() {
    return false;
  }

  protected isEditableColumn() {
    return false;
  }

  /** The services, calling onSessionChange after changes to a session. */
  getServices(tableName: T): RpcService[] {
    const services = super.getServices(tableName);
    const { onSessionChange } = this.#config;
    const sessionTable = this.getSessionTable(tableName, false);
    if (!sessionTable || !onSessionChange) return services;
    return services.map((s) =>
      SESSION_CHANGES.has(s.rpcName)
        ? {
            ...s,
            service: async (request) => {
              try {
                return await s.service(request);
              } finally {
                const { sourceTableName } =
                  this.getSubscriptionByViewport(tableName);
                onSessionChange[sourceTableName as T]?.(sessionTable);
              }
            },
          }
        : s,
    );
  }

  /** The session table a viewport is on, if any. */
  sessionTableForViewport(viewportId: string): Table | undefined {
    return this.getSessionTable(viewportId, false);
  }

  /** Table by name (the engine-local wrapper; `.engineTable` for raw access). */
  getTable(tableName: T): Table {
    return this.tables[tableName];
  }

  /** The user that owns a viewport (falls back to the current user). */
  userForViewport(viewportId: string): VuuModuleUser {
    try {
      return this.getSubscriptionByViewport(viewportId).user;
    } catch {
      return getCurrentUser();
    }
  }
}
