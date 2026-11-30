import {
  LIMIT_METRIC_INFO,
  LIMIT_SETUP_FIELD_LABEL,
  type LimitTemplateComparison,
  type LimitTemplateField,
  type LimitTemplateLimit,
} from "@heswell/trading-schemas";
import {
  Button,
  ComboBox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogHeader,
  Dropdown,
  FormField,
  FormFieldLabel,
  Option,
  RadioButton,
  RadioButtonGroup,
} from "@salt-ds/core";
import {
  type ChangeEvent,
  type KeyboardEvent,
  type SyntheticEvent,
  useState,
} from "react";
import type { LimitEntityOption } from "./AddLimitDialog";
import { StatusTag } from "./LimitChangeParts";
import {
  formatLimit,
  formatSetupValue,
  periodLabel,
} from "./LimitSetupRenderers";
import { metricLabel } from "./limitFormat";
import {
  type ApplyTemplateMode,
  planLimitTemplate,
  type SessionLimit,
} from "./limitTemplateSession";
import { useLimitsCss } from "./useLimitsCss";

export interface LimitTemplateOption {
  templateId: string;
  name: string;
  limits: readonly LimitTemplateLimit[];
}

export interface ApplyLimitTemplateDialogProps {
  templates: readonly LimitTemplateOption[];
  /** Desks and accounts; choosing a desk adds its accounts. */
  entities: readonly LimitEntityOption[];
  defaultTemplateId?: string;
  defaultEntityIds?: readonly string[];
  /** A limit as the edit session leaves it (sessionLimitOf). */
  limitOf: (limitKey: string) => SessionLimit | undefined;
  /** The limits are being added, or have not all loaded. */
  busy?: boolean;
  error?: string;
  onApply: (
    templateId: string,
    lines: readonly LimitTemplateComparison[],
  ) => void;
  onClose: () => void;
}

/** The accounts under an entity (itself, if it is one). */
export const accountsUnder = (
  entityId: string,
  entities: readonly LimitEntityOption[],
): string[] => {
  const entity = entities.find((e) => e.entityId === entityId);
  if (!entity) return [];
  return entity.entityType === "ACCOUNT"
    ? [entityId]
    : entities
        .filter((e) => e.parentId === entityId)
        .flatMap((e) => accountsUnder(e.entityId, entities));
};

const formatField = (field: LimitTemplateField, value: string | number) =>
  field === "period" ? periodLabel(value) : formatSetupValue(field, value);

const ValueText = ({ value, metric }: { value?: number; metric: string }) => {
  if (value === undefined) return "–";
  const unit = LIMIT_METRIC_INFO[metric as LimitTemplateLimit["metric"]].unit;
  return `${formatLimit(value)}${unit === "/s" ? unit : ""}`;
};

/** What changes besides the limit itself: "Warn % 80% → 75%". */
const otherChanges = ({
  current,
  fields,
  template,
}: LimitTemplateComparison) =>
  current
    ? fields
        .filter((field) => field !== "soft")
        .map(
          (field) =>
            `${LIMIT_SETUP_FIELD_LABEL[field]} ${formatField(field, current[field])} → ${formatField(field, template[field])}`,
        )
        .join(", ")
    : "";

/**
 * Apply a template (the ApplyTemplate board): adds a template's limits to
 * the edit session, for one or more accounts. Fill missing limits keeps
 * every limit an account has; Match the template also changes those that
 * differ. Locked limits are skipped. Enter adds, Esc cancels.
 */
export const ApplyLimitTemplateDialog = ({
  busy = false,
  defaultEntityIds = [],
  defaultTemplateId,
  entities,
  error,
  limitOf,
  onApply,
  onClose,
  templates,
}: ApplyLimitTemplateDialogProps) => {
  useLimitsCss();
  const [templateId, setTemplateId] = useState(
    defaultTemplateId ?? templates[0]?.templateId ?? "",
  );
  const [entityIds, setEntityIds] =
    useState<readonly string[]>(defaultEntityIds);
  const [search, setSearch] = useState("");
  const [mode, setMode] = useState<ApplyTemplateMode>("missing");
  const template = templates.find((t) => t.templateId === templateId);
  const { apply, differ, skipped } = planLimitTemplate(
    entityIds,
    template?.limits ?? [],
    mode,
    limitOf,
  );
  const adds = apply.filter((line) => !line.current).length;
  const changes = apply.length - adds;
  const canApply = apply.length > 0 && !busy;
  const submit = () => {
    if (canApply) onApply(templateId, apply);
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.defaultPrevented) return;
    const target = e.target as HTMLElement;
    // Enter opens, picks or presses these
    if (
      target.closest("button, [role='listbox'], [aria-expanded='true']") ||
      (target.matches("[role='combobox']") && search !== "")
    ) {
      return;
    }
    e.preventDefault();
    submit();
  };

  const term = search.trim().toLowerCase();
  const options = entities.filter(
    ({ entityId, entityType, path }) =>
      entityType !== "FIRM" &&
      (!term || `${entityId} ${path}`.toLowerCase().includes(term)),
  );

  const lines = [...apply, ...skipped].sort(
    (a, b) => entityIds.indexOf(a.entityId) - entityIds.indexOf(b.entityId),
  );

  return (
    <Dialog
      className="tradingLimitsDialog tradingLimitsDialog-apply"
      onKeyDown={handleKeyDown}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <DialogHeader
        description="Adds the template's limits to this edit session. Nothing is sent until Save for approval."
        header="Apply a template"
      />
      <DialogContent>
        <div className="tradingLimitTemplates-applyFields">
          <FormField>
            <FormFieldLabel>Template</FormFieldLabel>
            <Dropdown<string>
              aria-label="Template"
              bordered
              onSelectionChange={(_e: SyntheticEvent, [id]: string[]) => {
                if (id) setTemplateId(id);
              }}
              selected={[templateId]}
              value={template?.name ?? ""}
            >
              {templates.map((t) => (
                <Option key={t.templateId} value={t.templateId}>
                  {t.name}
                </Option>
              ))}
            </Dropdown>
          </FormField>
          <FormField>
            <FormFieldLabel>Accounts</FormFieldLabel>
            <ComboBox<string>
              bordered
              inputProps={{ "aria-label": "Accounts", autoFocus: true }}
              multiselect
              onChange={(e: ChangeEvent<HTMLInputElement>) =>
                setSearch(e.target.value)
              }
              onSelectionChange={(_e: SyntheticEvent, ids: string[]) => {
                setSearch("");
                setEntityIds([
                  ...new Set(ids.flatMap((id) => accountsUnder(id, entities))),
                ]);
              }}
              placeholder="Add account or desk"
              selected={[...entityIds]}
              value={search}
            >
              {options.map(({ entityId, entityType }) => {
                const accounts = accountsUnder(entityId, entities).length;
                return (
                  <Option key={entityId} value={entityId}>
                    {entityType === "ACCOUNT"
                      ? entityId
                      : `${entityId} · ${accounts} account${accounts === 1 ? "" : "s"}`}
                  </Option>
                );
              })}
            </ComboBox>
          </FormField>
        </div>
        <RadioButtonGroup
          aria-label="How to apply"
          direction="horizontal"
          onChange={(e) => setMode(e.target.value as ApplyTemplateMode)}
          value={mode}
        >
          <RadioButton
            label={
              <>
                Fill missing limits only{" "}
                <small className="tradingLimits-muted">
                  keeps every limit the account already has
                </small>
              </>
            }
            value="missing"
          />
          <RadioButton
            label={
              <>
                Match the template{" "}
                <small className="tradingLimits-muted">
                  also changes {differ} limit{differ === 1 ? "" : "s"} that
                  differ{differ === 1 ? "s" : ""}
                </small>
              </>
            }
            value="match"
          />
        </RadioButtonGroup>
        <div className="tradingLimitChanges tradingLimitTemplates-plan">
          <table>
            <thead>
              <tr>
                <th>Account</th>
                <th>Limit</th>
                <th>Now</th>
                <th>Template</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => {
                const { current, entityId, limitKey, template: to } = line;
                const isSkipped = skipped.includes(line);
                const detail = isSkipped
                  ? limitOf(limitKey)?.note
                  : otherChanges(line);
                return (
                  <tr
                    data-limit-key={limitKey}
                    data-skipped={isSkipped || undefined}
                    key={limitKey}
                  >
                    <td>{entityId}</td>
                    <td>{metricLabel(to.metric)}</td>
                    <td>
                      <ValueText metric={to.metric} value={current?.soft} />
                    </td>
                    <td>
                      <ValueText metric={to.metric} value={to.soft} />
                    </td>
                    <td title={detail}>
                      {isSkipped ? (
                        <StatusTag kind="temporary" label="Skipped" />
                      ) : current ? (
                        <StatusTag kind="changed" label="Change" />
                      ) : (
                        <StatusTag kind="new" label="Add" />
                      )}{" "}
                      {detail}
                    </td>
                  </tr>
                );
              })}
              {lines.length === 0 ? (
                <tr>
                  <td className="tradingLimits-muted" colSpan={5}>
                    {entityIds.length === 0
                      ? "Choose the accounts to apply it to"
                      : "Nothing to add"}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <p className="tradingLimits-muted" data-testid="apply-template-summary">
          {[
            `${adds} to add`,
            changes > 0 ? `${changes} to change` : "",
            `${skipped.length} skipped`,
            mode === "missing"
              ? `${differ} kept that differ from the template`
              : "",
          ]
            .filter(Boolean)
            .join(" · ")}
          . Warn % and Hard % come from the template too.
        </p>
        {error ? (
          <p className="tradingLimitsDialog-error" role="alert">
            {error}
          </p>
        ) : null}
      </DialogContent>
      <DialogActions>
        <span className="tradingLimits-muted">Enter adds · Esc cancels</span>
        <span className="tradingLimits-spacer" />
        <Button appearance="bordered" onClick={onClose} sentiment="neutral">
          Cancel
        </Button>
        <Button disabled={!canApply} onClick={submit} sentiment="accented">
          Add {apply.length} to session
        </Button>
      </DialogActions>
    </Dialog>
  );
};
