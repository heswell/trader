import {
  LIMIT_SETUP_FIELD_LABEL,
  type LimitSetupField,
  type RpcName,
  type RpcRequestParams,
} from "@heswell/trading-schemas";
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogHeader,
  FormField,
  FormFieldHelperText,
  FormFieldLabel,
  Input,
  ToggleButton,
  ToggleButtonGroup,
} from "@salt-ds/core";
import type { DataSource } from "@vuu-ui/vuu-data-types";
import {
  type KeyboardEvent,
  type SyntheticEvent,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { TradingConnectionState } from "../../connection/useTradingConnectionStatus";
import { sendTradingRpc, TradingRpcError } from "../../data/tradingRpc";
import { useTradingRows } from "../../data/useTradingRows";
import { filterString } from "../../utils/filters";
import { formatTime } from "../../utils/time";
import { formatSetupValue, periodLabel } from "./LimitSetupRenderers";
import { LimitChangeList, type LimitChangeRow } from "./LimitChangeParts";
import { limitLabel } from "./limitFormat";
import { useLimitsCss } from "./useLimitsCss";

/** A pending change set, from limitChangeSets. */
export interface PendingChangeSet {
  changeSetId: string;
  maker: string;
  createdAt: number;
  reason: string;
  changes: number;
  entities: string;
}

export interface ApproveLimitChangesDialogProps {
  changeSets: readonly PendingChangeSet[];
  /** The signed-in user: the maker of a set can only withdraw it. */
  user?: string;
  /** Any OMS data source, subscribed, to send the RPCs through. */
  dataSource: DataSource;
  connectionState?: TradingConnectionState;
  defaultChangeSetId?: string;
  onClose: () => void;
}

const CHANGE_COLUMNS = [
  "changeId",
  "changeSetId",
  "limitKey",
  "entityId",
  "metric",
  "ric",
  "action",
  "field",
  "was",
  "now",
];

const formatChange = (field: string, value: unknown) => {
  const raw = String(value ?? "");
  if (raw === "") return "";
  if (field === "period") return periodLabel(raw);
  if (field === "owner") return raw;
  if (field === "effectiveFrom" || field === "effectiveTo") {
    const n = Number(raw);
    return n > 0 ? new Date(n).toLocaleDateString() : "Now";
  }
  const n = Number(raw);
  return Number.isFinite(n) ? formatSetupValue(field, n) : raw;
};

/** limitChanges rows as LimitChangeRow, a limit's fields together. */
export const toChangeRows = (
  rows: readonly Record<string, unknown>[],
): LimitChangeRow[] =>
  rows
    .map((r) => {
      const field = String(r.field ?? "");
      return {
        limitKey: String(r.limitKey),
        entityId: String(r.entityId),
        label: limitLabel(r.metric, r.ric),
        field: LIMIT_SETUP_FIELD_LABEL[field as LimitSetupField] ?? field,
        was: formatChange(field, r.was),
        now: formatChange(field, r.now),
        action: String(r.action) as LimitChangeRow["action"],
      };
    })
    .sort((a, b) => a.limitKey.localeCompare(b.limitKey));

/**
 * Approve limit changes (the Approve board): a pending change set's
 * changes with their old and new values. A supervisor other than its
 * maker approves (all, or the limits ticked) or rejects it; the maker can
 * only withdraw it. Space toggles a limit, Ctrl+Enter approves.
 */
export const ApproveLimitChangesDialog = ({
  changeSets,
  connectionState,
  dataSource,
  defaultChangeSetId,
  onClose,
  user,
}: ApproveLimitChangesDialogProps) => {
  useLimitsCss();
  const [changeSetId, setChangeSetId] = useState(
    defaultChangeSetId ?? changeSets[0]?.changeSetId ?? "",
  );
  const set =
    changeSets.find((s) => s.changeSetId === changeSetId) ?? changeSets[0];
  const [comment, setComment] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const { rows } = useTradingRows("limitChanges", {
    columns: CHANGE_COLUMNS,
    filter: `changeSetId = ${filterString(set?.changeSetId ?? "-")}`,
    rowCount: 2_000,
  });
  const changes = useMemo(() => toChangeRows(rows), [rows]);
  const limitKeys = useMemo(
    () => [...new Set(changes.map((c) => c.limitKey))],
    [changes],
  );
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  // biome-ignore lint/correctness/useExhaustiveDependencies: every limit ticked for each set
  useEffect(() => {
    setSelected(new Set(limitKeys));
    setError("");
  }, [limitKeys.join(",")]);

  const isMaker = set !== undefined && user !== undefined && set.maker === user;
  const all = selected.size === limitKeys.length;

  const send = <N extends RpcName>(rpcName: N, params: RpcRequestParams<N>) => {
    if (sending) return;
    setSending(true);
    sendTradingRpc(dataSource, rpcName, params, { connectionState })
      .then(() => {
        setSending(false);
        setComment("");
        if (changeSets.length <= 1) onClose();
      })
      .catch((err: unknown) => {
        setSending(false);
        setError(
          err instanceof TradingRpcError
            ? err.text || err.message
            : String(err),
        );
      });
  };
  const withComment = comment.trim() ? { comment: comment.trim() } : {};
  const approve = () => {
    if (!set || isMaker || selected.size === 0) return;
    send("approveLimitChanges", {
      changeSetId: set.changeSetId,
      ...withComment,
      ...(all ? {} : { limitKeys: [...selected].join(",") }),
    });
  };
  const reject = () =>
    set &&
    send("rejectLimitChanges", {
      changeSetId: set.changeSetId,
      ...withComment,
    });
  const withdraw = () =>
    set &&
    send("withdrawLimitChanges", {
      changeSetId: set.changeSetId,
      ...withComment,
    });

  const toggle = (limitKey: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (!next.delete(limitKey)) next.add(limitKey);
      return next;
    });

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      approve();
    } else if (e.key === " " && e.target instanceof HTMLElement) {
      const row = e.target.closest<HTMLElement>("[data-limit-key]");
      if (row?.dataset.limitKey && e.target.tagName !== "INPUT") {
        e.preventDefault();
        toggle(row.dataset.limitKey);
      }
    }
  };

  return (
    <Dialog
      className="tradingLimitsDialog tradingLimitsDialog-wide"
      onKeyDown={handleKeyDown}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <DialogHeader
        description={
          set
            ? `Saved by ${set.maker} at ${formatTime(set.createdAt, { milliseconds: false })} · ${set.entities}`
            : undefined
        }
        header={
          set
            ? `Approve change set #${set.changeSetId} (${set.changes} limit${set.changes === 1 ? "" : "s"})`
            : "No changes waiting for approval"
        }
      />
      <DialogContent>
        {changeSets.length > 1 ? (
          <ToggleButtonGroup
            aria-label="Change set"
            onChange={(e: SyntheticEvent<HTMLButtonElement>) =>
              setChangeSetId(e.currentTarget.value)
            }
            value={set?.changeSetId}
          >
            {changeSets.map((s) => (
              <ToggleButton key={s.changeSetId} value={s.changeSetId}>
                #{s.changeSetId} · {s.maker}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        ) : null}
        {set ? (
          <>
            <p>
              <span className="tradingLimits-muted">Reason: </span>
              {set.reason}
            </p>
            <LimitChangeList
              changes={changes}
              onToggle={isMaker ? undefined : toggle}
              selected={selected}
            />
            <FormField validationStatus={error ? "error" : undefined}>
              <FormFieldLabel>Comment</FormFieldLabel>
              <Input
                bordered
                inputProps={{
                  "aria-label": "Comment",
                  maxLength: 200,
                  onChange: (e) => setComment(e.target.value),
                }}
                value={comment}
              />
              {error ? (
                <FormFieldHelperText>{error}</FormFieldHelperText>
              ) : null}
            </FormField>
            <p className="tradingLimits-muted">
              {isMaker
                ? "You saved this change set, so another supervisor approves it. You can withdraw it."
                : "Approved changes apply at once. Limits not ticked are dropped from the set. Space toggles a limit · Ctrl+Enter approves"}
            </p>
          </>
        ) : null}
      </DialogContent>
      <DialogActions>
        <Button appearance="transparent" onClick={onClose} sentiment="neutral">
          Close
        </Button>
        {set && isMaker ? (
          <Button disabled={sending} onClick={withdraw} sentiment="negative">
            Withdraw
          </Button>
        ) : null}
        {set && !isMaker ? (
          <>
            <Button
              appearance="bordered"
              disabled={sending}
              onClick={reject}
              sentiment="negative"
            >
              Reject
            </Button>
            <Button
              disabled={sending || selected.size === 0}
              onClick={approve}
              sentiment="accented"
            >
              {all
                ? `Approve ${selected.size}`
                : `Approve ${selected.size} of ${limitKeys.length}`}
            </Button>
          </>
        ) : null}
      </DialogActions>
    </Dialog>
  );
};
