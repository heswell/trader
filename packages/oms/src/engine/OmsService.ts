import { type BasketDefinition, Random } from "@heswell/exchange-sim/engine";
import {
  BASKET_STATE,
  BASKET_STEP_MS,
  BasketService,
  type BasketState,
} from "../baskets/BasketService";
import {
  type CheckLimitsRequest,
  type CheckLimitsResponse,
  type LimitTemplateTarget,
  limitCheckState,
  RejectReason,
} from "@heswell/trading-schemas";
import {
  DEFAULT_OMS_CONFIG,
  type OmsConfig,
  splitList,
  validateOmsConfig,
} from "../config";
import { BackgroundFlow } from "../flow/BackgroundFlow";
import { ClientFlow, parseClientBots } from "../flow/ClientFlow";
import { publishClientBots } from "../flow/clientBotRows";
import {
  type AccessScope,
  canSeeAccount,
  type PermissionMode,
  resolveAccess,
  type TradingUser,
} from "../permissions/access";
import {
  type Account,
  SEED_ACCOUNTS,
  SIM_CLIENTS_DESK,
  simClientAccounts,
} from "../reference/accounts";
import {
  limitBookFor,
  parseLimits,
  visibleEntities,
} from "../limits/LimitBook";
import { type LimitActor, LimitMonitor } from "../limits/LimitMonitor";
import { LimitSetup } from "../limits/LimitSetup";
import {
  LimitTemplates,
  type LimitTemplatesState,
  parseLimitTemplates,
} from "../limits/LimitTemplates";
import { LimitTree } from "../limits/LimitTree";

/** The name LimitSetup state is kept under in OMS snapshots. */
export const LIMIT_SETUP_STATE = "limitSetup";

/** The name LimitTemplates state is kept under in OMS snapshots. */
export const LIMIT_TEMPLATES_STATE = "limitTemplates";
import { limitUtilisation } from "../limits/utilisation";
import { TableSink } from "../modules/oms/TableSink";
import { OrderEntryService } from "../entry/OrderEntryService";
import { DelayedGateway, type OmsGateway, type Scheduler } from "./gateway";
import { OmsEngine } from "./OmsEngine";
import { PnlHistory } from "./PnlHistory";
import type { OmsResult } from "./OmsEngine";
import { limitCheckLine, limitChecks } from "../risk/preTradeRisk";

/** How often order ticket rows' messages are rebuilt (ms). */
export const ORDER_ENTRY_REFRESH_MS = 500;

/** Structurally a vuu-server Logger, so getLogger("trader.oms") fits. */
export interface OmsLogger {
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

const consoleLogger: OmsLogger = {
  warn: (...args) => console.warn("[OMS]", ...args),
  error: (...args) => console.error("[OMS]", ...args),
};

export interface OmsServiceOptions {
  /** Defaults to DEFAULT_OMS_CONFIG; usually the result of loadOmsConfig. */
  config?: Partial<OmsConfig>;
  /** Instruments the background flow trades, e.g. () => sim.books.map(b => b.ric). */
  rics?: readonly string[] | (() => readonly string[]);
  accounts?: readonly Account[];
  clock?: () => number;
  /** Scheduler for gatewayLatencyMs (tests inject ManualScheduler.schedule). */
  scheduler?: Scheduler;
  /** Defaults to console; the server passes getLogger("trader.oms"). */
  logger?: OmsLogger;
  /** Engine warnings; defaults to logger.warn (tests capture them). */
  log?: (message: string) => void;
  /** The EXCHANGE basket definitions baskets are built from (default none). */
  basketDefinitions?: () => readonly BasketDefinition[];
}

/**
 * The OMS: engine + table sink + background flow + timers. OmsModule exposes
 * it to Vuu; tests can drive it directly.
 */
export class OmsService {
  readonly config: OmsConfig;
  readonly engine: OmsEngine;
  readonly flow: BackgroundFlow;
  /** Simulated clients sending algo orders (see flow/ClientFlow). */
  readonly clients: ClientFlow;
  readonly tables = new TableSink();
  readonly gateway: OmsGateway;
  readonly logger: OmsLogger;
  /** Order ticket rows (the orderEntry table). */
  readonly orderEntry: OrderEntryService;
  /** Basket drafts (the baskets and basketLines tables). */
  readonly baskets: BasketService;
  /** Breaches, temporary increases and kill switches. */
  readonly limitMonitor: LimitMonitor;
  /** Limit setup: edit sessions saved as change sets, approved by a checker. */
  readonly limitSetup: LimitSetup;
  /** The limits by entity, for the setup's Tree view. */
  readonly limitTree: LimitTree;
  /** Limit templates, and the entities each was applied to. */
  readonly limitTemplates: LimitTemplates;
  /** P&L history sampler; undefined when oms.pnlHistoryIntervalMs is 0. */
  readonly pnlHistory: PnlHistory | undefined;
  #timers: ReturnType<typeof setInterval>[] = [];
  #clock: () => number;
  /** used|state|soft of each limitUtilisation row last written, by limitKey. */
  #utilisation = new Map<string, string>();

  constructor(gateway: OmsGateway, options: OmsServiceOptions = {}) {
    const config = validateOmsConfig({
      ...DEFAULT_OMS_CONFIG,
      ...options.config,
    });
    this.config = config;
    this.logger = options.logger ?? consoleLogger;
    this.#clock = options.clock ?? Date.now;
    this.gateway =
      config.gatewayLatencyMs > 0
        ? new DelayedGateway(
            gateway,
            config.gatewayLatencyMs,
            options.scheduler,
          )
        : gateway;
    const accounts = options.accounts ?? [
      ...SEED_ACCOUNTS,
      ...simClientAccounts(config.clientAccounts),
    ];
    const limits = limitBookFor(accounts, [], () => this.#clock());
    for (const limit of parseLimits(config.limits)) {
      if (limits.entities.has(limit.entityId)) limits.set(limit);
      else this.logger.warn(`oms.limits: no entity ${limit.entityId}`);
    }
    this.engine = new OmsEngine({
      gateway: this.gateway,
      accounts,
      limits,
      clock: this.#clock,
      sink: this.tables,
      collarPct: config.collarPct,
      restrictedRics: splitList(config.restrictedRics),
      log: options.log ?? ((message) => this.logger.warn(message)),
      algoSliceMs: config.algoSliceMs,
    });
    for (const entity of limits.entities.values()) {
      this.tables.limitEntity(entity);
    }
    this.limitMonitor = new LimitMonitor({
      book: limits,
      sink: this.tables,
      clock: () => this.#clock(),
      escalateTo: config.limitsEscalateTo,
      cancelWorking: (accountIds, user) =>
        accountIds.flatMap((account) => {
          const result = this.engine.cancelAll({ account }, { user });
          return result.ok ? result.value.orderIds : [];
        }),
      onLimitChange: (limitKey) => this.limitSetup?.publish(limitKey),
    });
    this.limitSetup = new LimitSetup({
      book: limits,
      sink: this.tables,
      clock: () => this.#clock(),
      temporaryApprover: (limitKey) =>
        this.limitMonitor.temporaryApprover(limitKey),
      onApplied: (changed, removed) => this.#limitsApplied(changed, removed),
      onStateChange: () => this.engine.touchState(LIMIT_SETUP_STATE),
      onTemplatesApplied: (set, templates) =>
        this.limitTemplates.applied(set, templates),
      onPublish: (limitKey) => {
        this.limitTemplates?.limitChanged(limitKey);
        this.limitTree?.schedule();
      },
    });
    this.limitTree = new LimitTree({
      book: limits,
      sink: this.tables,
      clock: () => this.#clock(),
      setupRows: () => this.limitSetup.rows(),
      isEnabled: (account) =>
        this.engine.accounts.get(account)?.enabled ?? true,
    });
    this.limitTemplates = new LimitTemplates({
      book: limits,
      sink: this.tables,
      clock: () => this.#clock(),
      limitOf: (limitKey) =>
        this.limitSetup.row(limitKey) as LimitTemplateTarget | undefined,
      templates: parseLimitTemplates(config.limitTemplates),
      onStateChange: () => this.engine.touchState(LIMIT_TEMPLATES_STATE),
    });
    this.engine.registerState(LIMIT_SETUP_STATE, {
      exportState: () => this.limitSetup.exportState(),
      restoreState: (state) =>
        this.limitSetup.restoreState(
          state as ReturnType<LimitSetup["exportState"]>,
        ),
    });
    this.engine.registerState(LIMIT_TEMPLATES_STATE, {
      exportState: () => this.limitTemplates.exportState(),
      restoreState: (state) =>
        this.limitTemplates.restoreState(state as LimitTemplatesState),
    });
    for (const limitKey of limits.limits.keys()) {
      const row = this.limitMonitor.limitRow(limitKey);
      if (row) this.tables.limit(row);
    }
    this.limitSetup.publishAll();
    this.limitTemplates.publishAll();
    this.limitTree.refresh();
    this.updateLimitUtilisation();
    this.orderEntry = new OrderEntryService({
      engine: this.engine,
      gateway: this.gateway,
      tables: this.tables,
      accessFor: (user) => this.accessFor(user),
      clock: this.#clock,
    });
    this.baskets = new BasketService({
      engine: this.engine,
      gateway: this.gateway,
      tables: this.tables,
      accessFor: (user) => this.accessFor(user),
      accounts: () => this.engine.accounts.values(),
      definitions: options.basketDefinitions ?? (() => []),
      clock: this.#clock,
      onStateChange: () => this.engine.touchState(BASKET_STATE),
    });
    this.engine.registerState(BASKET_STATE, {
      exportState: () => this.baskets.exportState(),
      restoreState: (state) => this.baskets.restoreState(state as BasketState),
    });
    if (config.pnlHistoryIntervalMs > 0) {
      this.pnlHistory = new PnlHistory(this.tables, {
        intervalMs: config.pnlHistoryIntervalMs,
        length: config.pnlHistoryLength,
        usdPerPriceUnit: (ric) =>
          this.gateway.getInstrument(ric)?.usdPerPriceUnit ?? 1,
      });
    }
    const flowAccountIds = new Set(splitList(config.flowAccounts));
    const { rics = [] } = options;
    this.flow = new BackgroundFlow({
      engine: this.engine,
      gateway: this.gateway,
      get rics() {
        return typeof rics === "function" ? rics() : rics;
      },
      // the Sim clients desk is the client bots' unless listed
      accounts: accounts.filter(
        (a) =>
          a.enabled &&
          (flowAccountIds.size === 0
            ? a.desk !== SIM_CLIENTS_DESK
            : flowAccountIds.has(a.account)),
      ),
      random: new Random(config.seed),
      rate: config.flowRate,
      notionalUsd: config.flowNotionalUsd,
      maxWorking: config.flowMaxWorking,
      cancelRate: config.flowCancelRate,
    });
    this.clients = new ClientFlow({
      engine: this.engine,
      gateway: this.gateway,
      rics: () => (typeof rics === "function" ? rics() : rics),
      seed: config.seed,
      clock: this.#clock,
    });
    publishClientBots(this.clients, this.tables, this.#clock);
    for (const { persona, count } of parseClientBots(config.clientBots))
      for (let i = 0; i < count; i++)
        this.clients.add(persona, {}, { user: "config" });
  }

  get permissionMode() {
    return this.config.permissionMode as PermissionMode;
  }

  accessFor(user: TradingUser): AccessScope {
    return resolveAccess(
      user,
      [...this.engine.accounts.values()],
      this.permissionMode,
    );
  }

  /**
   * Add or replace limits, as `oms.limits` (`ENTITY:METRIC[:RIC]=value`
   * comma separated); entries for an unknown entity are skipped. Returns
   * the limitKeys set. For demos and tests; users change limits through
   * limit setup change sets.
   */
  addLimits(text: string) {
    const book = this.engine.limits;
    const keys: string[] = [];
    for (const limit of parseLimits(text)) {
      if (!book.entities.has(limit.entityId)) continue;
      book.set(limit);
      const row = this.limitMonitor.limitRow(limit.limitKey);
      if (row) this.tables.limit(row);
      this.limitSetup.publish(limit.limitKey);
      keys.push(limit.limitKey);
    }
    this.updateLimitUtilisation();
    return keys;
  }

  /**
   * The pre-trade limit check of an order, without placing it (the
   * checkLimits RPC): for an account the user can see (access undefined =
   * unrestricted).
   */
  checkLimits(
    request: CheckLimitsRequest,
    access?: AccessScope,
  ): OmsResult<CheckLimitsResponse> {
    const fail = (reason: RejectReason, text: string) =>
      ({ ok: false, reason, text }) as const;
    const engine = this.engine;
    const account = engine.accounts.get(request.account);
    if (!account || (access && !canSeeAccount(access, request.account))) {
      return fail(
        RejectReason.UnknownAccount,
        `account ${request.account} is not available`,
      );
    }
    const ctx = engine.riskContext(request.account, request.ric);
    if (!ctx.instrument) {
      return fail(
        RejectReason.UnknownInstrument,
        `unknown instrument ${request.ric}`,
      );
    }
    const lines = limitChecks(request, account, ctx.instrument, ctx).map(
      limitCheckLine,
    );
    return { ok: true, value: { state: limitCheckState(lines), lines } };
  }

  /** The limit entities (and so limit rows) a user may see. */
  visibleLimitEntities(user: TradingUser) {
    return visibleEntities(this.engine.limits, this.accessFor(user));
  }

  /** Whether `actor` can see an entity's limits (access undefined = all). */
  canSeeLimitEntity(actor: LimitActor) {
    const { access } = actor;
    if (!access || access.all) return () => true;
    const visible = visibleEntities(this.engine.limits, access);
    return (entityId: string) => visible.has(entityId);
  }

  /** Publish limits an approved change set changed, and drop removed ones. */
  #limitsApplied(changed: readonly string[], removed: readonly string[]) {
    for (const limitKey of changed) {
      const row = this.limitMonitor.limitRow(limitKey);
      if (row) this.tables.limit(row);
    }
    for (const limitKey of removed) {
      this.tables.deleteRow("limits", limitKey);
      this.tables.deleteRow("limitUtilisation", limitKey);
      this.#utilisation.delete(limitKey);
    }
    this.updateLimitUtilisation();
  }

  /**
   * Recompute limitUtilisation (writing the rows whose usage or state
   * changed), then follow breaches, increases and kill switches.
   */
  updateLimitUtilisation(now = this.#clock()) {
    const engine = this.engine;
    const rows = limitUtilisation(
      engine.limits,
      {
        positions: engine.positions.values(),
        orderPeak: (account) => engine.orderPeak(account, now),
        recentOrders: (entityId) => engine.recentOrders(entityId, now),
      },
      now,
    );
    for (const row of rows) {
      const seen = `${row.used}|${row.state}|${row.soft}`;
      if (this.#utilisation.get(row.limitKey) === seen) continue;
      this.#utilisation.set(row.limitKey, seen);
      this.tables.limitUtilisation(row);
    }
    this.limitMonitor.update(rows, now);
    this.limitTree.tick(now);
    return rows;
  }

  get running() {
    return this.#timers.length > 0;
  }

  /**
   * Mark positions to market, then take a P&L history sample when one is
   * due. Driven by the mark timer (tests and the engine-local data call it).
   */
  mark(now = this.#clock()) {
    const changed = this.engine.markToMarket();
    this.updateLimitUtilisation(now);
    const history = this.pnlHistory;
    if (history?.due(now)) history.sample(now, this.engine.positions.values());
    return changed;
  }

  /** Start the background flow, algo and mark-to-market timers. */
  start() {
    if (this.running) return;
    const { flowStepMs, markIntervalMs, pnlHistoryIntervalMs, algoSliceMs } =
      this.config;
    this.#timers.push(setInterval(() => this.engine.stepAlgos(), algoSliceMs));
    this.#timers.push(setInterval(() => this.baskets.step(), BASKET_STEP_MS));
    let last = this.#clock();
    this.#timers.push(
      setInterval(() => {
        const now = this.#clock();
        const elapsed = Math.min(now - last, flowStepMs * 10);
        this.flow.step(elapsed);
        this.clients.step(elapsed);
        last = now;
      }, flowStepMs),
    );
    // Order ticket messages follow prices and phases.
    this.#timers.push(
      setInterval(() => this.orderEntry.refresh(), ORDER_ENTRY_REFRESH_MS),
    );
    // Without a mark timer, P&L history still samples on its own interval.
    const markEvery = markIntervalMs || pnlHistoryIntervalMs;
    if (markEvery > 0) {
      this.#timers.push(setInterval(() => this.mark(), markEvery));
    }
  }

  stop() {
    for (const timer of this.#timers) clearInterval(timer);
    this.#timers = [];
  }

  dispose() {
    this.stop();
    this.engine.dispose();
    if (this.gateway instanceof DelayedGateway) this.gateway.dispose();
  }
}

export const createOms = (gateway: OmsGateway, options?: OmsServiceOptions) =>
  new OmsService(gateway, options);
