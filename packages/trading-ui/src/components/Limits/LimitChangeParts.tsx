// Parts shared by the setup grid and its dialogs; not exported from the package.

/** A setup status or session change tag: Pending, Changed, New, Remove. */
export const StatusTag = ({ kind, label }: { kind: string; label: string }) => (
  <span className={`tradingLimitSetup-tag tradingLimitSetup-tag-${kind}`}>
    {label}
  </span>
);

/** One changed field of one limit, as listed before saving or approving. */
export interface LimitChangeRow {
  limitKey: string;
  entityId: string;
  /** "Position notional · BARC.L" */
  label: string;
  /** "Warn %", "Limit", ...; blank for a new or removed limit. */
  field: string;
  was: string;
  now: string;
  action: "EDIT" | "NEW" | "REMOVE";
}

const ACTION_TAG = {
  EDIT: ["changed", "Changed"],
  NEW: ["new", "New"],
  REMOVE: ["remove", "Remove"],
} as const;

/** The Entity / Limit / Field / Change grid of a change set. */
export const LimitChangeList = ({
  changes,
  selected,
  onToggle,
}: {
  changes: readonly LimitChangeRow[];
  /** With selected and onToggle, each limit has a checkbox (Approve). */
  selected?: ReadonlySet<string>;
  onToggle?: (limitKey: string) => void;
}) => (
  <div className="tradingLimitChanges">
    <table data-selectable={onToggle ? true : undefined}>
      <thead>
        <tr>
          {onToggle ? (
            <th>
              <span className="tradingLimits-srOnly">Include</span>
            </th>
          ) : null}
          <th>Entity</th>
          <th>Limit</th>
          <th>Field</th>
          <th>Change</th>
        </tr>
      </thead>
      <tbody>
        {changes.map((c, i) => {
          const first = i === 0 || changes[i - 1].limitKey !== c.limitKey;
          const [kind, tag] = ACTION_TAG[c.action];
          return (
            <tr data-limit-key={c.limitKey} key={`${c.limitKey}:${c.field}`}>
              {onToggle ? (
                <td>
                  {first ? (
                    <input
                      aria-label={`Include ${c.entityId} ${c.label}`}
                      checked={selected?.has(c.limitKey) ?? false}
                      onChange={() => onToggle(c.limitKey)}
                      type="checkbox"
                    />
                  ) : null}
                </td>
              ) : null}
              <td>{first ? c.entityId : ""}</td>
              <td>{first ? c.label : ""}</td>
              <td>
                {c.action === "EDIT" ? (
                  c.field
                ) : (
                  <StatusTag kind={kind} label={tag} />
                )}
              </td>
              <td>
                {c.was ? (
                  <s className="tradingLimitSetup-was">{c.was}</s>
                ) : null}
                {c.now ? <b>{c.now}</b> : null}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  </div>
);
