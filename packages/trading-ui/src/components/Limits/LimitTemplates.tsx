import {
  LIMIT_METRICS,
  LIMIT_PERIODS,
  LIMIT_SETUP_FIELD_LABEL,
  LIMIT_TEMPLATE_EDITABLE_COLUMNS,
  LIMIT_METRIC_INFO,
  limitTemplateIdOf,
  limitTemplateLimitKeyOf,
} from "@heswell/trading-schemas";
import { Button } from "@salt-ds/core";
import {
  useEditSession,
  useEditSessionState,
  useRowAction,
} from "@vuu-ui/vuu-data-editing";
import type { DataSource } from "@vuu-ui/vuu-data-types";
import {
  EditableTable,
  EditableTableContainer,
  useTableEditor,
} from "@vuu-ui/vuu-table-extras";
import type {
  ColumnDescriptor,
  TableCellRendererProps,
  TableConfig,
} from "@vuu-ui/vuu-table-types";
import { registerComponent } from "@vuu-ui/vuu-utils";
import cx from "clsx";
import {
  createContext,
  forwardRef,
  type HTMLAttributes,
  type KeyboardEvent,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { withSessionAddRowKey } from "../../data/sessionAddRowKey";
import { sendTradingRpc, whenSubscribed } from "../../data/tradingRpc";
import { useTradingDataSource } from "../../data/useTradingDataSource";
import { useTradingRows } from "../../data/useTradingRows";
import { downloadCsv } from "../../utils/csv";
import { filterString } from "../../utils/filters";
import { useStaleData } from "../StaleIndicator/useStaleData";
import { StatusTag } from "./LimitChangeParts";
import { limitRenderer } from "./LimitRenderers";
import {
  isDeleteRowsKey,
  type LimitSetupView,
  LimitSetupViewToggle,
  useHasSelection,
  useSessionCounts,
} from "./LimitSetupParts";
import {
  formatDate,
  formatSetupValue,
  LimitSetupRenderer,
  periodLabel,
  registerLimitSetupRenderers,
  scopeLabel,
} from "./LimitSetupRenderers";
import {
  AddTemplateLimitDialog,
  ImportTemplatesDialog,
  NewTemplateDialog,
  type TemplateLimitValues,
} from "./LimitTemplateDialogs";
import { limitErrorText } from "./limitErrors";
import { metricLabel } from "./limitFormat";
import { NEEDS_SUPERVISOR, roleProps } from "./limitRoles";
import { limitTemplatesToCsv } from "./limitTemplateCsv";
import { useLimitsCss } from "./useLimitsCss";

registerLimitSetupRenderers();

const classBase = "tradingLimitTemplates";
const NOTES_RENDERER = "trading.limit-template-notes";
const VALUE_RENDERER = "trading.limit-template-value";
const METRIC_RENDERER = "trading.limit-template-metric";
const SCOPE_RENDERER = "trading.limit-template-scope";

type Row = Record<string, unknown>;

/** The saved limits, by key, for the Notes of those being edited. */
const SavedLimits = createContext<ReadonlyMap<string, Row>>(new Map());

/** In an edit session: New, Remove, or the values before ("was 3,000,000"). */
const NotesCell = ({ dataRow }: TableCellRendererProps) => {
  const key = String(dataRow.templateLimitKey ?? "");
  const action = useRowAction(useEditSession(), key);
  const saved = useContext(SavedLimits).get(key);
  if (action === "addRow") return <StatusTag kind="new" label="New" />;
  if (action === "deleteRow") return <StatusTag kind="remove" label="Remove" />;
  if (action !== "editCell" || !saved) return null;
  const was = LIMIT_TEMPLATE_EDITABLE_COLUMNS.filter(
    (field) => String(dataRow[field]) !== String(saved[field]),
  ).map((field) => {
    const value =
      field === "period"
        ? periodLabel(saved[field])
        : formatSetupValue(field, saved[field]);
    return field === "soft"
      ? `was ${value}`
      : `${LIMIT_SETUP_FIELD_LABEL[field]} was ${value}`;
  });
  return <span className="tradingLimits-muted">{was.join(", ")}</span>;
};

// as limit setup's, without the columns (wasSoft, ric, ...) templates lack
const ValueCell = ({ column, dataRow }: TableCellRendererProps) => (
  <span className="tradingLimitSetup-value">
    {formatSetupValue(column.name, dataRow[column.name])}
  </span>
);
const MetricCell = ({ dataRow }: TableCellRendererProps) => (
  <span>{metricLabel(dataRow.metric)}</span>
);
const ScopeCell = ({ dataRow }: TableCellRendererProps) => (
  <span>{scopeLabel(dataRow.scope)}</span>
);
for (const [name, Cell] of [
  [NOTES_RENDERER, NotesCell],
  [VALUE_RENDERER, ValueCell],
  [METRIC_RENDERER, MetricCell],
  [SCOPE_RENDERER, ScopeCell],
] as const) {
  registerComponent(name, Cell, "cell-renderer", { userCanAssign: false });
}

const LIMIT_COLUMNS = [
  "templateLimitKey",
  "templateId",
  "template",
  "metric",
  "scope",
  "period",
  "warnPct",
  "soft",
  "hardPct",
  "currency",
];

const readOnly = { editable: false } as const;
const value = {
  align: "right",
  type: {
    name: "number",
    renderer: { name: VALUE_RENDERER },
  },
  editable: true,
  editor: { name: "input-cell" },
} as const;

/** The columns of a template's grid (the Templates board). */
export const LIMIT_TEMPLATE_COLUMNS: ColumnDescriptor[] = [
  {
    name: "metric",
    label: "Limit",
    width: 180,
    type: limitRenderer(METRIC_RENDERER),
    ...readOnly,
  },
  {
    name: "scope",
    label: "Scope",
    width: 120,
    type: limitRenderer(SCOPE_RENDERER),
    ...readOnly,
  },
  {
    name: "period",
    label: "Period",
    width: 110,
    type: limitRenderer(LimitSetupRenderer.Period),
    editable: true,
    editor: { name: "dropdown-cell", values: [...LIMIT_PERIODS] },
  },
  { name: "warnPct", label: "Warn %", width: 80, ...value },
  { name: "soft", label: "Limit", width: 130, ...value },
  { name: "hardPct", label: "Hard %", width: 80, ...value },
  {
    name: "currency",
    label: "Unit",
    width: 60,
    type: limitRenderer(LimitSetupRenderer.Unit),
    ...readOnly,
  },
  {
    name: "template",
    label: "Notes",
    width: 220,
    type: limitRenderer(NOTES_RENDERER),
    ...readOnly,
  },
  { name: "templateLimitKey", hidden: true, ...readOnly },
  { name: "templateId", hidden: true, ...readOnly },
];

const TABLE_CONFIG: TableConfig = {
  columnDefaultWidth: 100,
  columns: LIMIT_TEMPLATE_COLUMNS,
  rowSeparators: true,
};
const UNDO_COLUMN = { label: "", width: 70 };
const CONFIRM_DISCARD = {
  className: "tradingLimitsDialog",
  confirmButtonLabel: "Discard",
  message: "Discard the changes to this template?",
  title: "Discard changes?",
};

/** Asks LimitSetup to apply a template in a limits edit session. */
export interface ApplyTemplateTarget {
  templateId: string;
  entityIds: readonly string[];
}

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** The accounts a template was applied to, compared with it now. */
const UsedBy = ({
  denied,
  disabled,
  onApply,
  templateId,
}: {
  /** Why the user's role can't apply it, if it can't. */
  denied?: string;
  disabled: boolean;
  onApply?: (entityId: string) => void;
  templateId: string;
}) => {
  const { rows } = useTradingRows("limitTemplateUses", {
    filter: `templateId = ${filterString(templateId)}`,
    rowCount: 1_000,
    sort: { sortDefs: [{ column: "entityId", sortType: "A" }] },
  });
  return (
    <section aria-label="Used by" className={`${classBase}-uses`}>
      <h4>
        Used by{" "}
        <small className="tradingLimits-muted">
          · {rows.length === 0 ? "not used" : plural(rows.length, "account")} ·
          copying is one-off: a changed template doesn&apos;t change accounts
          until you apply it again
        </small>
      </h4>
      <div className="tradingLimitChanges">
        <table>
          <thead>
            <tr>
              <th>Account</th>
              <th>Name</th>
              <th>Desk</th>
              <th>Applied</th>
              <th>Compared with this template</th>
              <th>
                <span className="tradingLimits-srOnly">Apply</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((use) => {
              const counts = [
                [use.missing, "missing"],
                [use.differ, "differ"],
                [use.locked, "locked"],
              ]
                .filter(([n]) => Number(n) > 0)
                .map(([n, label]) => `${n} ${label}`);
              const entityId = String(use.entityId);
              const differences = String(use.differences ?? "")
                .split(",")
                .filter(Boolean)
                .map(metricLabel)
                .join(", ");
              return (
                <tr key={use.$key}>
                  <td>{entityId}</td>
                  <td>{String(use.name)}</td>
                  <td>{String(use.parentId)}</td>
                  <td>
                    {formatDate(Number(use.appliedAt))} by{" "}
                    {String(use.appliedBy)}
                  </td>
                  <td title={differences}>
                    {counts.length === 0 ? (
                      <StatusTag kind="new" label="Same" />
                    ) : (
                      <StatusTag kind="temporary" label={counts.join(" · ")} />
                    )}{" "}
                    <span className="tradingLimits-muted">{differences}</span>
                  </td>
                  <td>
                    {onApply ? (
                      <Button
                        {...roleProps(denied, disabled)}
                        appearance="transparent"
                        aria-label={`Apply to ${entityId}…`}
                        onClick={() => onApply(entityId)}
                      >
                        Apply…
                      </Button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
};

interface TemplateEditorProps {
  /** Why the user's role can't change or apply it, if it can't. */
  denied?: string;
  name: string;
  /** Start editing once the template has loaded (a new one). */
  editOnOpen: boolean;
  onApply?: (target: ApplyTemplateTarget) => void;
  onEditingChange: (editing: boolean) => void;
  savedLimits: ReadonlyMap<string, Row>;
  templateId: string;
}

interface TemplateEditorContentProps extends TemplateEditorProps {
  error: string;
  setError: (error: string) => void;
  source: DataSource;
}

const TemplateEditorContent = ({
  denied,
  editOnOpen,
  error,
  name,
  onApply,
  onEditingChange,
  savedLimits,
  setError,
  source,
  templateId,
}: TemplateEditorContentProps) => {
  const { staleProps } = useStaleData();
  const { cancel, isEditing, save, startEdit } = useTableEditor();
  const editSession = useEditSession(true);
  const { canCancel, canSave, editState, inEditMode } =
    useEditSessionState(editSession);
  const { changed, invalid } = useSessionCounts(editSession);
  const hasSelection = useHasSelection(editSession.sessionDataSource);
  const inSession = isEditing && (inEditMode || canCancel);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    onEditingChange(isEditing);
    if (!isEditing) setAdding(false);
  }, [isEditing, onEditingChange]);

  // an edit session needs the source's viewport
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on opening
  useEffect(() => {
    if (!editOnOpen) return;
    let open = true;
    whenSubscribed(source, "createLimitTemplate").then(
      () => open && startEdit(),
      (err: unknown) => open && setError(limitErrorText(err)),
    );
    return () => {
      open = false;
    };
  }, []);

  const taken = new Set(
    [...savedLimits.keys(), ...changed].filter((key) =>
      key.startsWith(`${templateId}:`),
    ),
  );
  const addable = LIMIT_METRICS.filter(
    (metric) => !taken.has(limitTemplateLimitKeyOf(templateId, metric)),
  );

  const addLimit = ({ metric, ...values }: TemplateLimitValues) => {
    setError("");
    editSession
      .addRow({
        templateLimitKey: limitTemplateLimitKeyOf(templateId, metric),
        templateId,
        template: name,
        metric,
        scope: LIMIT_METRIC_INFO[metric].scope,
        currency: "USD",
        ...values,
      })
      .then((result) => {
        if (result.type === "ERROR_RESULT") setError(result.errorMessage);
        else setAdding(false);
      })
      .catch((err: unknown) => setError(limitErrorText(err)));
  };

  const remove = () => {
    setError("");
    editSession
      .deleteSelectedRows()
      .then((result) => {
        if (result.type === "ERROR_RESULT") setError(result.errorMessage);
      })
      .catch((err: unknown) => setError(limitErrorText(err)));
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (!inSession || !hasSelection || !isDeleteRowsKey(e)) return;
    e.preventDefault();
    remove();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Delete from the grid's rows (keyboard-first), bubbled up
    <div
      className={cx(`${classBase}-editor`, {
        "tradingLimitSetup-editing": inSession,
      })}
      data-testid="trading-limit-template"
      onKeyDown={handleKeyDown}
    >
      <div
        className={cx("tradingLimits-toolbar", {
          "tradingLimitSetup-sessionBar": inSession,
        })}
      >
        <h3>{name}</h3>
        {inSession ? (
          <>
            <span data-testid="template-session">
              Editing template · {plural(changed.length, "change")}
              {invalid > 0 ? ` · ${invalid} not valid` : ""}
            </span>
            <span className="tradingLimits-spacer" />
            <Button
              appearance="bordered"
              disabled={!hasSelection}
              onClick={remove}
              sentiment="neutral"
            >
              Remove
            </Button>
            <Button
              appearance="bordered"
              disabled={addable.length === 0}
              onClick={() => {
                setError("");
                setAdding(true);
              }}
              sentiment="neutral"
            >
              Add limit
            </Button>
            <Button
              appearance="transparent"
              onClick={() => void cancel()}
              sentiment="neutral"
            >
              Discard
            </Button>
            <Button
              appearance="bordered"
              disabled={!canSave}
              onClick={() => {
                setError("");
                void save();
              }}
              sentiment="neutral"
            >
              Save template{editState === "stale" ? " (force)" : ""}
            </Button>
          </>
        ) : (
          <>
            <span className="tradingLimits-spacer" />
            <Button
              {...roleProps(denied, isEditing)}
              appearance="bordered"
              onClick={() => {
                setError("");
                startEdit();
              }}
              sentiment="neutral"
            >
              Edit template
            </Button>
          </>
        )}
        {onApply ? (
          <Button
            onClick={() => onApply({ templateId, entityIds: [] })}
            sentiment="accented"
            title={
              isEditing ? "Save or discard the template's changes first" : ""
            }
            {...roleProps(denied, isEditing || savedLimits.size === 0)}
          >
            Apply to accounts…
          </Button>
        ) : null}
      </div>
      {error && !adding ? (
        <p className="tradingLimitsDialog-error" role="alert">
          {error}
        </p>
      ) : null}
      <div
        {...staleProps}
        className={cx("tradingLimits-table", staleProps.className)}
      >
        <EditableTable
          allowSelectAll={false}
          config={TABLE_CONFIG}
          undoColumn={UNDO_COLUMN}
        />
      </div>
      <UsedBy
        denied={denied}
        disabled={isEditing}
        onApply={
          onApply
            ? (entityId) => onApply({ templateId, entityIds: [entityId] })
            : undefined
        }
        templateId={templateId}
      />
      {adding && addable.length > 0 ? (
        <AddTemplateLimitDialog
          error={error}
          metrics={addable}
          onAdd={addLimit}
          onClose={() => setAdding(false)}
        />
      ) : null}
    </div>
  );
};

/** One template, with its own data source and edit session. */
const TemplateEditor = (props: TemplateEditorProps) => {
  const [error, setError] = useState("");
  const handleEditError = useCallback((err: Error) => {
    setError(err.message);
  }, []);
  const source = useTradingDataSource("limitTemplateLimits", {
    columns: LIMIT_COLUMNS,
    filterSpec: { filter: `templateId = ${filterString(props.templateId)}` },
  });
  return (
    <SavedLimits.Provider value={props.savedLimits}>
      <EditableTableContainer
        allowDelete
        confirmDiscard={CONFIRM_DISCARD}
        dataSource={withSessionAddRowKey(source)}
        onError={handleEditError}
      >
        <TemplateEditorContent
          {...props}
          error={error}
          setError={setError}
          source={source}
        />
      </EditableTableContainer>
    </SavedLimits.Provider>
  );
};

export interface LimitTemplatesProps
  extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  /** Whether the user is a supervisor. False disables changing and applying templates. Default true. */
  canSupervise?: boolean;
  defaultTemplateId?: string;
  /** Apply a template; without it there are no Apply buttons. */
  onApply?: (target: ApplyTemplateTarget) => void;
  /** Shows the Limits | Templates toggle. */
  onViewChange?: (view: LimitSetupView) => void;
}

/**
 * Limit templates (the Templates board): the list of templates, the
 * selected one's limits, and the accounts it was applied to. A template is
 * edited in its own session, and saving it needs no approval: it changes no
 * account. Finish editing one (save or discard) to move to another.
 */
export const LimitTemplates = forwardRef<HTMLDivElement, LimitTemplatesProps>(
  function LimitTemplates(
    {
      canSupervise = true,
      className,
      defaultTemplateId,
      onApply,
      onViewChange,
      ...htmlAttributes
    },
    ref,
  ) {
    useLimitsCss();
    const { connectionState } = useStaleData();
    const [selectedId, setSelectedId] = useState(defaultTemplateId);
    /** The template to edit as soon as it opens: one just made. */
    const [newId, setNewId] = useState<string>();
    const [editing, setEditing] = useState(false);
    const [dialog, setDialog] = useState<"new" | "duplicate" | "import">();
    const [error, setError] = useState("");
    const denied = canSupervise ? undefined : NEEDS_SUPERVISOR;

    const templates = useTradingRows("limitTemplates", {
      rowCount: 1_000,
      sort: { sortDefs: [{ column: "name", sortType: "A" }] },
    });
    // every template's limits: what a file exports, and an import can't repeat
    const all = useTradingRows("limitTemplateLimits", {
      columns: LIMIT_COLUMNS,
      rowCount: 10_000,
      sort: {
        sortDefs: [
          { column: "template", sortType: "A" },
          { column: "metric", sortType: "A" },
        ],
      },
    });
    const existingKeys = useMemo(
      () => new Set(all.rows.map((row) => String(row.templateLimitKey))),
      [all.rows],
    );
    const selected =
      templates.rows.find((t) => t.templateId === selectedId) ??
      (selectedId === undefined || selectedId !== newId
        ? templates.rows[0]
        : undefined);
    const templateId = selected ? String(selected.templateId) : "";
    // keep the first one open if another comes to sort before it
    useEffect(() => {
      if (selectedId === undefined && templateId) setSelectedId(templateId);
    }, [selectedId, templateId]);
    const savedLimits = useMemo(
      () =>
        new Map(
          all.rows
            .filter((row) => row.templateId === templateId)
            .map((row) => [String(row.templateLimitKey), row as Row]),
        ),
      [all.rows, templateId],
    );

    const open = (next: "new" | "duplicate" | "import") => {
      setError("");
      setDialog(next);
    };

    const create = (name: string) => {
      setError("");
      sendTradingRpc(
        templates.dataSource,
        "createLimitTemplate",
        dialog === "duplicate" ? { name, copyOf: templateId } : { name },
        { connectionState },
      )
        .then((created) => {
          setNewId(created.templateId);
          setSelectedId(created.templateId);
          setDialog(undefined);
        })
        .catch((err: unknown) => setError(limitErrorText(err)));
    };

    return (
      <div
        {...htmlAttributes}
        className={cx("tradingLimits", classBase, className)}
        data-testid="trading-limit-templates"
        ref={ref}
      >
        <div className="tradingLimits-toolbar">
          {onViewChange ? (
            <LimitSetupViewToggle
              disabled={editing}
              onChange={onViewChange}
              value="templates"
            />
          ) : null}
          {denied ? (
            <span className="tradingLimits-muted">
              Read-only. Changing or applying templates needs the
              trading-supervisor role.
            </span>
          ) : null}
          <span className="tradingLimits-spacer" />
          <Button
            {...roleProps(denied, editing)}
            appearance="bordered"
            onClick={() => open("new")}
            sentiment="neutral"
          >
            New template
          </Button>
          <Button
            {...roleProps(denied, editing || !selected)}
            appearance="bordered"
            onClick={() => open("duplicate")}
            sentiment="neutral"
          >
            Duplicate
          </Button>
          <Button
            {...roleProps(denied, editing || connectionState !== "connected")}
            appearance="bordered"
            onClick={() => open("import")}
            sentiment="neutral"
          >
            Import CSV…
          </Button>
          <Button
            appearance="bordered"
            disabled={all.rows.length === 0}
            onClick={() =>
              downloadCsv("limit-templates.csv", limitTemplatesToCsv(all.rows))
            }
            sentiment="neutral"
          >
            Export CSV
          </Button>
        </div>
        <div className={`tradingLimits-split ${classBase}-split`}>
          <nav aria-label="Templates" className={`${classBase}-list`}>
            <h4>Templates</h4>
            {templates.rows.map((t) => {
              const id = String(t.templateId);
              const isSelected = id === templateId;
              const accounts = Number(t.accounts);
              return (
                <button
                  aria-current={isSelected || undefined}
                  className={`${classBase}-item`}
                  disabled={editing && !isSelected}
                  key={id}
                  onClick={() => {
                    setNewId(undefined);
                    setSelectedId(id);
                  }}
                  type="button"
                >
                  <b>{String(t.name)}</b>
                  <small>
                    {plural(Number(t.limits), "limit")} ·{" "}
                    {accounts > 0 ? plural(accounts, "account") : "not used"}
                    {isSelected && editing ? " · editing" : ""}
                  </small>
                </button>
              );
            })}
          </nav>
          {selected ? (
            <TemplateEditor
              denied={denied}
              editOnOpen={templateId === newId}
              key={templateId}
              name={String(selected.name)}
              onApply={onApply}
              onEditingChange={setEditing}
              savedLimits={savedLimits}
              templateId={templateId}
            />
          ) : templates.loaded ? (
            <p className="tradingLimits-muted">No templates yet</p>
          ) : null}
        </div>
        <div className="tradingLimits-footer">
          Saving a template applies nothing. Applying it adds the differences to
          a limits edit session, which goes for approval as usual.
        </div>
        {dialog === "new" || dialog === "duplicate" ? (
          <NewTemplateDialog
            copyOf={
              dialog === "duplicate" ? String(selected?.name ?? "") : undefined
            }
            error={error}
            existingIds={
              new Set(templates.rows.map((t) => String(t.templateId)))
            }
            onClose={() => setDialog(undefined)}
            onCreate={create}
          />
        ) : null}
        {dialog === "import" ? (
          <ImportTemplatesDialog
            existingKeys={existingKeys}
            onClose={() => setDialog(undefined)}
            onImported={([first]) => {
              if (!first) return;
              setNewId(undefined);
              setSelectedId(limitTemplateIdOf(first));
            }}
          />
        ) : null}
      </div>
    );
  },
);
