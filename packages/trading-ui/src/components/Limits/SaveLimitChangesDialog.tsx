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
} from "@salt-ds/core";
import { type KeyboardEvent, useState } from "react";
import { LimitChangeList, type LimitChangeRow } from "./LimitChangeParts";

export type { LimitChangeRow };
import { useLimitsCss } from "./useLimitsCss";

export interface SaveLimitChangesDialogProps {
  changes: readonly LimitChangeRow[];
  /** Limits changed (a limit can have several changed fields). */
  limitCount: number;
  /** Who can approve, e.g. "Any supervisor other than you". */
  approver?: string;
  /** The reason to start with, e.g. after a save that failed. */
  defaultReason?: string;
  error?: string;
  saving?: boolean;
  onCancel: () => void;
  onSave: (reason: string) => void;
}

/**
 * Save for approval (the SaveSession board): the session's changes, a
 * reason (required) and who approves. Ctrl+Enter saves, Esc goes back to
 * the session.
 */
export const SaveLimitChangesDialog = ({
  approver = "Any supervisor other than you",
  changes,
  defaultReason = "",
  error,
  limitCount,
  onCancel,
  onSave,
  saving = false,
}: SaveLimitChangesDialogProps) => {
  useLimitsCss();
  const [reason, setReason] = useState(defaultReason);
  const canSave = reason.trim() !== "" && !saving;
  const save = () => {
    if (canSave) onSave(reason.trim());
  };
  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      save();
    }
  };
  return (
    <Dialog
      className="tradingLimitsDialog tradingLimitsDialog-wide"
      onKeyDown={handleKeyDown}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      open
    >
      <DialogHeader
        description={`${limitCount} limit${limitCount === 1 ? "" : "s"} · ${changes.length} change${changes.length === 1 ? "" : "s"}`}
        header="Save limit changes for approval"
      />
      <DialogContent>
        <LimitChangeList changes={changes} />
        <FormField
          necessity="required"
          validationStatus={error ? "error" : undefined}
        >
          <FormFieldLabel>Reason</FormFieldLabel>
          <Input
            bordered
            inputProps={{
              "aria-label": "Reason",
              autoFocus: true,
              maxLength: 200,
              onChange: (e) => setReason(e.target.value),
            }}
            value={reason}
          />
          {error ? <FormFieldHelperText>{error}</FormFieldHelperText> : null}
        </FormField>
        <p className="tradingLimits-muted">
          Approver: {approver}. After saving, the rows lock as Pending until the
          change set is approved, rejected or withdrawn; the limits in force do
          not change until then.
        </p>
        <p className="tradingLimits-muted">Ctrl+Enter saves · Esc goes back</p>
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel} sentiment="neutral" appearance="transparent">
          Back to editing
        </Button>
        <Button disabled={!canSave} onClick={save} sentiment="accented">
          Save for approval
        </Button>
      </DialogActions>
    </Dialog>
  );
};
