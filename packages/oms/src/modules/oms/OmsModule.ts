import {
  type DataTable,
  ModuleFactory,
  type PermissionFunction,
  PermissionFilter,
  Provider,
  type ServiceFactory,
  ViewPortDef,
} from "@heswell/vuu-server";
import { canAdminSim } from "@heswell/exchange-sim/engine";
import {
  BasketStatus,
  basketLinePrices,
  OMS_MODULE,
  orderEntryPrices,
  positionPrices,
} from "@heswell/trading-schemas";
import {
  createOmsSessionTableDefs,
  createOmsTableDefs,
  toServerJoinFactory,
} from "@heswell/trading-schemas/server";
import type { OmsService } from "../../engine/OmsService";
import { OmsRpcHandler } from "./OmsRpcHandler";
import type { OmsTable, OmsTableName } from "./TableSink";

type ProviderTable = ConstructorParameters<typeof Provider>[0];

export interface OmsModuleOptions {
  /** Start the background flow / mark timers once all tables are loaded (default true). */
  autoStart?: boolean;
  /**
   * Register the joins on EXCHANGE prices (positionPrices, the order
   * ticket's orderEntryPrices and the basket weights' basketLinePrices). Requires
   * the EXCHANGE module in the same server, registered first. Default true.
   */
  positionPrices?: boolean;
}

const TABLES: readonly OmsTableName[] = [
  "accounts",
  "parentOrders",
  "childOrders",
  "fills",
  "positions",
  "pnlHistory",
  "accountPnlHistory",
  "clientBots",
  "clientBotParams",
  "orderEntry",
  "baskets",
  "basketLines",
  "limitEntities",
  "limits",
  "limitUtilisation",
  "limitBreaches",
  "limitBreachEvents",
  "limitRequests",
  "killSwitches",
  "limitOverrides",
  "limitSetup",
  "limitChangeSets",
  "limitChanges",
  "limitTemplates",
  "limitTemplateLimits",
  "limitTemplateUses",
  "limitTree",
];

/** Limit tables: rows by entityId, not account. */
const LIMIT_TABLES: readonly OmsTableName[] = [
  "limitEntities",
  "limits",
  "limitUtilisation",
  "limitBreaches",
  "limitBreachEvents",
  "limitRequests",
  "killSwitches",
  "limitSetup",
  "limitChanges",
  "limitTemplateUses",
  "limitTree",
];

/**
 * Tables every user sees whole: limitChangeSets (a set can span entities;
 * its changes, in limitChanges, are filtered by entity) and the limit
 * templates, which have no entity (limitTemplateUses is filtered).
 */
const OPEN_TABLES: readonly OmsTableName[] = [
  "limitChangeSets",
  "limitTemplates",
  "limitTemplateLimits",
];

/** Simulator tables: rows for sim-admin users only (as the EXCHANGE bots). */
const SIM_ADMIN_TABLES: readonly OmsTableName[] = [
  "clientBots",
  "clientBotParams",
];

class OmsTableProvider extends Provider {
  constructor(
    table: ProviderTable,
    private readonly name: OmsTableName,
    private readonly onLoad: (name: OmsTableName, table: OmsTable) => void,
    private readonly onStop: () => void,
  ) {
    super(table);
  }

  async load() {
    this.onLoad(this.name, this.table as unknown as OmsTable);
  }

  doStop() {
    this.onStop();
  }
}

/**
 * Every OMS table carries an `account` column; rows are visible when the
 * viewport user may see the account (see permissions/access.ts).
 */
export const omsPermissionFunction =
  (oms: OmsService): PermissionFunction =>
  (viewport) => {
    const access = oms.accessFor(viewport.user);
    if (access.all) return PermissionFilter(() => true);
    return PermissionFilter("account", new Set(access.accounts));
  };

/**
 * The limit tables (limitEntities, limits, limitUtilisation, limitBreaches,
 * limitBreachEvents, limitRequests, killSwitches): the entities of the accounts the
 * user can see and every entity above them (their desk and the Firm).
 */
export const limitsPermissionFunction =
  (oms: OmsService): PermissionFunction =>
  (viewport) =>
    PermissionFilter("entityId", oms.visibleLimitEntities(viewport.user));

/** orderEntry (and its join): each user sees only their own ticket rows. */
export const orderEntryPermissionFunction: PermissionFunction = (viewport) =>
  PermissionFilter("user", new Set([viewport.user.name]));

/**
 * baskets / basketLines (and basketLinePrices): a draft only for its owner;
 * a sent basket for everyone who can see its account, as orders are.
 */
export const basketsPermissionFunction =
  (oms: OmsService): PermissionFunction =>
  (viewport) => {
    const user = viewport.user.name;
    const access = oms.accessFor(viewport.user);
    return PermissionFilter(
      (row) =>
        row.get("owner") === user ||
        (row.get("status") !== BasketStatus.Draft &&
          (access.all || access.accounts.has(String(row.get("account"))))),
    );
  };

/** clientBots / clientBotParams: every row for sim admins, none otherwise. */
export const clientBotsPermissionFunction =
  (oms: OmsService): PermissionFunction =>
  (viewport) =>
    canAdminSim(viewport.user, oms.permissionMode)
      ? PermissionFilter(() => true)
      : PermissionFilter(() => false);

/**
 * The OMS Vuu module: accounts, parentOrders, childOrders, fills, positions,
 * pnlHistory, accountPnlHistory, clientBots, clientBotParams (sim-admin
 * only), the limit tables (see LIMIT_TABLES) and the positionPrices join, written by `oms`. Every table (and the join)
 * carries the OMS RPC service, so order RPCs work from any OMS viewport.
 */
export const OmsModule = (
  oms: OmsService,
  { autoStart = true, positionPrices: withJoin = true }: OmsModuleOptions = {},
) => {
  let stopped = false;
  const onLoad = (name: OmsTableName, table: OmsTable) => {
    oms.tables.attach(name, table);
    if (
      autoStart &&
      !stopped &&
      TABLES.every((t) => oms.tables.attached.includes(t))
    ) {
      oms.start();
    }
  };
  const onStop = () => {
    stopped = true;
    oms.stop();
  };

  // Called once per viewport (CREATE_VP), including viewports on edit-session
  // tables. OmsRpcHandler keeps no cross-viewport state: orders and
  // permissions live in `oms`, session tables in the TableContainer.
  const serviceFactory: ServiceFactory = (
    table: DataTable,
    _provider,
    _providerContainer,
    tableContainer,
  ) =>
    ViewPortDef(table.tableDef.columns, new OmsRpcHandler(tableContainer, oms));

  const permissionFunction = omsPermissionFunction(oms);
  const simAdminPermission = clientBotsPermissionFunction(oms);
  const limitsPermission = limitsPermissionFunction(oms);
  const basketsPermission = basketsPermissionFunction(oms);
  const defs = createOmsTableDefs();
  const provider = (name: OmsTableName) => (table: ProviderTable) =>
    new OmsTableProvider(table, name, onLoad, onStop);

  let factory = ModuleFactory.withNameSpace(OMS_MODULE);
  for (const name of TABLES) {
    defs[name].permissionFunction = SIM_ADMIN_TABLES.includes(name)
      ? simAdminPermission
      : OPEN_TABLES.includes(name)
        ? () => PermissionFilter(() => true)
        : LIMIT_TABLES.includes(name)
          ? limitsPermission
          : name === "orderEntry"
            ? orderEntryPermissionFunction
            : name === "baskets" || name === "basketLines"
              ? basketsPermission
              : permissionFunction;
    factory = factory.addTable(defs[name], provider(name), serviceFactory);
  }
  // Copied rows have already been through the source viewport's permission
  // filter, so the session tables need none.
  for (const def of createOmsSessionTableDefs()) {
    factory = factory.addSessionTable(def, undefined, serviceFactory);
  }
  if (withJoin) {
    factory = factory
      .addJoinTable(
        toServerJoinFactory(positionPrices, { permissionFunction }),
        serviceFactory,
      )
      .addJoinTable(
        toServerJoinFactory(orderEntryPrices, {
          permissionFunction: orderEntryPermissionFunction,
        }),
        serviceFactory,
      )
      .addJoinTable(
        toServerJoinFactory(basketLinePrices, {
          permissionFunction: basketsPermission,
        }),
        serviceFactory,
      );
  }
  return factory.asModule();
};
