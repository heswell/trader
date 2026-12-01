import {
  ChangeSetStatus,
  LIMIT_METRIC_INFO,
  LIMIT_SETUP_EDITABLE_COLUMNS,
  inEffectiveDates,
  type LimitCapBreach,
  LimitChangeAction,
  type LimitDefinition,
  type LimitMetric,
  LimitScope,
  type LimitSetupField,
  LimitSetupStatus,
  type LimitSetupValueRow,
  type LimitValue,
  LimitValues,
  limitCapBreachText,
  limitKeyOf,
  limitLevelsOf,
  limitPercentages,
  limitSetupValue,
  newCapBreaches,
  RejectReason,
  validateLimitSetupValue,
} from "@heswell/trading-schemas";
import type { LimitBook } from "./LimitBook";
import {
  canSupervise,
  type LimitActor,
  type LimitResult,
} from "./LimitMonitor";

/** One limit a change set changes: as it was, and as it will be. */
export interface LimitChange {
  limitKey: string;
  action: LimitChangeAction;
  /** The limit in force when the set was saved (EDIT, REMOVE). */
  before?: LimitDefinition;
  /** The limit once approved (EDIT, NEW). */
  after?: LimitDefinition;
}

/** A template applied to an entity in a session. */
export interface LimitTemplateRef {
  templateId: string;
  entityId: string;
}

/** A saved edit session: its changes apply together once approved. */
export interface ChangeSet {
  changeSetId: string;
  maker: string;
  createdAt: number;
  reason: string;
  status: ChangeSetStatus;
  changes: LimitChange[];
  /** The templates the session applied. */
  templates?: LimitTemplateRef[];
  checker: string;
  decidedAt: number;
  comment: string;
}

/** A row of an edit session to save, as column -> value. */
export interface SessionChange {
  action: "addRow" | "editCell" | "deleteRow";
  key: string;
  values: Record<string, unknown>;
}

/** What LimitSetup persists (see OmsEngine.registerState). */
export interface LimitSetupState {
  version: 1;
  seq: number;
  changeSets: ChangeSet[];
  /**
   * Every limit, once a change set has been approved: from then on the
   * limits come from here, not from the accounts and oms.limits.
   */
  limits?: LimitDefinition[];
}

/** Where LimitSetup writes its rows (TableSink). */
export interface LimitSetupSink {
  limitSetup?(row: object): void;
  limitChangeSet?(row: object): void;
  limitChange?(row: object): void;
  deleteRow?(table: "limitSetup" | "limitChanges", key: string): void;
}

export interface LimitSetupOptions {
  book: LimitBook;
  sink: LimitSetupSink;
  clock: () => number;
  /** Who approved the temporary increase in force on a limit. */
  temporaryApprover?: (limitKey: string) => string | undefined;
  /** Limits changed by an approval: added or edited, and removed. */
  onApplied?: (changed: string[], removed: string[]) => void;
  /** An approved set had applied templates. */
  onTemplatesApplied?: (
    set: ChangeSet,
    templates: readonly LimitTemplateRef[],
  ) => void;
  /** A limit's row was published. */
  onPublish?: (limitKey: string) => void;
  /** The persisted state changed (journal it). */
  onStateChange?: () => void;
}

const fail = <T>(reason: RejectReason, text: string): LimitResult<T> => ({
  ok: false,
  reason,
  text,
});

const NUMERIC: ReadonlySet<string> = new Set([
  "warnPct",
  "soft",
  "hardPct",
  "effectiveFrom",
  "effectiveTo",
]);

/** The setup values of a limit: Warn % and Hard % of the limit, and the rest. */
export const setupValues = (
  limit: LimitDefinition,
): Record<LimitSetupField, string | number> => ({
  ...limitPercentages(limit),
  soft: limit.soft,
  period: limit.period,
  owner: limit.owner,
  effectiveFrom: limit.effectiveFrom,
  effectiveTo: limit.effectiveTo,
});

const breachText = (breaches: readonly LimitCapBreach[]) =>
  breaches.map((b) => `${b.limitKey}: ${limitCapBreachText(b)}`).join("; ");

const isBlank = (v: unknown) => v === undefined || v === null || v === "";

/**
 * Limit setup with maker-checker approval: the limitSetup rows (each limit,
 * with what a pending change set proposes for it), and change sets. Saving
 * an edit session on limitSetup makes a change set; its rows lock until a
 * supervisor other than the maker approves it (it then applies at once),
 * rejects it, or the maker withdraws it.
 */
export class LimitSetup {
  readonly changeSets = new Map<string, ChangeSet>();
  #seq = 0;
  #edited = false;
  /** Reasons given for the next save, by user (setLimitChangeReason). */
  #reasons = new Map<
    string,
    { reason: string; templates: readonly LimitTemplateRef[] }
  >();
  #o: LimitSetupOptions;

  constructor(options: LimitSetupOptions) {
    this.#o = options;
  }

  get #book() {
    return this.#o.book;
  }

  // ------------------------------------------------------------ rows

  /** The pending change set and change of a limit, if any. */
  pendingChange(
    limitKey: string,
  ): { set: ChangeSet; change: LimitChange } | undefined {
    for (const set of this.changeSets.values()) {
      if (set.status !== ChangeSetStatus.Pending) continue;
      const change = set.changes.find((c) => c.limitKey === limitKey);
      if (change) return { set, change };
    }
    return undefined;
  }

  /** Why a limit can't be edited now, or undefined. */
  lockOf(limitKey: string): string | undefined {
    const pending = this.pendingChange(limitKey);
    if (pending) {
      return `${limitKey} is in change set #${pending.set.changeSetId}, waiting for approval`;
    }
    const base = this.#book.limits.get(limitKey);
    if (base && this.#book.inForce(limitKey) !== base) {
      return `${limitKey} has a temporary increase in force`;
    }
    return undefined;
  }

  /** The limitSetup row of a limit (in force, or proposed by a change set). */
  row(limitKey: string): Record<string, unknown> | undefined {
    const book = this.#book;
    const base = book.limits.get(limitKey);
    const pending = this.pendingChange(limitKey);
    const inForce = book.inForce(limitKey);
    const temporary = !!base && inForce !== base ? inForce : undefined;
    const shown = pending?.change.after ?? temporary ?? base;
    if (!shown) return undefined;
    const entity = book.entities.get(shown.entityId);
    const values = setupValues(shown);
    const was = { wasWarnPct: 0, wasSoft: 0, wasHardPct: 0 };
    let note = "";
    let status: LimitSetupStatus = LimitSetupStatus.Active;
    if (pending) {
      status = LimitSetupStatus.Pending;
      note = `set #${pending.set.changeSetId} · ${pending.set.maker}`;
      const before = pending.change.before;
      if (before && pending.change.action === LimitChangeAction.Edit) {
        const old = setupValues(before);
        if (old.warnPct !== values.warnPct) was.wasWarnPct = +old.warnPct;
        if (old.soft !== values.soft) was.wasSoft = +old.soft;
        if (old.hardPct !== values.hardPct) was.wasHardPct = +old.hardPct;
      }
    } else if (temporary && base) {
      status = LimitSetupStatus.Temporary;
      was.wasSoft = base.soft;
      const approver = this.#o.temporaryApprover?.(limitKey);
      note = approver ? `approved by ${approver}` : "temporary increase";
    }
    return {
      limitKey,
      entityId: shown.entityId,
      entityType: entity?.entityType ?? "",
      parentId: entity?.parentId ?? "",
      metric: shown.metric,
      scope: shown.scope,
      ric: shown.ric,
      period: shown.period,
      warnPct: values.warnPct,
      soft: shown.soft,
      hardPct: values.hardPct,
      warning: shown.warning,
      hard: shown.hard,
      currency: shown.currency,
      // a temporary increase keeps the limit's own dates
      effectiveFrom: (base ?? shown).effectiveFrom,
      effectiveTo: (base ?? shown).effectiveTo,
      owner: shown.owner,
      status,
      changeSetId: pending?.set.changeSetId ?? "",
      pendingAction: pending?.change.action ?? "",
      ...was,
      temporaryUntil: temporary?.effectiveTo ?? 0,
      note,
    };
  }

  /** Every limitSetup row: the limits, and those change sets add. */
  *rows(): Iterable<Record<string, unknown>> {
    const keys = new Set(this.#book.limits.keys());
    for (const set of this.changeSets.values()) {
      if (set.status !== ChangeSetStatus.Pending) continue;
      for (const { limitKey } of set.changes) keys.add(limitKey);
    }
    for (const limitKey of keys) {
      const row = this.row(limitKey);
      if (row) yield row;
    }
  }

  publish(limitKey: string) {
    const row = this.row(limitKey);
    if (row) this.#o.sink.limitSetup?.(row);
    else this.#o.sink.deleteRow?.("limitSetup", limitKey);
    this.#o.onPublish?.(limitKey);
  }

  /** Every limit's row, every change set and its changes. */
  publishAll() {
    for (const limitKey of this.#book.limits.keys()) this.publish(limitKey);
    for (const set of this.changeSets.values()) {
      for (const change of set.changes) {
        if (!this.#book.limits.has(change.limitKey))
          this.publish(change.limitKey);
      }
      this.#publishSet(set);
    }
  }

  #publishSet(set: ChangeSet) {
    const entities = [
      ...new Set(set.changes.map((c) => (c.after ?? c.before)?.entityId ?? "")),
    ].filter(Boolean);
    this.#o.sink.limitChangeSet?.({
      changeSetId: set.changeSetId,
      maker: set.maker,
      createdAt: set.createdAt,
      reason: set.reason,
      status: set.status,
      changes: set.changes.length,
      entities: entities.join(","),
      checker: set.checker,
      decidedAt: set.decidedAt,
      comment: set.comment,
    });
    for (const row of changeRows(set)) this.#o.sink.limitChange?.(row);
  }

  // ------------------------------------------------------------ making a set

  /**
   * Keep the reason for `user`'s next save, and the templates its session
   * applied (setLimitChangeReason).
   */
  stageReason(
    user: string,
    reason: string,
    templates: readonly LimitTemplateRef[] = [],
  ) {
    this.#reasons.set(user, { reason: reason.trim(), templates });
  }

  /** May `actor` change limits (save a session as a change set)? */
  canMake(actor: LimitActor) {
    return canSupervise(actor.access)
      ? undefined
      : `${actor.user} needs the trading-supervisor role to change limits`;
  }

  /**
   * The change a session row makes, or why it can't be made; undefined for
   * a row with nothing changed.
   */
  #toChange(
    { action, key, values }: SessionChange,
    canSee: (entityId: string) => boolean,
  ): LimitResult<LimitChange | undefined> {
    const book = this.#book;
    const lock = this.lockOf(key);
    if (lock) return fail(RejectReason.InvalidRequest, lock);
    if (action === "deleteRow") {
      const before = book.limits.get(key);
      if (!before) {
        return fail(RejectReason.InvalidRequest, `${key}: no such limit`);
      }
      if (!canSee(before.entityId)) {
        return fail(RejectReason.PermissionDenied, `${key}: not visible`);
      }
      return {
        ok: true,
        value: { limitKey: key, action: LimitChangeAction.Remove, before },
      };
    }
    const before = action === "editCell" ? book.limits.get(key) : undefined;
    if (action === "editCell" && !before) {
      return fail(RejectReason.InvalidRequest, `${key}: no such limit`);
    }
    let base: LimitDefinition;
    if (before) {
      base = before;
    } else {
      const entityId = String(values.entityId ?? "");
      const metric = String(values.metric ?? "") as LimitMetric;
      const metricInfo = LIMIT_METRIC_INFO[metric];
      if (!metricInfo) {
        return fail(
          RejectReason.InvalidRequest,
          `${key}: unknown limit ${metric || "(none)"}`,
        );
      }
      if (!book.entities.has(entityId)) {
        return fail(
          RejectReason.InvalidRequest,
          `${key}: unknown entity ${entityId || "(none)"}`,
        );
      }
      const ric = String(values.ric ?? "");
      const limitKey = limitKeyOf(entityId, metric, ric);
      if (limitKey !== key) {
        return fail(
          RejectReason.InvalidRequest,
          `${key}: the key of this limit is ${limitKey}`,
        );
      }
      if (book.limits.has(limitKey)) {
        return fail(
          RejectReason.InvalidRequest,
          `${limitKey} already exists: edit it instead`,
        );
      }
      const scope = isBlank(values.scope)
        ? metricInfo.scope
        : (String(values.scope) as LimitDefinition["scope"]);
      const perOrder = scope === LimitScope.PerOrder;
      base = {
        limitKey,
        entityId,
        metric,
        scope,
        ric,
        period: metricInfo.period,
        warning: 0,
        soft: 0,
        hard: 0,
        currency: isBlank(values.currency) ? "USD" : String(values.currency),
        effectiveFrom: 0,
        effectiveTo: 0,
        owner: "",
        active: true,
      };
      // defaults for what the row leaves out: warn at 80%, hard 100% / 110%
      values = {
        warnPct: 80,
        hardPct: perOrder ? 100 : 110,
        ...Object.fromEntries(
          Object.entries(values).filter(([, v]) => !isBlank(v)),
        ),
      };
    }
    if (!canSee(base.entityId)) {
      return fail(
        RejectReason.PermissionDenied,
        `${key}: ${base.entityId} is not visible`,
      );
    }
    const old = before ? setupValues(before) : undefined;
    const next: Record<string, string | number> = { ...(old ?? {}) };
    for (const field of LIMIT_SETUP_EDITABLE_COLUMNS) {
      const value = values[field];
      if (isBlank(value) && NUMERIC.has(field) && field !== "soft") {
        if (next[field] === undefined) next[field] = 0;
        continue;
      }
      if (value === undefined) continue;
      const invalid = validateLimitSetupValue(field, value);
      if (invalid) {
        return fail(RejectReason.InvalidRequest, `${key}: ${invalid}`);
      }
      next[field] = NUMERIC.has(field) ? Number(value) : String(value ?? "");
    }
    const soft = Number(next.soft);
    const invalidSoft = validateLimitSetupValue("soft", soft);
    if (invalidSoft) {
      return fail(RejectReason.InvalidRequest, `${key}: ${invalidSoft}`);
    }
    const from = Number(next.effectiveFrom ?? 0);
    const to = Number(next.effectiveTo ?? 0);
    if (to > 0 && to <= from) {
      return fail(
        RejectReason.InvalidRequest,
        `${key}: Until must be after Effective from`,
      );
    }
    if (old && LIMIT_SETUP_EDITABLE_COLUMNS.every((f) => old[f] === next[f])) {
      return { ok: true, value: undefined };
    }
    const unchangedLevels =
      old &&
      old.warnPct === next.warnPct &&
      old.soft === next.soft &&
      old.hardPct === next.hardPct;
    const after: LimitDefinition = {
      ...base,
      ...(unchangedLevels && before
        ? { warning: before.warning, soft: before.soft, hard: before.hard }
        : limitLevelsOf(soft, Number(next.warnPct), Number(next.hardPct))),
      period: String(next.period ?? base.period) as LimitDefinition["period"],
      owner: String(next.owner ?? ""),
      effectiveFrom: from,
      effectiveTo: to,
    };
    return {
      ok: true,
      value: {
        limitKey: key,
        action: before ? LimitChangeAction.Edit : LimitChangeAction.New,
        before,
        after,
      },
    };
  }

  /**
   * The caps that changes would newly break, against the limits in force
   * (other change sets aren't). Limits already over a cap don't count.
   */
  #capBreaches(changes: readonly LimitChange[]): LimitCapBreach[] {
    const now = this.#o.clock();
    const book = this.#book;
    const current = new LimitValues(
      new Map([...book.entities.values()].map((e) => [e.entityId, e.parentId])),
      [...this.rows()].map((row) =>
        limitSetupValue(row as unknown as LimitSetupValueRow, now),
      ),
    );
    const changed = changes.flatMap(({ before, after }): LimitValue[] => {
      const limit = after ?? before;
      if (!limit) return [];
      const { entityId, metric, ric } = limit;
      const value = after?.soft ?? null;
      const inForce = after && inEffectiveDates(after, now) ? after.soft : null;
      return [{ entityId, metric, ric, value, inForce }];
    });
    return newCapBreaches(current, current.with(changed));
  }

  /**
   * Check a saved session: the change set it would make, or why it can't be
   * saved. Nothing is changed.
   */
  prepare(
    rows: readonly SessionChange[],
    actor: LimitActor,
    canSee: (entityId: string) => boolean,
  ): LimitResult<LimitChange[]> {
    const denied = this.canMake(actor);
    if (denied) return fail(RejectReason.PermissionDenied, denied);
    const changes: LimitChange[] = [];
    const errors: string[] = [];
    for (const row of rows) {
      const result = this.#toChange(row, canSee);
      if (!result.ok) errors.push(result.text);
      else if (result.value) changes.push(result.value);
    }
    if (errors.length > 0) {
      return fail(RejectReason.InvalidRequest, errors.join("; "));
    }
    if (changes.length === 0) {
      return fail(RejectReason.InvalidRequest, "nothing to save");
    }
    const breaches = this.#capBreaches(changes);
    if (breaches.length > 0) {
      return fail(RejectReason.InvalidRequest, breachText(breaches));
    }
    return { ok: true, value: changes };
  }

  /**
   * Save a session's changes as one change set, with the reason staged for
   * the maker (setLimitChangeReason): its rows lock until it is decided.
   */
  save(
    rows: readonly SessionChange[],
    actor: LimitActor,
    canSee: (entityId: string) => boolean,
  ): LimitResult<ChangeSet> {
    const { reason = "", templates = [] } = this.#reasons.get(actor.user) ?? {};
    if (!reason) {
      return fail(
        RejectReason.InvalidRequest,
        "a reason is needed to save limit changes",
      );
    }
    const prepared = this.prepare(rows, actor, canSee);
    if (!prepared.ok) return prepared;
    this.#reasons.delete(actor.user);
    const set: ChangeSet = {
      changeSetId: String(++this.#seq),
      maker: actor.user,
      createdAt: this.#o.clock(),
      reason,
      status: ChangeSetStatus.Pending,
      changes: prepared.value,
      ...(templates.length > 0 ? { templates: [...templates] } : {}),
      checker: "",
      decidedAt: 0,
      comment: "",
    };
    this.changeSets.set(set.changeSetId, set);
    this.#publishSet(set);
    for (const change of set.changes) this.publish(change.limitKey);
    this.#o.onStateChange?.();
    return { ok: true, value: set };
  }

  // ------------------------------------------------------------ deciding

  #pending(
    changeSetId: string,
    canSee: (entityId: string) => boolean,
  ): LimitResult<ChangeSet> {
    const set = this.changeSets.get(changeSetId);
    const visible = set?.changes.every((c) =>
      canSee((c.after ?? c.before)?.entityId ?? ""),
    );
    if (!set || !visible) {
      return fail(RejectReason.InvalidRequest, `no change set #${changeSetId}`);
    }
    if (set.status !== ChangeSetStatus.Pending) {
      return fail(
        RejectReason.InvalidRequest,
        `change set #${changeSetId} is ${set.status.toLowerCase()}`,
      );
    }
    return { ok: true, value: set };
  }

  #decide(
    set: ChangeSet,
    status: ChangeSetStatus,
    actor: LimitActor,
    comment: string,
  ) {
    set.status = status;
    set.checker = actor.user;
    set.decidedAt = this.#o.clock();
    set.comment = comment;
    this.#publishSet(set);
    for (const change of set.changes) this.publish(change.limitKey);
    this.#o.onStateChange?.();
  }

  /**
   * Approve a change set (a supervisor other than its maker): its changes
   * apply at once. `limitKeys`, when given, approves only those changes;
   * the others are dropped (recorded as not approved in the comment).
   */
  approve(
    changeSetId: string,
    actor: LimitActor,
    canSee: (entityId: string) => boolean,
    comment = "",
    limitKeys?: readonly string[],
  ): LimitResult<ChangeSet> {
    const found = this.#pending(changeSetId, canSee);
    if (!found.ok) return found;
    const set = found.value;
    if (!canSupervise(actor.access)) {
      return fail(
        RejectReason.PermissionDenied,
        `${actor.user} needs the trading-supervisor role to approve`,
      );
    }
    if (set.maker === actor.user) {
      return fail(
        RejectReason.PermissionDenied,
        `${actor.user} may not approve their own change set`,
      );
    }
    const keep = limitKeys ? new Set(limitKeys) : undefined;
    if (keep && !set.changes.some((c) => keep.has(c.limitKey))) {
      return fail(
        RejectReason.InvalidRequest,
        "approve at least one change, or reject the set",
      );
    }
    // other sets approved since it was saved can have changed the caps
    const breaches = this.#capBreaches(
      keep ? set.changes.filter((c) => keep.has(c.limitKey)) : set.changes,
    );
    if (breaches.length > 0) {
      return fail(RejectReason.InvalidRequest, breachText(breaches));
    }
    const dropped = keep
      ? set.changes.filter((c) => !keep.has(c.limitKey))
      : [];
    if (dropped.length > 0) {
      set.changes = set.changes.filter((c) => keep?.has(c.limitKey));
      for (const change of dropped) {
        if (!this.#book.limits.has(change.limitKey)) {
          this.#o.sink.deleteRow?.("limitSetup", change.limitKey);
        }
        for (const row of changeRows({ ...set, changes: [change] })) {
          this.#o.sink.deleteRow?.("limitChanges", row.changeId);
        }
      }
    }
    const changed: string[] = [];
    const removed: string[] = [];
    for (const change of set.changes) {
      if (change.action === LimitChangeAction.Remove) {
        this.#book.delete(change.limitKey);
        removed.push(change.limitKey);
      } else if (change.after) {
        this.#book.set(change.after);
        changed.push(change.limitKey);
      }
    }
    this.#edited = true;
    const note = dropped.length
      ? `not approved: ${dropped.map((c) => c.limitKey).join(", ")}`
      : "";
    this.#decide(
      set,
      ChangeSetStatus.Approved,
      actor,
      [comment, note].filter(Boolean).join(" · "),
    );
    for (const limitKey of removed) this.publish(limitKey);
    // a dropped change's limit is no longer locked in the set
    for (const change of dropped) {
      if (this.#book.limits.has(change.limitKey)) this.publish(change.limitKey);
      else this.#o.onPublish?.(change.limitKey);
    }
    this.#o.onApplied?.(changed, removed);
    if (set.templates) this.#o.onTemplatesApplied?.(set, set.templates);
    return { ok: true, value: set };
  }

  /** Reject a change set (a supervisor other than its maker). */
  reject(
    changeSetId: string,
    actor: LimitActor,
    canSee: (entityId: string) => boolean,
    comment = "",
  ): LimitResult<ChangeSet> {
    const found = this.#pending(changeSetId, canSee);
    if (!found.ok) return found;
    if (!canSupervise(actor.access)) {
      return fail(
        RejectReason.PermissionDenied,
        `${actor.user} needs the trading-supervisor role to reject`,
      );
    }
    if (found.value.maker === actor.user) {
      return fail(
        RejectReason.PermissionDenied,
        `${actor.user} made change set #${changeSetId}: withdraw it instead`,
      );
    }
    this.#decide(found.value, ChangeSetStatus.Rejected, actor, comment);
    return found;
  }

  /** Withdraw a change set (its maker), so its limits can be edited again. */
  withdraw(
    changeSetId: string,
    actor: LimitActor,
    canSee: (entityId: string) => boolean,
  ): LimitResult<ChangeSet> {
    const found = this.#pending(changeSetId, canSee);
    if (!found.ok) return found;
    if (found.value.maker !== actor.user) {
      return fail(
        RejectReason.PermissionDenied,
        `only ${found.value.maker} can withdraw change set #${changeSetId}`,
      );
    }
    this.#decide(found.value, ChangeSetStatus.Withdrawn, actor, "");
    return found;
  }

  // ------------------------------------------------------------ persistence

  exportState(): LimitSetupState {
    return {
      version: 1,
      seq: this.#seq,
      changeSets: [...this.changeSets.values()],
      limits: this.#edited ? [...this.#book.limits.values()] : undefined,
    };
  }

  /**
   * Restore change sets and, once one was approved, every limit (replacing
   * those built from the accounts and oms.limits). Then publish.
   */
  restoreState(state: LimitSetupState) {
    if (state.version !== 1) {
      throw Error(`unsupported limit setup state version ${state.version}`);
    }
    this.#seq = state.seq;
    this.changeSets.clear();
    for (const set of state.changeSets)
      this.changeSets.set(set.changeSetId, set);
    if (state.limits) {
      this.#edited = true;
      const before = [...this.#book.limits.keys()];
      for (const limitKey of before) this.#book.delete(limitKey);
      for (const limit of state.limits) {
        if (this.#book.entities.has(limit.entityId)) this.#book.set(limit);
      }
      const removed = before.filter((k) => !this.#book.limits.has(k));
      for (const limitKey of removed) this.publish(limitKey);
      this.#o.onApplied?.([...this.#book.limits.keys()], removed);
    }
    this.publishAll();
  }
}

const valueText = (field: LimitSetupField, limit?: LimitDefinition) =>
  limit ? String(setupValues(limit)[field]) : "";

/** The limitChanges rows of a set: one per limit and field changed. */
export const changeRows = (set: ChangeSet) =>
  set.changes.flatMap((change) => {
    const limit = (change.after ?? change.before) as LimitDefinition;
    const base = {
      changeSetId: set.changeSetId,
      limitKey: change.limitKey,
      entityId: limit.entityId,
      metric: limit.metric,
      scope: limit.scope,
      ric: limit.ric,
      action: change.action,
      effectiveFrom: limit.effectiveFrom,
    };
    const row = (field: LimitSetupField) => ({
      ...base,
      changeId: `${set.changeSetId}:${change.limitKey}:${field}`,
      field,
      was: valueText(field, change.before),
      now: valueText(field, change.after),
    });
    if (change.action !== LimitChangeAction.Edit) return [row("soft")];
    const before = change.before ? setupValues(change.before) : undefined;
    const after = change.after ? setupValues(change.after) : undefined;
    return LIMIT_SETUP_EDITABLE_COLUMNS.filter(
      (f) => before?.[f] !== after?.[f],
    ).map(row);
  });
