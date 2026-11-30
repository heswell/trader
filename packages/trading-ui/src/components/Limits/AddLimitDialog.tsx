import {
  LIMIT_METRIC_INFO,
  LIMIT_METRICS,
  type LimitMetric,
  LimitScope,
  limitKeyOf,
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
import { confirmOnEnter } from "./LimitSetupParts";
import { SCOPE_LABEL } from "./LimitSetupRenderers";
import {
  LimitMetricFields,
  LimitValueFields,
  useLimitValues,
} from "./LimitValueFields";
import { useLimitsCss } from "./useLimitsCss";

export interface LimitEntityOption {
  entityId: string;
  entityType: string;
  /** The entity above it: an account's desk. */
  parentId?: string;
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
  const limitValues = useLimitValues();
  const entity = entities.find((e) => e.entityId === entityId);
  const oneRic = scope === "ONE_RIC" || scope === "ONE_UNDERLYING";
  const rowScope =
    scope === "ONE_RIC"
      ? LimitScope.PerRic
      : scope === "ONE_UNDERLYING"
        ? LimitScope.Underlying
        : scope;
  const key = limitKeyOf(entityId, metric, oneRic ? ric.trim() : "");

  const invalid = !entityId || (oneRic && !ric.trim()) || limitValues.invalid;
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
      ...limitValues.values,
    });
    return false;
  };

  return (
    <Prompt
      className="tradingLimitsDialog tradingLimitsDialog-add"
      confirmButtonProps={{
        disabled: invalid || duplicate,
        label: "Add to changes",
      }}
      onClose={onClose}
      onConfirm={confirm}
      onKeyDown={confirmOnEnter(confirm)}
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
      <LimitMetricFields
        metric={metric}
        metrics={LIMIT_METRICS}
        onMetricChange={changeMetric}
        onPeriodChange={setPeriod}
        period={period}
      />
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
      <LimitValueFields metric={metric} state={limitValues} />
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
