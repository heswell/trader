import {
  ChangeSetStatus,
  LIMIT_PERIODS,
  LIMIT_SETUP_EDITABLE_COLUMNS,
  LIMIT_SETUP_FIELD_LABEL,
  type LimitSetupField,
  LimitSetupStatus,
  type LimitTemplateComparison,
  type LimitTemplateLimit,
  limitCapBreachText,
  newCapBreaches,
} from "@heswell/trading-schemas";
import { Button, ToggleButton, ToggleButtonGroup } from "@salt-ds/core";
import { useOptionalAuthenticatedUser } from "@vuu-ui/core";
import {
  type ConfirmSubmitContext,
  type EditSession,
  useEditSession,
  useEditSessionState,
} from "@vuu-ui/vuu-data-editing";
import type { DataSource } from "@vuu-ui/vuu-data-types";
import {
  EditableTable,
  EditableTableContainer,
  type PromptRequest,
  usePromptRequest,
  useTableEditor,
} from "@vuu-ui/vuu-table-extras";
import type { ColumnDescriptor, TableConfig } from "@vuu-ui/vuu-table-types";
import cx from "clsx";
import {
  forwardRef,
  type HTMLAttributes,
  type KeyboardEvent,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { withSessionAddRowKey } from "../../data/sessionAddRowKey";
import { sendTradingRpc, whenSubscribed } from "../../data/tradingRpc";
import { useTradingDataSource } from "../../data/useTradingDataSource";
import { useTradingRows } from "../../data/useTradingRows";
import { useStaleData } from "../StaleIndicator/useStaleData";
import { AddLimitDialog, type LimitEntityOption } from "./AddLimitDialog";
import {
  ApplyLimitTemplateDialog,
  type LimitTemplateOption,
} from "./ApplyLimitTemplateDialog";
import {
  ApproveLimitChangesDialog,
  type PendingChangeSet,
} from "./ApproveLimitChangesDialog";
import {
  LimitRenderer,
  limitRenderer,
  registerLimitRenderers,
} from "./LimitRenderers";
import {
  isDeleteRowsKey,
  type LimitSetupLayout,
  LimitSetupLayoutToggle,
  type LimitSetupView,
  LimitSetupViewToggle,
  useHasSelection,
  useSessionCounts,
} from "./LimitSetupParts";
import {
  formatSetupValue,
  LIMIT_SETUP_LOCKED_ROWS,
  LimitSetupRenderer,
  registerLimitSetupRenderers,
} from "./LimitSetupRenderers";
import { LimitSetupTree, type LimitTreeEditing } from "./LimitSetupTree";
import {
  type LimitChangeRow,
  SaveLimitChangesDialog,
} from "./SaveLimitChangesDialog";
import { type ApplyTemplateTarget, LimitTemplates } from "./LimitTemplates";
import { limitErrorText } from "./limitErrors";
import { limitLabel } from "./limitFormat";
import {
  changedLimitValues,
  keyParts,
  listValueChanges,
  type SetupRow,
  setupLimitValues,
} from "./limitSessionSync";
import type { LimitTreeState } from "./limitTreeText";
import { applyTemplatePlan, sessionLimitOf } from "./limitTemplateSession";
import { NEEDS_SUPERVISOR, roleProps } from "./limitRoles";
import { useLimitsCss } from "./useLimitsCss";

registerLimitRenderers();
registerLimitSetupRenderers();

const classBase = "tradingLimitSetup";

export type LimitSetupShow = "all" | "pending" | "temporary";

const SHOW_FILTER: Record<LimitSetupShow, string> = {
  all: "",
  pending: `status = "${LimitSetupStatus.Pending}"`,
  temporary: `status = "${LimitSetupStatus.Temporary}"`,
};

const TREE_FILTER: Record<LimitSetupShow, string> = {
  all: "",
  pending: "pending > 0",
  temporary: "temporary > 0",
};

const COLUMNS = [
  "limitKey",
  "entityId",
  "entityType",
  "parentId",
  "metric",
  "scope",
  "ric",
  "period",
  "warnPct",
  "soft",
  "hardPct",
  "warning",
  "hard",
  "currency",
  "effectiveFrom",
  "effectiveTo",
  "owner",
  "status",
  "changeSetId",
  "pendingAction",
  "wasWarnPct",
  "wasSoft",
  "wasHardPct",
  "temporaryUntil",
  "note",
];

/** warnPct, soft, hardPct: number (so the cell editor commits numbers). */
const setupValue = {
  name: "number" as const,
  renderer: { name: LimitSetupRenderer.Value },
};
const amount = {
  name: "number" as const,
  formatting: { decimals: 0, useLocaleString: true },
};
const readOnly = { editable: false } as const;
const inputCell = { editable: true, editor: { name: "input-cell" } } as const;

/**
 * The setup grid's columns (the Setup board). In an edit session Warn %,
 * Limit, Hard %, Period and Owner are edited in the cell; the rest are
 * read-only.
 */
export const LIMIT_SETUP_COLUMNS: ColumnDescriptor[] = [
  { name: "entityId", label: "Entity", width: 100, ...readOnly },
  {
    name: "metric",
    label: "Limit",
    width: 150,
    type: limitRenderer(LimitRenderer.Metric),
    ...readOnly,
  },
  {
    name: "scope",
    label: "Scope",
    width: 110,
    type: limitRenderer(LimitSetupRenderer.Scope),
    ...readOnly,
  },
  {
    name: "period",
    label: "Period",
    width: 100,
    type: limitRenderer(LimitSetupRenderer.Period),
    editable: true,
    editor: { name: "dropdown-cell", values: [...LIMIT_PERIODS] },
  },
  {
    name: "warnPct",
    label: "Warn %",
    align: "right",
    width: 80,
    type: setupValue,
    ...inputCell,
  },
  {
    name: "soft",
    label: "Limit",
    align: "right",
    width: 130,
    type: setupValue,
    ...inputCell,
  },
  {
    name: "hardPct",
    label: "Hard %",
    align: "right",
    width: 80,
    type: setupValue,
    ...inputCell,
  },
  {
    name: "hard",
    label: "Hard at",
    align: "right",
    width: 100,
    type: amount,
    ...readOnly,
  },
  {
    name: "currency",
    label: "Unit",
    width: 50,
    type: limitRenderer(LimitSetupRenderer.Unit),
    ...readOnly,
  },
  {
    name: "effectiveFrom",
    label: "Effective",
    width: 90,
    type: limitRenderer(LimitSetupRenderer.Effective),
    ...readOnly,
  },
  { name: "owner", label: "Owner", width: 90, ...inputCell },
  {
    name: "status",
    label: "Status",
    width: 230,
    type: limitRenderer(LimitSetupRenderer.Status),
    ...readOnly,
  },
  // the renderers read these; hidden
  { name: "limitKey", hidden: true, ...readOnly },
  { name: "ric", hidden: true, ...readOnly },
  { name: "effectiveTo", hidden: true, ...readOnly },
  { name: "pendingAction", hidden: true, ...readOnly },
  { name: "note", hidden: true, ...readOnly },
  { name: "wasWarnPct", hidden: true, ...readOnly },
  { name: "wasSoft", hidden: true, ...readOnly },
  { name: "wasHardPct", hidden: true, ...readOnly },
];

const TABLE_CONFIG: TableConfig = {
  columnDefaultWidth: 100,
  columns: LIMIT_SETUP_COLUMNS,
  rowClassNameGenerators: [LIMIT_SETUP_LOCKED_ROWS],
  rowSeparators: true,
};
const UNDO_COLUMN = { label: "", width: 70 };
const CONFIRM_DISCARD = {
  className: "tradingLimitsDialog",
  confirmButtonLabel: "Discard",
  message: "Discard this session's changes? Nothing goes for approval.",
  title: "Discard changes?",
};

const isLocked = (row?: { status?: unknown }) =>
  row?.status === LimitSetupStatus.Pending ||
  row?.status === LimitSetupStatus.Temporary;

/**
 * Marks the selected rows for removal. EditableTable can't stop locked rows
 * being selected, so their removal is undone; returns their keys. (The OMS
 * would refuse the whole save.)
 */
export const removeSelectedLimits = async (
  editSession: Pick<
    EditSession,
    "changedRowKeys" | "deleteSelectedRows" | "getRowAction" | "undoRowChange"
  >,
  isLockedKey: (limitKey: string) => boolean,
): Promise<string[]> => {
  const result = await editSession.deleteSelectedRows();
  if (result.type === "ERROR_RESULT") throw Error(result.errorMessage);
  const locked = editSession.changedRowKeys.filter(
    (key) => editSession.getRowAction(key) === "deleteRow" && isLockedKey(key),
  );
  for (const key of locked) {
    const undone = await editSession.undoRowChange(key, "deleteRow");
    if (undone?.type === "ERROR_RESULT") throw Error(undone.errorMessage);
  }
  return locked;
};

/**
 * The session's changes, as listed in the Save for approval dialog. `rows`
 * has the limits and the rows added in the session, by key.
 */
export const sessionChangeRows = (
  editSession: Pick<
    EditSession,
    "changedRowKeys" | "getRowAction" | "getEditedValues"
  >,
  rows: ReadonlyMap<string, SetupRow>,
): LimitChangeRow[] => {
  const out: LimitChangeRow[] = [];
  for (const limitKey of editSession.changedRowKeys) {
    const action = editSession.getRowAction(limitKey);
    const row = rows.get(limitKey);
    const { entityId, metric, ric } = keyParts(limitKey);
    const base = {
      limitKey,
      entityId,
      label: limitLabel(row?.metric ?? metric, row?.ric ?? ric),
    };
    if (action === "deleteRow") {
      out.push({
        ...base,
        action: "REMOVE",
        field: "",
        was: formatSetupValue("soft", row?.soft),
        now: "",
      });
      continue;
    }
    const edited = editSession.getEditedValues(limitKey);
    if (action === "addRow") {
      out.push({
        ...base,
        action: "NEW",
        field: "",
        was: "",
        now: formatSetupValue("soft", Number(edited.soft ?? row?.soft)),
      });
      continue;
    }
    for (const field of LIMIT_SETUP_EDITABLE_COLUMNS) {
      if (!(field in edited)) continue;
      const fmt = (v: unknown) =>
        field === "warnPct" || field === "soft" || field === "hardPct"
          ? formatSetupValue(field, typeof v === "string" ? Number(v) : v)
          : String(v ?? "");
      out.push({
        ...base,
        action: "EDIT",
        field: LIMIT_SETUP_FIELD_LABEL[field as LimitSetupField],
        was: fmt(row?.[field]),
        now: fmt(edited[field]),
      });
    }
  }
  return out;
};

export interface LimitSetupProps extends HTMLAttributes<HTMLDivElement> {
  /** Whether the user is a supervisor. False disables changing limits and templates. Default true. */
  canSupervise?: boolean;
  /** Start with the limits as a list (default) or a tree of entities. */
  defaultLayout?: LimitSetupLayout;
  defaultShow?: LimitSetupShow;
  /** Start on the limits (default) or the templates. */
  defaultView?: LimitSetupView;
  /** The signed-in user (default: the authenticated user). */
  user?: string;
}

interface LimitSetupListProps extends Omit<LimitSetupProps, "defaultView"> {
  /** Start a session and apply this template. */
  applyTarget?: ApplyTemplateTarget;
  onViewChange: (view: LimitSetupView) => void;
}

interface LimitSetupContentProps extends LimitSetupListProps {
  error: string;
  /** Save asking for a reason: the container's confirmSubmit. */
  saveRequest?: PromptRequest<ConfirmSubmitContext>;
  setError: (error: string) => void;
  settleSave: (confirmed: boolean) => void;
  source: DataSource;
}

/** What LimitSetup's EditableTableContainer holds. */
const LimitSetupContent = forwardRef<HTMLDivElement, LimitSetupContentProps>(
  function LimitSetupContent(
    {
      applyTarget: initialApplyTarget,
      canSupervise = true,
      className,
      defaultLayout = "list",
      defaultShow = "all",
      error,
      onViewChange,
      saveRequest,
      setError,
      settleSave,
      source,
      user: userProp,
      ...htmlAttributes
    },
    ref,
  ) {
    const authenticated = useOptionalAuthenticatedUser();
    const user = userProp ?? authenticated?.userName;
    const supervisorOnly = canSupervise ? undefined : NEEDS_SUPERVISOR;
    const { connectionState, staleProps } = useStaleData();
    const { cancel, isEditing, save, startEdit } = useTableEditor();
    const editSession = useEditSession(true);
    const { canCancel, canSave, editState, inEditMode } =
      useEditSessionState(editSession);
    const session = useSessionCounts(editSession);
    const hasSelection = useHasSelection(editSession.sessionDataSource);
    const inSession = isEditing && (inEditMode || canCancel);
    const [show, setShow] = useState<LimitSetupShow>(defaultShow);
    const [layout, setLayout] = useState<LimitSetupLayout>(defaultLayout);
    const isTree = layout === "tree";
    // opened when first shown, then kept (hidden), so a session keeps its
    // Ctrl+Z history
    const [treeOpened, setTreeOpened] = useState(isTree);
    const [treeEditing, setTreeEditing] = useState<LimitTreeEditing>();
    const treeSession = useSessionCounts(treeEditing?.session);
    const [, setSynced] = useState(0);
    const handleSync = useCallback(() => setSynced((n) => n + 1), []);
    const handleTreeError = useCallback(
      (err: unknown) => setError(limitErrorText(err)),
      [setError],
    );
    const focusedEntity = useRef<string>(undefined);
    const handleFocusEntity = useCallback((entityId: string) => {
      focusedEntity.current = entityId;
    }, []);
    const changeLayout = (next: LimitSetupLayout) => {
      if (next === "tree") setTreeOpened(true);
      setLayout(next);
    };
    const [dialog, setDialog] = useState<
      "add" | "apply" | "approve" | "carve-out"
    >();
    const [applyTarget, setApplyTarget] = useState(initialApplyTarget);
    const [applying, setApplying] = useState(false);
    /** The rows added in this session: EditSession keeps only their keys. */
    const added = useRef(new Map<string, SetupRow>());
    /** The templates applied in this session, as templateId:entityId. */
    const applied = useRef(new Set<string>());
    const [saving, setSaving] = useState(false);
    // kept, so a save the OMS refuses doesn't lose it
    const [reason, setReason] = useState("");
    const filter = SHOW_FILTER[show];
    useEffect(() => {
      source.filter = { filter };
    }, [source, filter]);

    const all = useTradingRows("limitSetup", {
      columns: COLUMNS,
      rowCount: 5_000,
    });
    const rowsByKey = useMemo(
      () => new Map(all.rows.map((r) => [String(r.limitKey), r as SetupRow])),
      [all.rows],
    );
    const counts = useMemo(() => {
      let pending = 0;
      let temporary = 0;
      for (const r of all.rows) {
        if (r.status === LimitSetupStatus.Pending) pending += 1;
        if (r.status === LimitSetupStatus.Temporary) temporary += 1;
      }
      return { pending, temporary };
    }, [all.rows]);

    const changeSets = useTradingRows("limitChangeSets", {
      columns: [
        "changeSetId",
        "maker",
        "createdAt",
        "reason",
        "status",
        "changes",
        "entities",
      ],
      filter: `status = "${ChangeSetStatus.Pending}"`,
      rowCount: 500,
    });
    const pendingSets = useMemo(
      () =>
        (changeSets.rows as unknown as PendingChangeSet[])
          .slice()
          .sort((a, b) => Number(a.changeSetId) - Number(b.changeSetId)),
      [changeSets.rows],
    );
    const pendingChanges = pendingSets.reduce((n, s) => n + s.changes, 0);

    const entities = useTradingRows("limitEntities", {
      columns: ["entityId", "entityType", "name", "parentId"],
      rowCount: 2_000,
    });
    const entityOptions = useMemo<LimitEntityOption[]>(() => {
      const byId = new Map(entities.rows.map((e) => [String(e.entityId), e]));
      const pathOf = (id: string) => {
        const names: string[] = [];
        let e = byId.get(id);
        while (e && names.length < 10) {
          names.unshift(String(e.name || e.entityId));
          e = e.parentId ? byId.get(String(e.parentId)) : undefined;
        }
        return names.join(" › ");
      };
      return entities.rows
        .map((e) => ({
          entityId: String(e.entityId),
          entityType: String(e.entityType),
          parentId: String(e.parentId ?? ""),
          path: pathOf(String(e.entityId)),
        }))
        .sort((a, b) => a.path.localeCompare(b.path));
    }, [entities.rows]);

    const kills = useTradingRows("killSwitches", {
      columns: ["entityId", "active", "activatedBy", "activatedAt"],
      rowCount: 2_000,
    });

    // dates are checked again when a session starts
    // biome-ignore lint/correctness/useExhaustiveDependencies: inSession, for now
    const base = useMemo(() => {
      const now = Date.now();
      const parents = entities.rows.map(({ entityId, parentId }) => ({
        entityId,
        parentId,
      }));
      return {
        now,
        values: setupLimitValues(all.rows as SetupRow[], parents, now),
      };
    }, [all.rows, entities.rows, inSession]);

    // the limits as the session leaves them: not memoized, as the session
    // changes in place (useSessionCounts re-renders)
    const checkCaps = () => {
      const changes = inSession
        ? listValueChanges(editSession, added.current)
        : new Map<string, number | null>();
      if (changes.size === 0) return { ...base, breaches: [], changes };
      const values = base.values.with(
        changedLimitValues(changes, rowsByKey, base.now),
      );
      return {
        breaches: newCapBreaches(base.values, values),
        changes,
        now: base.now,
        values,
      };
    };
    const { breaches, changes, now, values } = checkCaps();
    const treeState: LimitTreeState = {
      inSession,
      rows: rowsByKey,
      added: added.current,
      editedValues: (limitKey) => {
        if (!inSession) return {};
        return Object.fromEntries(
          Object.entries(editSession.getEditedValues(limitKey)).filter(
            ([column]) => editSession.isCellEdited(limitKey, column),
          ),
        );
      },
      changes,
      values,
      breaches: new Map(breaches.map((b) => [b.limitKey, b])),
      stopped: new Map(
        kills.rows
          .filter((k) => k.active === true)
          .map((k) => [
            String(k.entityId),
            {
              activatedBy: String(k.activatedBy),
              activatedAt: Number(k.activatedAt),
            },
          ]),
      ),
      parents: new Map(
        entities.rows.map((e) => [
          String(e.entityId),
          String(e.parentId ?? ""),
        ]),
      ),
      now,
    };

    const templates = useTradingRows("limitTemplates", {
      columns: ["templateId", "name"],
      rowCount: 1_000,
      sort: { sortDefs: [{ column: "name", sortType: "A" }] },
    });
    const templateLimits = useTradingRows("limitTemplateLimits", {
      rowCount: 10_000,
    });
    const templateOptions = useMemo<LimitTemplateOption[]>(
      () =>
        templates.rows.map((t) => ({
          templateId: String(t.templateId),
          name: String(t.name),
          limits: templateLimits.rows.filter(
            (limit) => limit.templateId === t.templateId,
          ) as unknown as LimitTemplateLimit[],
        })),
      [templates.rows, templateLimits.rows],
    );

    // a new session starts without the last one's dialog, reason or rows
    useEffect(() => {
      if (!isEditing) {
        setDialog(undefined);
        setReason("");
        added.current.clear();
        applied.current.clear();
      }
    }, [isEditing]);

    // Apply to accounts… in Templates: start a session (which needs the
    // source's viewport), then open the dialog in it
    // biome-ignore lint/correctness/useExhaustiveDependencies: once, on opening
    useEffect(() => {
      if (!initialApplyTarget) return;
      let open = true;
      whenSubscribed(source, "setLimitChangeReason").then(
        () => open && startEdit(),
        (err: unknown) => open && setError(limitErrorText(err)),
      );
      return () => {
        open = false;
      };
    }, []);
    useEffect(() => {
      if (inSession && applyTarget) setDialog("apply");
    }, [inSession, applyTarget]);

    const changeRows = useMemo(
      () =>
        saveRequest
          ? sessionChangeRows(
              saveRequest.value.editSession,
              new Map([...rowsByKey, ...added.current]),
            )
          : [],
      [saveRequest, rowsByKey],
    );

    // stages the reason, then lets the container save the session
    const saveForApproval = (text: string) => {
      setReason(text);
      setSaving(true);
      setError("");
      sendTradingRpc(
        source,
        "setLimitChangeReason",
        applied.current.size > 0
          ? { reason: text, templates: [...applied.current].join(",") }
          : { reason: text },
        { connectionState },
      )
        .then(() => settleSave(true))
        .catch((err: unknown) => setError(limitErrorText(err)))
        .finally(() => setSaving(false));
    };

    const remove = () => {
      setError("");
      removeSelectedLimits(editSession, (key) => isLocked(rowsByKey.get(key)))
        .then((locked) => {
          if (locked.length > 0) {
            setError(
              `Pending and temporary limits are locked, not removed: ${locked.join(", ")}`,
            );
          }
        })
        .catch((err: unknown) => setError(limitErrorText(err)));
    };

    const addLimit = (row: SetupRow) => {
      setError("");
      editSession
        .addRow(row)
        .then((result) => {
          if (result.type === "ERROR_RESULT") {
            setError(result.errorMessage);
          } else {
            added.current.set(String(row.limitKey), row);
            setDialog(undefined);
            if (isTree) void treeEditing?.sync.toTree();
          }
        })
        .catch((err: unknown) => setError(limitErrorText(err)));
    };

    const closeApply = () => {
      setApplyTarget(undefined);
      setDialog(undefined);
    };

    const applyTemplate = (
      templateId: string,
      lines: readonly LimitTemplateComparison[],
    ) => {
      setError("");
      setApplying(true);
      applyTemplatePlan(editSession, lines, (line, row) => {
        if (row) added.current.set(line.limitKey, row);
        applied.current.add(`${templateId}:${line.entityId}`);
      })
        .then(closeApply)
        .catch((err: unknown) => setError(limitErrorText(err)))
        // also those before one the server refused
        .then(() => (isTree ? treeEditing?.sync.toTree() : undefined))
        .finally(() => setApplying(false));
    };

    const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
      if (!inSession || isTree || !hasSelection || !isDeleteRowsKey(e)) return;
      e.preventDefault();
      remove();
    };

    const changed = session.changed.length;
    const notCopied = treeEditing?.sync.failedKeys.length ?? 0;
    const invalid =
      session.invalid + treeSession.invalid + breaches.length + notCopied;
    const breachText = breaches.map((b) =>
      [b.entityId, b.ric, limitCapBreachText(b)].filter(Boolean).join(" · "),
    );
    // a value that isn't a number, or that was refused, only shows where it
    // was typed; a breach's row says so in the Tree
    const otherInvalid = isTree ? session.invalid : treeSession.invalid;
    const fixText =
      otherInvalid > 0
        ? `Fix or revert the invalid cell in ${isTree ? "List" : "Tree"} to save`
        : !isTree && breachText.length > 0
          ? `${breachText[0]}${breachText.length > 1 ? `, and ${breachText.length - 1} more` : ""}`
          : "Fix or revert the invalid cell to save";
    const latest = useRef({ checkCaps, treeEditing });
    latest.current = { checkCaps, treeEditing };

    // the Tree's last edits first: what is saved is the List's session
    const startSave = async () => {
      setError("");
      await latest.current.treeEditing?.sync.idle();
      const { checkCaps: check, treeEditing: tree } = latest.current;
      if (
        check().breaches.length > 0 ||
        editSession.invalidCount > 0 ||
        (tree?.session.invalidCount ?? 0) > 0 ||
        (tree?.sync.failedKeys.length ?? 0) > 0
      ) {
        handleSync();
        return;
      }
      await save();
    };

    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: Delete from the grid's rows (keyboard-first), bubbled up
      <div
        {...htmlAttributes}
        className={cx("tradingLimits", classBase, className, {
          [`${classBase}-editing`]: inSession,
        })}
        data-testid="trading-limit-setup"
        onKeyDown={handleKeyDown}
        ref={ref}
      >
        {inSession ? (
          <div className={`${classBase}-sessionBar tradingLimits-toolbar`}>
            <span className={`${classBase}-sessionTitle`}>
              Editing limits{user ? ` as ${user}` : ""}
            </span>
            <span className="tradingLimits-muted" data-testid="session-counts">
              {changed} change{changed === 1 ? "" : "s"}
              {invalid > 0 ? ` · ${invalid} not valid` : ""}
            </span>
            <span className={"tradingLimits-spacer"} />
            {invalid > 0 ? (
              <span
                className={`${classBase}-fix`}
                role="alert"
                title={breachText.join("\n")}
              >
                {fixText}
              </span>
            ) : null}
            <LimitSetupLayoutToggle onChange={changeLayout} value={layout} />
            {isTree ? (
              <Button
                appearance="bordered"
                disabled={!treeEditing}
                onClick={() => {
                  setError("");
                  setDialog("carve-out");
                }}
                sentiment="neutral"
              >
                Add RIC carve-out
              </Button>
            ) : (
              <>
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
                  onClick={() => {
                    setError("");
                    setDialog("add");
                  }}
                  sentiment="neutral"
                >
                  Add limit
                </Button>
                <Button
                  appearance="bordered"
                  disabled={templateOptions.length === 0}
                  onClick={() => {
                    setError("");
                    setDialog("apply");
                  }}
                  sentiment="neutral"
                >
                  Apply template…
                </Button>
              </>
            )}
            <Button
              appearance="bordered"
              onClick={() => void cancel()}
              sentiment="neutral"
            >
              Discard
            </Button>
            <Button
              disabled={!canSave || invalid > 0}
              onClick={() => void startSave()}
              sentiment="accented"
            >
              Save for approval{editState === "stale" ? " (force)" : ""} (
              {changed})
            </Button>
          </div>
        ) : (
          <div className="tradingLimits-toolbar">
            <LimitSetupViewToggle
              disabled={isEditing}
              onChange={onViewChange}
              value="limits"
            />
            <LimitSetupLayoutToggle onChange={changeLayout} value={layout} />
            <ToggleButtonGroup
              aria-label="Show"
              onChange={(e: SyntheticEvent<HTMLButtonElement>) =>
                setShow(e.currentTarget.value as LimitSetupShow)
              }
              value={show}
            >
              <ToggleButton value="all">All</ToggleButton>
              <ToggleButton value="pending">
                Pending {counts.pending}
              </ToggleButton>
              <ToggleButton value="temporary">
                Temporary {counts.temporary}
              </ToggleButton>
            </ToggleButtonGroup>
            <span className="tradingLimits-muted">
              {!canSupervise
                ? "Read-only. Changing limits needs the trading-supervisor role."
                : isTree
                  ? "Read-only. A value set on a desk applies to the accounts below it that set none."
                  : "Read-only. Edit limits starts a session; its changes go for approval together."}
            </span>
            <span className={"tradingLimits-spacer"} />
            <Button
              {...roleProps(supervisorOnly, pendingSets.length === 0)}
              appearance="bordered"
              onClick={() => setDialog("approve")}
              sentiment="neutral"
            >
              Review changes ({pendingSets.length})
            </Button>
            <Button
              {...roleProps(supervisorOnly, isEditing)}
              onClick={() => {
                setError("");
                startEdit();
              }}
              sentiment="accented"
            >
              {isEditing ? "Starting…" : "Edit limits"}
            </Button>
          </div>
        )}
        {error && !dialog && !saveRequest ? (
          <p className="tradingLimitsDialog-error" role="alert">
            {error}
          </p>
        ) : null}
        <div
          {...staleProps}
          className={cx(
            "tradingLimits-table",
            `${classBase}-layouts`,
            staleProps.className,
          )}
        >
          {/* both stay rendered: hidden, not removed, as a table needs its
              size and its data source's subscription */}
          <div className={`${classBase}-layout`} inert={isTree}>
            <EditableTable
              allowSelectAll={false}
              config={TABLE_CONFIG}
              renderBufferSize={20}
              undoColumn={UNDO_COLUMN}
            />
          </div>
          {treeOpened ? (
            <div className={`${classBase}-layout`} inert={!isTree}>
              <LimitSetupTree
                active={isTree}
                added={added}
                filter={TREE_FILTER[show]}
                listSession={editSession}
                onEditing={setTreeEditing}
                onError={handleTreeError}
                onFocusEntity={handleFocusEntity}
                onSync={handleSync}
                state={treeState}
              />
            </div>
          ) : null}
        </div>
        <div className="tradingLimits-footer">
          {inSession
            ? isTree
              ? "Enter or typing edits · Enter keeps · Esc reverts · Delete clears a value so it inherits · Drag or Shift+click selects a block, type and Enter sets them all · Ctrl+Z undoes · Space shows details · Shift+←/→ collapses and expands"
              : "Enter or typing edits · Enter keeps · Esc reverts · Delete on a row marks it for removal · Pending and temporary limits are locked"
            : pendingSets.length > 0
              ? `${pendingChanges} change${pendingChanges === 1 ? "" : "s"} waiting for approval in ${pendingSets.length} change set${pendingSets.length === 1 ? "" : "s"}${user ? ` · Signed in as ${user}` : ""}`
              : `${all.rows.length} limits${user ? ` · Signed in as ${user}` : ""}`}
        </div>
        {saveRequest ? (
          <SaveLimitChangesDialog
            changes={changeRows}
            defaultReason={reason}
            error={error}
            limitCount={changed}
            onCancel={() => {
              if (saving) return;
              setError("");
              settleSave(false);
            }}
            onSave={saveForApproval}
            saving={saving}
          />
        ) : null}
        {dialog === "add" || dialog === "carve-out" ? (
          <AddLimitDialog
            carveOut={dialog === "carve-out"}
            defaultEntityId={
              dialog === "carve-out" ? focusedEntity.current : undefined
            }
            entities={entityOptions}
            error={error}
            existingKeys={
              new Set([
                ...rowsByKey.keys(),
                ...session.changed.filter(
                  (key) => editSession.getRowAction(key) === "addRow",
                ),
              ])
            }
            onAdd={addLimit}
            onClose={() => setDialog(undefined)}
          />
        ) : null}
        {dialog === "apply" && inSession ? (
          <ApplyLimitTemplateDialog
            busy={applying || !all.loaded}
            defaultEntityIds={applyTarget?.entityIds}
            defaultTemplateId={applyTarget?.templateId}
            entities={entityOptions}
            error={error}
            limitOf={sessionLimitOf(editSession, rowsByKey, added.current)}
            onApply={applyTemplate}
            onClose={() => {
              if (!applying) closeApply();
            }}
            templates={templateOptions}
          />
        ) : null}
        {dialog === "approve" ? (
          <ApproveLimitChangesDialog
            changeSets={pendingSets}
            connectionState={connectionState}
            dataSource={source}
            onClose={() => setDialog(undefined)}
            user={user}
          />
        ) : null}
      </div>
    );
  },
);

/** The limits, with the data source and edit session of their list. */
const LimitSetupList = forwardRef<HTMLDivElement, LimitSetupListProps>(
  function LimitSetupList({ defaultShow = "all", ...props }, ref) {
    const [error, setError] = useState("");
    const { ask, request, settle } = usePromptRequest<ConfirmSubmitContext>();
    const handleEditError = useCallback((err: Error) => {
      setError(err.message);
    }, []);
    const source = useTradingDataSource("limitSetup", {
      columns: COLUMNS,
      filterSpec: { filter: SHOW_FILTER[defaultShow] },
      sort: {
        sortDefs: [
          { column: "entityId", sortType: "A" },
          { column: "metric", sortType: "A" },
        ],
      },
    });
    return (
      <EditableTableContainer
        allowDelete
        confirmDiscard={CONFIRM_DISCARD}
        confirmSubmit={ask}
        dataSource={withSessionAddRowKey(source)}
        onError={handleEditError}
      >
        <LimitSetupContent
          {...props}
          defaultShow={defaultShow}
          error={error}
          ref={ref}
          saveRequest={request}
          setError={setError}
          settleSave={settle}
          source={source}
        />
      </EditableTableContainer>
    );
  },
);

/**
 * Limit setup: the limits, as a list (the Setup and SetupSession boards) or
 * a tree of entities (SetupTree and SetupTreeSession), or the templates
 * (LimitTemplates). List and Tree share one edit session, so its changes are
 * saved together; a value over a cap above it stops Save. Limits are read-only until Edit limits
 * starts an edit session: Warn %, Limit, Hard %, Period and Owner are edited
 * in the grid, Delete marks a limit for removal, Add limit adds one and
 * Apply template adds a template's. Save for approval asks for a reason and
 * saves the session as one change set, which a supervisor other than the
 * maker approves (Review changes). Pending and temporary rows are locked.
 */
export const LimitSetup = forwardRef<HTMLDivElement, LimitSetupProps>(
  function LimitSetup(
    { defaultShow, defaultView = "limits", user, ...props },
    ref,
  ) {
    useLimitsCss();
    const [view, setView] = useState(defaultView);
    const [applyTarget, setApplyTarget] = useState<ApplyTemplateTarget>();
    const changeView = (next: LimitSetupView) => {
      setApplyTarget(undefined);
      setView(next);
    };
    return view === "templates" ? (
      <LimitTemplates
        {...props}
        defaultTemplateId={applyTarget?.templateId}
        onApply={(target) => {
          setApplyTarget(target);
          setView("limits");
        }}
        onViewChange={changeView}
        ref={ref}
      />
    ) : (
      <LimitSetupList
        {...props}
        applyTarget={applyTarget}
        defaultShow={defaultShow}
        onViewChange={changeView}
        ref={ref}
        user={user}
      />
    );
  },
);
