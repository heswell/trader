import {
  LIMIT_METRIC_INFO,
  LIMIT_PERIODS,
  type LimitMetric,
  LimitScope,
  validateLimitSetupValue,
} from "@heswell/trading-schemas";
import {
  Dropdown,
  FormField,
  FormFieldHelperText,
  FormFieldLabel,
  Input,
  Option,
} from "@salt-ds/core";
import { type SyntheticEvent, useState } from "react";
import { formatLimit, periodLabel } from "./LimitSetupRenderers";
import { metricLabel } from "./limitFormat";

// Fields shared by Add limit (setup and templates); not exported from the
// package.

type Field = "warnPct" | "soft" | "hardPct";

/** Warn %, the limit and Hard % as typed, and whether they can be saved. */
export const useLimitValues = (hardPct = "110") => {
  const [raw, setRaw] = useState({ warnPct: "80", soft: "", hardPct });
  const errorOf = (field: Field) =>
    raw[field].trim() === ""
      ? undefined
      : validateLimitSetupValue(field, +raw[field]);
  return {
    raw,
    setField: (field: Field, value: string) =>
      setRaw((current) => ({ ...current, [field]: value })),
    errorOf,
    values: { warnPct: +raw.warnPct, soft: +raw.soft, hardPct: +raw.hardPct },
    invalid: (["warnPct", "soft", "hardPct"] as const).some(
      (f) => raw[f].trim() === "" || errorOf(f) !== undefined,
    ),
  };
};

/** The usual Hard % of a metric: no margin on a limit for each order. */
export const defaultHardPct = (metric: LimitMetric) =>
  LIMIT_METRIC_INFO[metric].scope === LimitScope.PerOrder ? "100" : "110";

export const LimitValueFields = ({
  metric,
  state: { errorOf, raw, setField },
}: {
  metric: LimitMetric;
  state: ReturnType<typeof useLimitValues>;
}) => {
  const levelOf = (pct: string) =>
    raw.soft && Number.isFinite(+pct * +raw.soft)
      ? `= ${formatLimit((+pct * +raw.soft) / 100)}`
      : "";
  const field = (name: Field, label: string, ariaLabel: string) => (
    <FormField validationStatus={errorOf(name) ? "error" : undefined}>
      <FormFieldLabel>{label}</FormFieldLabel>
      <Input
        bordered
        inputProps={{
          "aria-label": ariaLabel,
          inputMode: "decimal",
          onChange: (e) => setField(name, e.target.value.replace(/,/g, "")),
        }}
        value={raw[name]}
      />
      <FormFieldHelperText>
        {errorOf(name) ?? (name === "soft" ? "" : levelOf(raw[name]))}
      </FormFieldHelperText>
    </FormField>
  );
  return (
    <div className="tradingLimitsDialog-row">
      {field("warnPct", "Warn at %", "Warn at %")}
      {field(
        "soft",
        `Limit (${LIMIT_METRIC_INFO[metric].unit})`,
        "Limit value",
      )}
      {field("hardPct", "Hard at %", "Hard at %")}
    </div>
  );
};

/** The Limit and Period dropdowns. */
export const LimitMetricFields = ({
  metric,
  metrics,
  onMetricChange,
  onPeriodChange,
  period,
}: {
  metric: LimitMetric;
  metrics: readonly LimitMetric[];
  onMetricChange: (metric: LimitMetric) => void;
  onPeriodChange: (period: string) => void;
  period: string;
}) => (
  <div className="tradingLimitsDialog-row">
    <FormField>
      <FormFieldLabel>Limit</FormFieldLabel>
      <Dropdown<LimitMetric>
        aria-label="Limit"
        bordered
        onSelectionChange={(_e: SyntheticEvent, [m]: LimitMetric[]) => {
          if (m) onMetricChange(m);
        }}
        selected={[metric]}
        value={metricLabel(metric)}
      >
        {metrics.map((m) => (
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
          if (p) onPeriodChange(p);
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
);
