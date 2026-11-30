import {
  LIMIT_METRIC_INFO,
  type LimitMetric,
  limitTemplateIdOf,
} from "@heswell/trading-schemas";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  FormField,
  FormFieldHelperText,
  FormFieldLabel,
  Input,
} from "@salt-ds/core";
import { CsvUpload } from "@vuu-ui/vuu-table-extras";
import { Prompt } from "@vuu-ui/vuu-ui-controls";
import { Range } from "@vuu-ui/vuu-utils";
import { useEffect, useMemo, useState } from "react";
import { useTradingDataSource } from "../../data/useTradingDataSource";
import { confirmOnEnter } from "./LimitSetupParts";
import {
  defaultHardPct,
  LimitMetricFields,
  LimitValueFields,
  useLimitValues,
} from "./LimitValueFields";
import {
  LIMIT_TEMPLATE_CSV_COLUMNS,
  limitTemplateImportSchema,
  limitTemplateImportValidators,
  withTemplateImportKeys,
} from "./limitTemplateCsv";
import { useLimitsCss } from "./useLimitsCss";

// LimitTemplates' dialogs; not exported from the package.

/** New template, or Duplicate when `copyOf` names one. */
export const NewTemplateDialog = ({
  copyOf,
  error,
  existingIds,
  onClose,
  onCreate,
}: {
  copyOf?: string;
  error?: string;
  existingIds: ReadonlySet<string>;
  onClose: () => void;
  onCreate: (name: string) => void;
}) => {
  useLimitsCss();
  const [name, setName] = useState(copyOf ? `${copyOf} copy` : "");
  const id = limitTemplateIdOf(name);
  const exists = existingIds.has(id);
  const shownError = exists ? `${name.trim()} already exists` : error;
  const confirm = (): false => {
    if (id && !exists) onCreate(name.trim());
    return false;
  };
  return (
    <Prompt
      className="tradingLimitsDialog"
      confirmButtonProps={{
        disabled: !id || exists,
        label: copyOf ? "Duplicate and edit" : "Create and edit",
      }}
      onClose={onClose}
      onConfirm={confirm}
      onKeyDown={confirmOnEnter(confirm)}
      open
      title={copyOf ? `Duplicate ${copyOf}` : "New template"}
    >
      <FormField validationStatus={shownError ? "error" : undefined}>
        <FormFieldLabel>Name</FormFieldLabel>
        <Input
          bordered
          inputProps={{
            "aria-label": "Name",
            autoFocus: true,
            maxLength: 60,
            onChange: (e) => setName(e.target.value),
          }}
          value={name}
        />
        <FormFieldHelperText>{shownError}</FormFieldHelperText>
      </FormField>
    </Prompt>
  );
};

export interface TemplateLimitValues {
  metric: LimitMetric;
  period: string;
  warnPct: number;
  soft: number;
  hardPct: number;
}

/** Add a limit the template doesn't have to its edit session. */
export const AddTemplateLimitDialog = ({
  error,
  metrics,
  onAdd,
  onClose,
}: {
  error?: string;
  /** The limits the template doesn't have. */
  metrics: readonly LimitMetric[];
  onAdd: (limit: TemplateLimitValues) => void;
  onClose: () => void;
}) => {
  useLimitsCss();
  const [metric, setMetric] = useState(metrics[0]);
  const [period, setPeriod] = useState<string>(
    LIMIT_METRIC_INFO[metric].period,
  );
  const limitValues = useLimitValues(defaultHardPct(metric));
  const confirm = (): false => {
    if (!limitValues.invalid) {
      onAdd({ metric, period, ...limitValues.values });
    }
    return false;
  };
  return (
    <Prompt
      className="tradingLimitsDialog tradingLimitsDialog-add"
      confirmButtonProps={{
        disabled: limitValues.invalid,
        label: "Add to template",
      }}
      onClose={onClose}
      onConfirm={confirm}
      onKeyDown={confirmOnEnter(confirm)}
      open
      title="Add limit"
    >
      <LimitMetricFields
        metric={metric}
        metrics={metrics}
        onMetricChange={(next) => {
          setMetric(next);
          setPeriod(LIMIT_METRIC_INFO[next].period);
          limitValues.setField("hardPct", defaultHardPct(next));
        }}
        onPeriodChange={setPeriod}
        period={period}
      />
      <LimitValueFields metric={metric} state={limitValues} />
      {error ? (
        <p className="tradingLimitsDialog-error" role="alert">
          {error}
        </p>
      ) : null}
    </Prompt>
  );
};

/** Import CSV…: vuu's CSV upload on limitTemplateLimits. */
export const ImportTemplatesDialog = ({
  existingKeys,
  onClose,
  onImported,
}: {
  existingKeys: ReadonlySet<string>;
  onClose: () => void;
  /** The names of the templates in the file. */
  onImported: (names: string[]) => void;
}) => {
  useLimitsCss();
  // CsvUpload starts again when its schema or data source changes
  const schema = useMemo(limitTemplateImportSchema, []);
  // its own source: sessions need one that stays subscribed (see
  // useTradingDataSource), which useTradingRows' doesn't under StrictMode
  const source = withTemplateImportKeys(
    useTradingDataSource("limitTemplateLimits"),
  );
  useEffect(() => {
    if (source.status === "initialising") {
      void source.subscribe({ range: Range(0, 0) }, () => undefined);
    }
  }, [source]);
  const validators = useMemo(
    () => limitTemplateImportValidators(existingKeys),
    [existingKeys],
  );
  return (
    <Dialog
      className="tradingLimitsDialog"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <DialogHeader
        description="Makes new templates, or adds limits to one. Nothing is saved if any row has an error."
        header="Import templates"
      />
      <DialogContent>
        <CsvUpload
          dataSource={source}
          embedded
          importSchema={schema}
          onCancel={onClose}
          onClose={onClose}
          onImported={({ tableData: { columns, rows } }) => {
            const index = columns.indexOf("template");
            onImported([...new Set(rows.map((row) => String(row[index])))]);
          }}
          validators={validators}
        >
          <p className="tradingLimits-muted">
            Columns: {LIMIT_TEMPLATE_CSV_COLUMNS.join(", ")}
          </p>
        </CsvUpload>
      </DialogContent>
    </Dialog>
  );
};
