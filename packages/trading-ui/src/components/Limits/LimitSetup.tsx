import {
  ChangeSetStatus,
  LIMIT_PERIODS,
  LIMIT_SETUP_EDITABLE_COLUMNS,
  LIMIT_SETUP_FIELD_LABEL,
  type LimitSetupField,
  LimitSetupStatus,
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
import type { VuuRowDataItemType } from "@vuu-ui/vuu-protocol-types";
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
  useState,
} from "react";
import { withSessionAddRowKey } from "../../data/sessionAddRowKey";
import { sendTradingRpc, TradingRpcError } from "../../data/tradingRpc";
import { useTradingDataSource } from "../../data/useTradingDataSource";
import { useTradingRows } from "../../data/useTradingRows";
import { useStaleData } from "../StaleIndicator/useStaleData";
import { AddLimitDialog, type LimitEntityOption } from "./AddLimitDialog";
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
  formatSetupValue,
  LIMIT_SETUP_LOCKED_ROWS,
  LimitSetupRenderer,
  registerLimitSetupRenderers,
} from "./LimitSetupRenderers";
import {
  type LimitChangeRow,
  SaveLimitChangesDialog,
} from "./SaveLimitChangesDialog";
import { limitLabel } from "./limitFormat";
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

const errorText = (err: unknown) =>
  err instanceof TradingRpcError
    ? err.text || err.message
    : err instanceof Error
      ? err.message
      : String(err);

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

/** Whether rows are selected in the session's table. */
const useHasSelection = (sessionDataSource: DataSource | undefined) => {
  const [count, setCount] = useState(0);
  useEffect(() => {
    setCount(0);
    sessionDataSource?.on("row-selection", setCount);
    return () => {
      sessionDataSource?.removeListener("row-selection", setCount);
    };
  }, [sessionDataSource]);
  return count > 0;
};

/** Re-renders on every change in the session; returns its counts. */
const useSessionCounts = (editSession: EditSession) => {
  const [, setRevision] = useState(0);
  useEffect(() => {
    const bump = () => setRevision((n) => n + 1);
    editSession.on("cellEditChanged", bump);
    editSession.on("rowActionChanged", bump);
    editSession.on("editState", bump);
    editSession.on("lifecycle", bump);
    return () => {
      editSession.removeListener("cellEditChanged", bump);
      editSession.removeListener("rowActionChanged", bump);
      editSession.removeListener("editState", bump);
      editSession.removeListener("lifecycle", bump);
    };
  }, [editSession]);
  return {
    changed: editSession.changedRowKeys,
    invalid: editSession.invalidCount,
  };
};

type SetupRow = Record<string, VuuRowDataItemType>;

const keyParts = (limitKey: string) => {
  const [entityId = "", metric = "", ric = ""] = limitKey.split(":");
  return { entityId, metric, ric };
};

/** The session's changes, as listed in the Save for approval dialog. */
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
        now: formatSetupValue("soft", edited.soft),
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
  defaultShow?: LimitSetupShow;
  /** The signed-in user (default: the authenticated user). */
  user?: string;
}

interface LimitSetupContentProps extends LimitSetupProps {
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
      className,
      defaultShow = "all",
      error,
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
    const { connectionState, staleProps } = useStaleData();
    const { cancel, isEditing, save, startEdit } = useTableEditor();
    const editSession = useEditSession(true);
    const { canCancel, canSave, editState, inEditMode } =
      useEditSessionState(editSession);
    const session = useSessionCounts(editSession);
    const hasSelection = useHasSelection(editSession.sessionDataSource);
    const inSession = isEditing && (inEditMode || canCancel);
    const [show, setShow] = useState<LimitSetupShow>(defaultShow);
    const [dialog, setDialog] = useState<"add" | "approve">();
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
          path: pathOf(String(e.entityId)),
        }))
        .sort((a, b) => a.path.localeCompare(b.path));
    }, [entities.rows]);

    // a new session starts without the last one's dialog or reason
    useEffect(() => {
      if (!isEditing) {
        setDialog(undefined);
        setReason("");
      }
    }, [isEditing]);

    const changeRows = useMemo(
      () =>
        saveRequest
          ? sessionChangeRows(saveRequest.value.editSession, rowsByKey)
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
        { reason: text },
        { connectionState },
      )
        .then(() => settleSave(true))
        .catch((err: unknown) => setError(errorText(err)))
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
        .catch((err: unknown) => setError(errorText(err)));
    };

    const addLimit = (row: SetupRow) => {
      setError("");
      editSession
        .addRow(row)
        .then((result) => {
          if (result.type === "ERROR_RESULT") {
            setError(result.errorMessage);
          } else {
            setDialog(undefined);
          }
        })
        .catch((err: unknown) => setError(errorText(err)));
    };

    const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
      if (!inSession || e.key !== "Delete" || !hasSelection) return;
      const target = e.target as HTMLElement;
      // not while editing a cell; the rows' checkboxes are inputs too
      if (
        target.matches("input:not([type='checkbox']), textarea") ||
        target.isContentEditable
      ) {
        return;
      }
      e.preventDefault();
      remove();
    };

    const changed = session.changed.length;
    const invalid = session.invalid;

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
              onClick={() => void cancel()}
              sentiment="neutral"
            >
              Discard
            </Button>
            <Button
              disabled={!canSave}
              onClick={() => {
                setError("");
                void save();
              }}
              sentiment="accented"
            >
              Save for approval{editState === "stale" ? " (force)" : ""} (
              {changed})
            </Button>
          </div>
        ) : (
          <div className="tradingLimits-toolbar">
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
              Read-only. Edit limits starts a session; its changes go for
              approval together.
            </span>
            <span className={"tradingLimits-spacer"} />
            <Button
              appearance="bordered"
              disabled={pendingSets.length === 0}
              onClick={() => setDialog("approve")}
              sentiment="neutral"
            >
              Review changes ({pendingSets.length})
            </Button>
            <Button
              disabled={isEditing}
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
          className={cx("tradingLimits-table", staleProps.className)}
        >
          <EditableTable
            allowSelectAll={false}
            config={TABLE_CONFIG}
            renderBufferSize={20}
            undoColumn={UNDO_COLUMN}
          />
        </div>
        <div className="tradingLimits-footer">
          {inSession
            ? "Enter or typing edits · Enter keeps · Esc reverts · Delete on a row marks it for removal · Pending and temporary limits are locked"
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
        {dialog === "add" ? (
          <AddLimitDialog
            entities={entityOptions}
            error={error}
            existingKeys={new Set(rowsByKey.keys())}
            onAdd={addLimit}
            onClose={() => setDialog(undefined)}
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

/**
 * Limit setup, List view (the Setup and SetupSession boards). Read-only
 * until Edit limits starts an edit session: Warn %, Limit, Hard %, Period
 * and Owner are edited in the grid, Delete marks a limit for removal and
 * Add limit adds one. Save for approval asks for a reason and saves the
 * session as one change set, which a supervisor other than the maker
 * approves (Review changes). Pending and temporary rows are locked.
 */
export const LimitSetup = forwardRef<HTMLDivElement, LimitSetupProps>(
  function LimitSetup({ defaultShow = "all", ...props }, ref) {
    useLimitsCss();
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
