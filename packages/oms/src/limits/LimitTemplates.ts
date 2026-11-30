import {
  compareWithLimitTemplate,
  LIMIT_METRIC_INFO,
  LIMIT_TEMPLATE_EDITABLE_COLUMNS,
  type LimitMetric,
  LimitScope,
  type LimitTemplateLimit,
  LimitTemplateMatch,
  type LimitTemplateTarget,
  limitTemplateIdOf,
  limitTemplateLimitKeyOf,
  RejectReason,
  validateLimitSetupValue,
} from "@heswell/trading-schemas";
import type { LimitBook } from "./LimitBook";
import {
  canSupervise,
  type LimitActor,
  type LimitResult,
} from "./LimitMonitor";
import type { ChangeSet, LimitTemplateRef, SessionChange } from "./LimitSetup";

/** A named set of limits, with no entity. */
export interface LimitTemplate {
  templateId: string;
  name: string;
  updatedBy: string;
  updatedAt: number;
  limits: LimitTemplateLimit[];
}

/** An approved change set applied a template to an entity. */
export interface LimitTemplateUse extends LimitTemplateRef {
  appliedBy: string;
  appliedAt: number;
  changeSetId: string;
}

/** What LimitTemplates persists (see OmsEngine.registerState). */
export interface LimitTemplatesState {
  version: 1;
  /** Every template, once one was changed: before that, oms.limitTemplates. */
  templates?: LimitTemplate[];
  uses: LimitTemplateUse[];
}

type TemplateTable =
  | "limitTemplates"
  | "limitTemplateLimits"
  | "limitTemplateUses";

/** Where LimitTemplates writes its rows (TableSink). */
export interface LimitTemplatesSink {
  limitTemplate?(row: object): void;
  limitTemplateLimit?(row: object): void;
  limitTemplateUse?(row: object): void;
  deleteRow?(table: TemplateTable, key: string): void;
}

export interface LimitTemplatesOptions {
  book: LimitBook;
  sink: LimitTemplatesSink;
  clock: () => number;
  /** An entity's own limit as limit setup shows it (pending, temporary). */
  limitOf: (limitKey: string) => LimitTemplateTarget | undefined;
  /** Templates to start with (oms.limitTemplates). */
  templates?: readonly LimitTemplate[];
  /** The persisted state changed (journal it). */
  onStateChange?: () => void;
}

const fail = <T>(text: string, reason?: RejectReason): LimitResult<T> => ({
  ok: false,
  reason: reason ?? RejectReason.InvalidRequest,
  text,
});

const useIdOf = ({ templateId, entityId }: LimitTemplateRef) =>
  `${templateId}:${entityId}`;

const isBlank = (v: unknown) => v === undefined || v === null || v === "";

/** A template limit, with its metric's defaults for what `values` leaves out. */
const templateLimit = (
  metric: LimitMetric,
  values: Record<string, unknown>,
): LimitTemplateLimit => {
  const { scope, period } = LIMIT_METRIC_INFO[metric];
  const or = <T>(value: unknown, otherwise: T) =>
    isBlank(value) ? otherwise : value;
  return {
    metric,
    scope,
    period: or(values.period, period) as LimitTemplateLimit["period"],
    warnPct: Number(or(values.warnPct, 80)),
    soft: Number(or(values.soft, 0)),
    hardPct: Number(
      or(values.hardPct, scope === LimitScope.PerOrder ? 100 : 110),
    ),
    currency: String(or(values.currency, "USD")),
  };
};

/**
 * Limit templates: named sets of limits, and the entities each was applied
 * to. Changing a template changes no limit, so it needs a supervisor but no
 * approval. Applying one is a copy made in a limit setup session; it counts
 * as used once that session's change set is approved (applied()).
 */
export class LimitTemplates {
  readonly templates = new Map<string, LimitTemplate>();
  readonly uses = new Map<string, LimitTemplateUse>();
  #edited = false;
  #o: LimitTemplatesOptions;

  constructor(options: LimitTemplatesOptions) {
    this.#o = options;
    for (const t of options.templates ?? []) {
      this.templates.set(t.templateId, t);
    }
  }

  // ------------------------------------------------------------ rows

  #publishTemplate({ limits, ...template }: LimitTemplate) {
    let accounts = 0;
    for (const use of this.uses.values()) {
      if (use.templateId === template.templateId) accounts += 1;
    }
    this.#o.sink.limitTemplate?.({
      ...template,
      limits: limits.length,
      accounts,
    });
  }

  #publishLimits({ limits, name, templateId }: LimitTemplate) {
    for (const limit of limits) {
      this.#o.sink.limitTemplateLimit?.({
        templateLimitKey: limitTemplateLimitKeyOf(templateId, limit.metric),
        templateId,
        template: name,
        ...limit,
      });
    }
  }

  #publishUse(use: LimitTemplateUse) {
    const template = this.templates.get(use.templateId);
    const entity = this.#o.book.entities.get(use.entityId);
    if (!template || !entity) return;
    const lines = compareWithLimitTemplate(
      use.entityId,
      template.limits,
      this.#o.limitOf,
    );
    const count = (match: LimitTemplateMatch) =>
      lines.filter((line) => line.match === match).length;
    this.#o.sink.limitTemplateUse?.({
      useId: useIdOf(use),
      ...use,
      name: entity.name,
      parentId: entity.parentId,
      missing: count(LimitTemplateMatch.Missing),
      differ: count(LimitTemplateMatch.Differs),
      locked: count(LimitTemplateMatch.Locked),
      differences: lines
        .filter((line) => line.match !== LimitTemplateMatch.Same)
        .map((line) => line.template.metric)
        .join(","),
    });
  }

  #publishUses(templateId: string) {
    for (const use of this.uses.values()) {
      if (use.templateId === templateId) this.#publishUse(use);
    }
  }

  /** Every template, its limits and its uses. */
  publishAll() {
    for (const template of this.templates.values()) {
      this.#publishTemplate(template);
      this.#publishLimits(template);
    }
    for (const use of this.uses.values()) this.#publishUse(use);
  }

  /** An entity's limit changed: compare it again with its templates. */
  limitChanged(limitKey: string) {
    if (this.uses.size === 0) return;
    const [entityId, , ric] = limitKey.split(":");
    if (ric) return;
    for (const use of this.uses.values()) {
      if (use.entityId === entityId) this.#publishUse(use);
    }
  }

  // ------------------------------------------------------------ changing

  /** May `actor` change templates? */
  canEdit(actor: LimitActor) {
    return canSupervise(actor.access)
      ? undefined
      : `${actor.user} needs the trading-supervisor role to change templates`;
  }

  /** Make a template: empty, or with the limits of `copyOf`. */
  create(
    name: string,
    actor: LimitActor,
    copyOf?: string,
  ): LimitResult<LimitTemplate> {
    const denied = this.canEdit(actor);
    if (denied) return fail(denied, RejectReason.PermissionDenied);
    const templateId = limitTemplateIdOf(name);
    if (!templateId) return fail("a template needs a name");
    const existing = this.templates.get(templateId);
    if (existing) return fail(`${existing.name} already exists`);
    const source = copyOf ? this.templates.get(copyOf) : undefined;
    if (copyOf && !source) return fail(`no template ${copyOf}`);
    const template: LimitTemplate = {
      templateId,
      name: name.trim(),
      updatedBy: actor.user,
      updatedAt: this.#o.clock(),
      limits: (source?.limits ?? []).map((limit) => ({ ...limit })),
    };
    this.templates.set(templateId, template);
    this.#publishTemplate(template);
    this.#publishLimits(template);
    this.#touch();
    return { ok: true, value: template };
  }

  #touch() {
    this.#edited = true;
    this.#o.onStateChange?.();
  }

  /**
   * Check a saved session on limitTemplateLimits: the templates it would
   * leave, or why it can't be saved. Nothing is changed. Added rows for a
   * name with no template (a CSV import) make that template.
   */
  prepare(
    rows: readonly SessionChange[],
    actor: LimitActor,
  ): LimitResult<LimitTemplate[]> {
    const denied = this.canEdit(actor);
    if (denied) return fail(denied, RejectReason.PermissionDenied);
    if (rows.length === 0) return fail("nothing to save");
    const changed = new Map<string, LimitTemplate>();
    const errors: string[] = [];
    for (const { action, key, values } of rows) {
      const [templateId = "", metricName = ""] = key.split(":");
      const metric = metricName as LimitMetric;
      const existing = this.templates.get(templateId);
      let template = changed.get(templateId);
      if (!template && existing) {
        template = { ...existing, limits: [...existing.limits] };
      }
      if (action === "addRow") {
        const name = String(values.template ?? "").trim();
        if (!LIMIT_METRIC_INFO[metric]) {
          errors.push(`${key}: unknown limit ${metricName || "(none)"}`);
          continue;
        }
        if (
          String(values.metric ?? "") !== metric ||
          (!isBlank(values.templateId) && values.templateId !== templateId) ||
          limitTemplateLimitKeyOf(templateId, metric) !== key
        ) {
          errors.push(`${key}: the key does not match its template and limit`);
          continue;
        }
        if (!template) {
          if (!name || limitTemplateIdOf(name) !== templateId) {
            errors.push(`${key}: no template ${name || templateId}`);
            continue;
          }
          template = {
            templateId,
            name,
            updatedBy: "",
            updatedAt: 0,
            limits: [],
          };
        }
        if (template.limits.some((limit) => limit.metric === metric)) {
          errors.push(`${key}: ${template.name} already has this limit`);
          continue;
        }
      }
      const index =
        template?.limits.findIndex((limit) => limit.metric === metric) ?? -1;
      if (!template || (action !== "addRow" && index === -1)) {
        errors.push(`${key}: no such template limit`);
        continue;
      }
      changed.set(templateId, template);
      if (action === "deleteRow") {
        template.limits.splice(index, 1);
        continue;
      }
      const next =
        action === "addRow"
          ? templateLimit(metric, values)
          : templateLimit(metric, { ...template.limits[index], ...values });
      const invalid = LIMIT_TEMPLATE_EDITABLE_COLUMNS.map((field) =>
        validateLimitSetupValue(field, next[field]),
      ).find(Boolean);
      if (invalid) {
        errors.push(`${key}: ${invalid}`);
        continue;
      }
      if (action === "addRow") template.limits.push(next);
      else template.limits[index] = next;
    }
    return errors.length > 0
      ? fail(errors.join("; "))
      : { ok: true, value: [...changed.values()] };
  }

  /** Save a session on limitTemplateLimits. It changes no entity's limits. */
  save(
    rows: readonly SessionChange[],
    actor: LimitActor,
  ): LimitResult<LimitTemplate[]> {
    const prepared = this.prepare(rows, actor);
    if (!prepared.ok) return prepared;
    for (const template of prepared.value) {
      const { templateId } = template;
      template.updatedBy = actor.user;
      template.updatedAt = this.#o.clock();
      const kept = new Set(template.limits.map((limit) => limit.metric));
      for (const { metric } of this.templates.get(templateId)?.limits ?? []) {
        if (kept.has(metric)) continue;
        this.#o.sink.deleteRow?.(
          "limitTemplateLimits",
          limitTemplateLimitKeyOf(templateId, metric),
        );
      }
      this.templates.set(templateId, template);
      this.#publishTemplate(template);
      this.#publishLimits(template);
      this.#publishUses(templateId);
    }
    this.#touch();
    return prepared;
  }

  // ------------------------------------------------------------ uses

  /**
   * An approved change set applied `refs`: record each whose entity had one
   * of the template's limits changed by the set.
   */
  applied(set: ChangeSet, refs: readonly LimitTemplateRef[]) {
    const used = new Set<string>();
    for (const ref of refs) {
      const template = this.templates.get(ref.templateId);
      const changes = template?.limits.some((limit) =>
        set.changes.some(
          ({ after }) =>
            after?.entityId === ref.entityId &&
            after.metric === limit.metric &&
            after.ric === "",
        ),
      );
      if (!template || !changes) continue;
      const use: LimitTemplateUse = {
        templateId: ref.templateId,
        entityId: ref.entityId,
        appliedBy: set.maker,
        appliedAt: set.decidedAt,
        changeSetId: set.changeSetId,
      };
      this.uses.set(useIdOf(use), use);
      this.#publishUse(use);
      used.add(ref.templateId);
    }
    for (const templateId of used) {
      const template = this.templates.get(templateId);
      if (template) this.#publishTemplate(template);
    }
    if (used.size > 0) this.#o.onStateChange?.();
  }

  // ------------------------------------------------------------ persistence

  exportState(): LimitTemplatesState {
    return {
      version: 1,
      templates: this.#edited ? [...this.templates.values()] : undefined,
      uses: [...this.uses.values()],
    };
  }

  /** Restore uses and, once one was changed, every template. Then publish. */
  restoreState(state: LimitTemplatesState) {
    if (state.version !== 1) {
      throw Error(`unsupported limit templates state version ${state.version}`);
    }
    const { sink } = this.#o;
    for (const useId of this.uses.keys()) {
      sink.deleteRow?.("limitTemplateUses", useId);
    }
    this.uses.clear();
    if (state.templates) {
      this.#edited = true;
      for (const { limits, templateId } of this.templates.values()) {
        sink.deleteRow?.("limitTemplates", templateId);
        for (const { metric } of limits) {
          sink.deleteRow?.(
            "limitTemplateLimits",
            limitTemplateLimitKeyOf(templateId, metric),
          );
        }
      }
      this.templates.clear();
      for (const t of state.templates) this.templates.set(t.templateId, t);
    }
    for (const use of state.uses) {
      if (
        this.templates.has(use.templateId) &&
        this.#o.book.entities.has(use.entityId)
      ) {
        this.uses.set(useIdOf(use), use);
      }
    }
    this.publishAll();
  }
}

/**
 * Parse `oms.limitTemplates`: comma separated `NAME:METRIC=value`, e.g.
 * `Prop trader:ORDER_QTY=20000,Prop trader:DAILY_LOSS=1000000`. Warn % and
 * Hard % take their defaults (80, and 100 per order or 110).
 */
export const parseLimitTemplates = (text: string): LimitTemplate[] => {
  const templates = new Map<string, LimitTemplate>();
  for (const entry of text.split(",").map((e) => e.trim())) {
    if (!entry) continue;
    const match = /^([^:=]+):([A-Z_]+)=([0-9.]+)$/.exec(entry);
    const name = match?.[1].trim() ?? "";
    const metric = match?.[2] as LimitMetric;
    const templateId = limitTemplateIdOf(name);
    const soft = Number(match?.[3]);
    if (!templateId || !(metric in LIMIT_METRIC_INFO) || !(soft > 0)) {
      throw Error(
        `limitTemplates: "${entry}" is not NAME:METRIC=value with a value above 0 and a metric of ${Object.keys(LIMIT_METRIC_INFO).join(", ")}`,
      );
    }
    const template = templates.get(templateId) ?? {
      templateId,
      name,
      updatedBy: "",
      updatedAt: 0,
      limits: [],
    };
    if (template.limits.some((limit) => limit.metric === metric)) {
      throw Error(`limitTemplates: "${entry}" sets ${metric} twice`);
    }
    template.limits.push(templateLimit(metric, { soft }));
    templates.set(templateId, template);
  }
  return [...templates.values()];
};
