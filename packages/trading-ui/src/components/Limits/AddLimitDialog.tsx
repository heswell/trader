import {
  LIMIT_METRIC_INFO,
  LIMIT_METRICS,
  LIMIT_PERIODS,
  type LimitMetric,
  LimitScope,
  limitKeyOf,
  validateLimitSetupValue,
} from "@heswell/trading-schemas";
import {
  Dropdown,
  FormField,
  FormFieldHelperText,
  FormFieldLabel,
  Input,
  Option,
  ToggleButton,
  ToggleButtonGroup,
} from "@salt-ds/core";
import type { VuuRowDataItemType } from "@vuu-ui/vuu-protocol-types";
import { Prompt } from "@vuu-ui/vuu-ui-controls";
import { type SyntheticEvent, useState } from "react";
import { formatLimit, periodLabel, SCOPE_LABEL } from "./LimitSetupRenderers";
import { metricLabel } from "./limitFormat";
import { useLimitsCss } from "./useLimitsCss";

export interface LimitEntityOption {
  entityId: string;
  entityType: string;
  /** "Firm › EQ Cash › ACC-US-01" */
  path: string;
}

export interface AddLimitDialogProps {
  /** The entities a limit can be added to (those the user can see). */
  entities: readonly LimitEntityOption[];
  /** Keys of the limits that exist, so a duplicate is refused here. */
  existingKeys: ReadonlySet<string>;
  defaultEntityId?: string;
  error?: string;
  onClose: () => void;
  /** The new row's values, for EditSession.addRow. */
  onAdd: (row: Record<string, VuuRowDataItemType>) => void;
}

const TYPE_LABEL: Record<string, string> = {
  FIRM: "Firm",
  DESK: "Desk",
  ACCOUNT: "Account",
};

const scopesOf = (metric: LimitMetric) => {
  const scope = LIMIT_METRIC_INFO[metric].scope;
  return scope === LimitScope.PerRic
    ? [LimitScope.PerRic, "ONE_RIC"]
    : scope === LimitScope.Underlying
      ? [LimitScope.Underlying, "ONE_UNDERLYING"]
      : [scope];
};
const SCOPE_CHOICE_LABEL: Record<string, string> = {
  ...SCOPE_LABEL,
  ONE_RIC: "One RIC",
  ONE_UNDERLYING: "One underlying",
};

/**
 * Add limit (the AddLimit board): what the limit applies to, the metric,
 * its scope and period, Warn %, the limit and Hard %. Adds a row to the
 * edit session; it goes for approval with the session's other changes.
 */
export const AddLimitDialog = ({
  defaultEntityId,
  entities,
  error: errorProp,
  existingKeys,
  onAdd,
  onClose,
}: AddLimitDialogProps) => {
  useLimitsCss();
  const [entityId, setEntityId] = useState(
    defaultEntityId ?? entities[0]?.entityId ?? "",
  );
  const [metric, setMetric] = useState<LimitMetric>(LIMIT_METRICS[0]);
  const [scope, setScope] = useState<string>(LIMIT_METRIC_INFO[metric].scope);
  const [ric, setRic] = useState("");
  const [period, setPeriod] = useState<string>(
    LIMIT_METRIC_INFO[metric].period,
  );
  const [warnPct, setWarnPct] = useState("80");
  const [soft, setSoft] = useState("");
  const [hardPct, setHardPct] = useState("110");
  const entity = entities.find((e) => e.entityId === entityId);
  const oneRic = scope === "ONE_RIC" || scope === "ONE_UNDERLYING";
  const rowScope =
    scope === "ONE_RIC"
      ? LimitScope.PerRic
      : scope === "ONE_UNDERLYING"
        ? LimitScope.Underlying
        : scope;
  const key = limitKeyOf(entityId, metric, oneRic ? ric.trim() : "");

  const values = { warnPct: +warnPct, soft: +soft, hardPct: +hardPct };
  const fieldError = (column: keyof typeof values, raw: string) =>
    raw.trim() === ""
      ? undefined
      : validateLimitSetupValue(column, values[column]);
  const invalid =
    !entityId ||
    soft.trim() === "" ||
    (oneRic && !ric.trim()) ||
    (["warnPct", "soft", "hardPct"] as const).some(
      (c) => validateLimitSetupValue(c, values[c]) !== undefined,
    );
  const duplicate = existingKeys.has(key);
  const error = duplicate
    ? `${entityId} already has this limit; edit it in the grid`
    : errorProp;

  const changeMetric = (next: LimitMetric) => {
    setMetric(next);
    setScope(LIMIT_METRIC_INFO[next].scope);
    setPeriod(LIMIT_METRIC_INFO[next].period);
  };

  const confirm = (): false => {
    if (invalid || duplicate) return false;
    onAdd({
      limitKey: key,
      entityId,
      metric,
      scope: rowScope,
      ric: oneRic ? ric.trim() : "",
      period,
      currency: LIMIT_METRIC_INFO[metric].unit === "USD" ? "USD" : "",
      warnPct: values.warnPct,
      soft: values.soft,
      hardPct: values.hardPct,
    });
    return false;
  };

  const pctOf = (pct: string) =>
    soft && Number.isFinite(+pct * +soft)
      ? `= ${formatLimit((+pct * +soft) / 100)}`
      : "";

  return (
    <Prompt
      className="tradingLimitsDialog tradingLimitsDialog-add"
      confirmButtonProps={{
        disabled: invalid || duplicate,
        label: "Add to changes",
      }}
      onClose={onClose}
      onConfirm={confirm}
      open
      title="Add limit"
    >
      <FormField>
        <FormFieldLabel>Applies to</FormFieldLabel>
        <Dropdown<string>
          aria-label="Applies to"
          bordered
          onSelectionChange={(_e: SyntheticEvent, [id]: string[]) => {
            if (id) setEntityId(id);
          }}
          selected={[entityId]}
          value={
            entity
              ? `${TYPE_LABEL[entity.entityType] ?? entity.entityType} · ${entity.entityId}`
              : ""
          }
        >
          {entities.map((e) => (
            <Option key={e.entityId} value={e.entityId}>
              {TYPE_LABEL[e.entityType] ?? e.entityType} · {e.entityId}
            </Option>
          ))}
        </Dropdown>
        <FormFieldHelperText>{entity?.path}</FormFieldHelperText>
      </FormField>
      <div className="tradingLimitsDialog-row">
        <FormField>
          <FormFieldLabel>Limit</FormFieldLabel>
          <Dropdown<LimitMetric>
            aria-label="Limit"
            bordered
            onSelectionChange={(_e: SyntheticEvent, [m]: LimitMetric[]) => {
              if (m) changeMetric(m);
            }}
            selected={[metric]}
            value={metricLabel(metric)}
          >
            {LIMIT_METRICS.map((m) => (
              <Option key={m} value={m}>
                {metricLabel(m)}
              </Option>
            ))}
          </Dropdown>
        </FormField>
        <FormField>
          <FormFieldLabel>Period</FormFieldLabel>
          <Dropdown<string>
            aria-label="Period"
            bordered
            onSelectionChange={(_e: SyntheticEvent, [p]: string[]) => {
              if (p) setPeriod(p);
            }}
            selected={[period]}
            value={periodLabel(period)}
          >
            {LIMIT_PERIODS.map((p) => (
              <Option key={p} value={p}>
                {periodLabel(p)}
              </Option>
            ))}
          </Dropdown>
        </FormField>
      </div>
      <FormField>
        <FormFieldLabel>Scope</FormFieldLabel>
        <ToggleButtonGroup
          aria-label="Scope"
          onChange={(e: SyntheticEvent<HTMLButtonElement>) =>
            setScope(e.currentTarget.value)
          }
          value={scope}
        >
          {scopesOf(metric).map((s) => (
            <ToggleButton key={s} value={s}>
              {SCOPE_CHOICE_LABEL[s] ?? s}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      </FormField>
      {oneRic ? (
        <FormField>
          <FormFieldLabel>
            {scope === "ONE_RIC" ? "RIC" : "Underlying"}
          </FormFieldLabel>
          <Input
            bordered
            inputProps={{
              "aria-label": scope === "ONE_RIC" ? "RIC" : "Underlying",
              onChange: (e) => setRic(e.target.value.toUpperCase()),
            }}
            value={ric}
          />
        </FormField>
      ) : null}
      <div className="tradingLimitsDialog-row">
        <FormField
          validationStatus={
            fieldError("warnPct", warnPct) ? "error" : undefined
          }
        >
          <FormFieldLabel>Warn at %</FormFieldLabel>
          <Input
            bordered
            inputProps={{
              "aria-label": "Warn at %",
              inputMode: "decimal",
              onChange: (e) => setWarnPct(e.target.value),
            }}
            value={warnPct}
          />
          <FormFieldHelperText>
            {fieldError("warnPct", warnPct) ?? pctOf(warnPct)}
          </FormFieldHelperText>
        </FormField>
        <FormField
          validationStatus={fieldError("soft", soft) ? "error" : undefined}
        >
          <FormFieldLabel>
            Limit ({LIMIT_METRIC_INFO[metric].unit})
          </FormFieldLabel>
          <Input
            bordered
            inputProps={{
              "aria-label": "Limit value",
              inputMode: "decimal",
              onChange: (e) => setSoft(e.target.value.replace(/,/g, "")),
            }}
            value={soft}
          />
          <FormFieldHelperText>{fieldError("soft", soft)}</FormFieldHelperText>
        </FormField>
        <FormField
          validationStatus={
            fieldError("hardPct", hardPct) ? "error" : undefined
          }
        >
          <FormFieldLabel>Hard at %</FormFieldLabel>
          <Input
            bordered
            inputProps={{
              "aria-label": "Hard at %",
              inputMode: "decimal",
              onChange: (e) => setHardPct(e.target.value),
            }}
            value={hardPct}
          />
          <FormFieldHelperText>
            {fieldError("hardPct", hardPct) ?? pctOf(hardPct)}
          </FormFieldHelperText>
        </FormField>
      </div>
      {error ? (
        <p className="tradingLimitsDialog-error" role="alert">
          {error}
        </p>
      ) : null}
      <p className="tradingLimits-muted">
        The limit is added to this session&apos;s changes and goes for approval
        with them.
      </p>
    </Prompt>
  );
};
