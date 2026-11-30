import {
  limitKeyOf,
  limitTreeMetricOf,
  limitMetricApplies,
} from "@heswell/trading-schemas";
import {
  type EditSession,
  useEditSession,
  useEditSessionState,
} from "@vuu-ui/vuu-data-editing";
import {
  EditableTable,
  EditableTableContainer,
} from "@vuu-ui/vuu-table-extras";
import type { TableConfig } from "@vuu-ui/vuu-table-types";
import {
  type FocusEvent,
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { withSessionAddRowKey } from "../../data/sessionAddRowKey";
import { whenSubscribed } from "../../data/tradingRpc";
import { useTradingDataSource } from "../../data/useTradingDataSource";
import {
  filterBlockEdits,
  keyParts,
  LimitSessionSync,
  type SetupRow,
} from "./limitSessionSync";
import {
  LIMIT_TREE_ROW_CLASS,
  LimitTreeContext,
  limitTreeColumns,
  registerLimitTreeRenderers,
} from "./LimitTreeRenderers";
import { isLimitLocked, type LimitTreeState } from "./limitTreeText";

registerLimitTreeRenderers();

// The Tree view of LimitSetup; not exported from the package.

const configOf = (inSession: boolean): TableConfig => ({
  columnDefaultWidth: 100,
  columns: limitTreeColumns(inSession),
  rowClassNameGenerators: [LIMIT_TREE_ROW_CLASS],
  rowSeparators: true,
});
const VIEW_CONFIG = configOf(false);
const SESSION_CONFIG = configOf(true);

/** The Tree's edit session, and what keeps it and the List's the same. */
export interface LimitTreeEditing {
  session: EditSession;
  sync: LimitSessionSync;
}

export interface LimitSetupTreeProps {
  /** Whether the Tree is the view showing. */
  active: boolean;
  added: RefObject<Map<string, SetupRow>>;
  filter: string;
  listSession: EditSession;
  /** Called with the session once it can be edited, then when it ends. */
  onEditing: (editing: LimitTreeEditing | undefined) => void;
  onError: (error: unknown) => void;
  /** The entity whose row has the focus. */
  onFocusEntity: (entityId: string) => void;
  /** Called after each copy between the sessions. */
  onSync: () => void;
  state: LimitTreeState;
}

const TreeTable = ({
  active,
  added,
  listSession,
  onEditing,
  onError,
  onFocusEntity,
  onSync,
  state,
}: LimitSetupTreeProps) => {
  const session = useEditSession(true);
  const { inEditMode } = useEditSessionState(session);
  const [editing, setEditing] = useState<LimitTreeEditing>();
  // read when they are needed, not when the session starts
  const latest = useRef({ onEditing, onError, onSync, state });
  latest.current = { onEditing, onError, onSync, state };

  const { inSession } = state;
  useEffect(() => {
    const ds = session.sessionDataSource;
    if (!inSession || !inEditMode || !ds) return;
    let sync: LimitSessionSync | undefined;
    let open = true;
    whenSubscribed(ds, "setLimitChangeReason").then(
      () => {
        if (!open) return;
        filterBlockEdits(session, (nodeId, column) => {
          const { entityId, metric: ric } = keyParts(nodeId);
          const metric = limitTreeMetricOf(column)?.metric;
          return (
            metric !== undefined &&
            limitMetricApplies(metric, ric) &&
            !isLimitLocked(
              limitKeyOf(entityId, metric, ric),
              latest.current.state,
            )
          );
        });
        sync = new LimitSessionSync({
          list: listSession,
          tree: session,
          rows: () => latest.current.state.rows,
          added: added.current,
          onChange: () => latest.current.onSync(),
          onError: (error) => latest.current.onError(error),
        });
        const started = { session, sync };
        setEditing(started);
        latest.current.onEditing(started);
      },
      (error) => open && latest.current.onError(error),
    );
    return () => {
      open = false;
      sync?.stop();
      setEditing(undefined);
      latest.current.onEditing(undefined);
    };
  }, [added, inEditMode, inSession, listSession, session]);

  // the List's changes, on showing the Tree; not editable until they're in
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    setCopied(false);
    if (!active || !editing) return;
    let open = true;
    editing.sync.toTree().then(() => open && setCopied(true));
    return () => {
      open = false;
    };
  }, [active, editing]);

  const [details, setDetails] = useState<string>();
  const focused = useRef<HTMLElement>(null);
  const closeDetails = useCallback(() => {
    setDetails(undefined);
    requestAnimationFrame(() => focused.current?.focus());
  }, []);
  useEffect(() => {
    if (!active) setDetails(undefined);
  }, [active]);

  const view = useMemo(
    () => ({
      ...state,
      closeDetails,
      details,
      isAdded: (nodeId: string) => session.getRowAction(nodeId) === "addRow",
      undoNode: (nodeId: string) => void editing?.sync.undoNode(nodeId),
    }),
    [closeDetails, details, editing, session, state],
  );

  const cellOf = (target: EventTarget) =>
    (target as HTMLElement)
      .closest(".vuuTableCell")
      ?.querySelector<HTMLElement>("[data-limit-cell]")?.dataset.limitCell;

  const handleFocus = (e: FocusEvent) => {
    const [nodeId] = cellOf(e.target)?.split("|") ?? [];
    if (nodeId) onFocusEntity(keyParts(nodeId).entityId);
  };

  // Space opens the focused cell's details, unless it's being typed in
  const handleKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    if (e.key !== " " || target.closest(".vuuEditing")) return;
    const cell = cellOf(target);
    if (!cell) return;
    e.preventDefault();
    e.stopPropagation();
    focused.current = target;
    setDetails(cell);
  };

  return (
    <LimitTreeContext.Provider value={view}>
      {/* Space on the grid's cells, caught before the grid scrolls */}
      <div
        className="tradingLimitTree"
        data-testid="trading-limit-tree"
        inert={inSession && !copied}
        onFocusCapture={handleFocus}
        onKeyDownCapture={handleKeyDown}
      >
        <EditableTable
          allowCellBlockEditing
          colHeaderRowHeight={40}
          config={inSession ? SESSION_CONFIG : VIEW_CONFIG}
          renderBufferSize={20}
        />
      </div>
    </LimitTreeContext.Provider>
  );
};

/**
 * The limits by entity (the SetupTree and SetupTreeSession boards): Firm,
 * desks, accounts and RIC carve-outs, with a column per limit and inherited
 * values in italics. Its edit session shows inheritance as it's edited, but
 * is never saved: its changes are copied to the List's, which is.
 */
export const LimitSetupTree = (props: LimitSetupTreeProps) => {
  const { filter, onError, state } = props;
  const { inSession } = state;
  const source = useTradingDataSource("limitTree", {
    filterSpec: { filter },
    tree: { parentColumn: "parentId", openDepth: 3 },
  });
  useEffect(() => {
    source.filter = { filter };
  }, [source, filter]);

  // the session needs the source's viewport
  const [mode, setMode] = useState<"edit" | "view">("view");
  useEffect(() => {
    if (!inSession) {
      setMode("view");
      return;
    }
    let open = true;
    whenSubscribed(source, "setLimitChangeReason").then(
      () => open && setMode("edit"),
      (error) => open && onError(error),
    );
    return () => {
      open = false;
    };
  }, [inSession, onError, source]);

  return (
    <EditableTableContainer
      confirmDiscard={false}
      dataSource={withSessionAddRowKey(source)}
      mode={mode}
      onError={onError}
    >
      <TreeTable {...props} />
    </EditableTableContainer>
  );
};
