import { ToggleButton, ToggleButtonGroup } from "@salt-ds/core";
import type { EditSession } from "@vuu-ui/vuu-data-editing";
import type { DataSource } from "@vuu-ui/vuu-data-types";
import {
  type KeyboardEvent,
  type SyntheticEvent,
  useEffect,
  useState,
} from "react";

import { watchCommits } from "./limitSessionSync";

// Shared by the Limits and Templates views of LimitSetup; not exported from
// the package.

export type LimitSetupView = "limits" | "templates";
export type LimitSetupLayout = "tree" | "list";

/** Limits | Templates. */
export const LimitSetupViewToggle = ({
  disabled = false,
  onChange,
  value,
}: {
  disabled?: boolean;
  onChange: (view: LimitSetupView) => void;
  value: LimitSetupView;
}) => (
  <ToggleButtonGroup
    aria-label="View"
    disabled={disabled}
    onChange={(e: SyntheticEvent<HTMLButtonElement>) =>
      onChange(e.currentTarget.value as LimitSetupView)
    }
    value={value}
  >
    <ToggleButton value="limits">Limits</ToggleButton>
    <ToggleButton value="templates">Templates</ToggleButton>
  </ToggleButtonGroup>
);

/** Tree | List: how the Limits view shows them. */
export const LimitSetupLayoutToggle = ({
  onChange,
  value,
}: {
  onChange: (layout: LimitSetupLayout) => void;
  value: LimitSetupLayout;
}) => (
  <ToggleButtonGroup
    aria-label="Layout"
    onChange={(e: SyntheticEvent<HTMLButtonElement>) =>
      onChange(e.currentTarget.value as LimitSetupLayout)
    }
    value={value}
  >
    <ToggleButton value="tree">Tree</ToggleButton>
    <ToggleButton value="list">List</ToggleButton>
  </ToggleButtonGroup>
);

/** Whether rows are selected in the session's table. */
export const useHasSelection = (sessionDataSource: DataSource | undefined) => {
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
export const useSessionCounts = (editSession: EditSession | undefined) => {
  const [, setRevision] = useState(0);
  useEffect(() => {
    if (!editSession) return;
    const bump = () => setRevision((n) => n + 1);
    // the events leave out an edited cell's later edits
    const unwatch = watchCommits(editSession, bump);
    editSession.on("cellEditChanged", bump);
    editSession.on("rowActionChanged", bump);
    editSession.on("editState", bump);
    editSession.on("lifecycle", bump);
    return () => {
      unwatch();
      editSession.removeListener("cellEditChanged", bump);
      editSession.removeListener("rowActionChanged", bump);
      editSession.removeListener("editState", bump);
      editSession.removeListener("lifecycle", bump);
    };
  }, [editSession]);
  return {
    changed: editSession?.changedRowKeys ?? [],
    invalid: editSession?.invalidCount ?? 0,
  };
};

/**
 * Delete on a ticked row of an edit session, but not while editing a cell
 * (the rows' checkboxes are inputs too).
 */
export const isDeleteRowsKey = (e: { key: string; target: EventTarget }) => {
  if (e.key !== "Delete") return false;
  const target = e.target as HTMLElement;
  return !(
    target.matches("input:not([type='checkbox']), textarea") ||
    target.isContentEditable
  );
};

/**
 * Enter in a dialog's text field confirms it (vuu's Prompt only confirms on
 * its button). Buttons and dropdowns keep Enter; a held key doesn't repeat.
 */
export const confirmOnEnter =
  (confirm: () => unknown) => (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Enter" || e.defaultPrevented || e.repeat) return;
    if (!(e.target as HTMLElement).matches("input:not([role='combobox'])")) {
      return;
    }
    e.preventDefault();
    confirm();
  };
