# Trading limits

Reference: [LimitMonitor](../api/trading-ui.md#limitmonitor), [LimitBreaches](../api/trading-ui.md#limitbreaches),
[IncreaseRequestDialog](../api/trading-ui.md#increaserequestdialog), [KillSwitchDialog](../api/trading-ui.md#killswitchdialog),
[UtilisationBar](../api/trading-ui.md#utilisationbar), [LimitStateBadge](../api/trading-ui.md#limitstatebadge),
[LimitSetup](../api/trading-ui.md#limitsetup), [SaveLimitChangesDialog](../api/trading-ui.md#savelimitchangesdialog),
[AddLimitDialog](../api/trading-ui.md#addlimitdialog),
[ApproveLimitChangesDialog](../api/trading-ui.md#approvelimitchangesdialog),
[LimitTemplates](../api/trading-ui.md#limittemplates),
[ApplyLimitTemplateDialog](../api/trading-ui.md#applylimittemplatedialog).

Showcase: `#limit-monitor`, `#limit-breaches`, `#limit-ticket`, `#limit-setup`,
`#limit-setup-tree`, `#limit-roles`, `#limit-templates`,
`#limit-templates-view`. Feature: Oversight › Limits
([portal integration](../portal-integration.md#features)). Design: the trading limits boards
([docs/design](../design/README.md)). Server side: [OMS limits](../../packages/oms/README.md#limits).

| Component | Tables | RPCs | Roles |
| --- | --- | --- | --- |
| `LimitMonitor` | `limitUtilisation` (grouped by `desk`, `entityId`), `limitEntities`, `killSwitches`; `positions`, `parentOrders` and `limitOverrides` for the contributors | `requestLimitIncrease`, `killSwitch`, `releaseKillSwitch` | view; the dialogs' RPCs are checked by the OMS |
| `LimitBreaches` | `limitBreaches`, `limitBreachEvents` (the selected breach), `limitRequests` (pending) | `acknowledgeBreach`, `escalateBreach`, `commentBreach`, `requestLimitIncrease`, `approveLimitRequest`, `rejectLimitRequest`, `killSwitch` | view; approve, reject, release and desk or firm kill switches need `trading-supervisor` |
| `IncreaseRequestDialog` | – | `requestLimitIncrease` | the account's `trading-execute` or `trading-supervisor` |
| `KillSwitchDialog` | – | `killSwitch` | an account: its `trading-execute` or `trading-supervisor`; a desk or the firm: `trading-supervisor` |
| `LimitSetup` | `limitSetup` and, for the tree, `limitTree` (an edit session on each), `limitEntities`, `killSwitches`, `limitChangeSets` (pending), `limitChanges` (the set under review), `limitTemplates` and `limitTemplateLimits` (to apply) | `setLimitChangeReason`, `approveLimitChanges`, `rejectLimitChanges`, `withdrawLimitChanges` | editing and approving need `trading-supervisor`; the approver must not be the maker |
| `LimitTemplates` | `limitTemplates`, `limitTemplateLimits` (an edit session, or an import session), `limitTemplateUses` (the selected template) | `createLimitTemplate` | view; changing a template needs `trading-supervisor`, but no approval |

The OMS enforces every rule. The components disable the actions below when told the user's roles, and some while
disconnected. A disabled action stays focusable, and its tooltip says which role it needs. Both props default to true
(nothing disabled); Oversight › Limits sets them from `useEntitlements()`.

| Prop | When false, disables |
| --- | --- |
| `canSupervise` on `LimitMonitor` and `LimitBreaches` | Turn trading back on; Approve and Reject on increase requests; the kill switch for a desk or the Firm (also in `KillSwitchDialog`) |
| `canTrade` on `LimitMonitor` and `LimitBreaches` | With `canSupervise` also false, the kill switch for an account |
| `canSupervise` on `LimitSetup` | Edit limits and Review changes, and the `LimitTemplates` actions below |
| `canSupervise` on `LimitTemplates` | New template, Duplicate, Import CSV…, Edit template and Apply. Export CSV still works |

Request increase…, Acknowledge, Escalate and comments are open to everyone who can see the limit or breach. An
approver must be someone other than the requester, so in local mode (where the user is `admin`) a request can be sent
but not approved by the same user.

| Component | Props |
| --- | --- |
| `LimitMonitor` | `defaultShow` (`all` (default) \| `near` \| `breached`), `defaultFamily` (`all` \| `order` \| `position` \| `risk` \| `pnl`; `LIMIT_FAMILIES`), `showContributors` (default true). A tree of every limit by desk then entity: utilisation bars with ticks at warning, the limit and (dotted) hard; group rows show the highest utilisation. Selecting a limit shows its contributors (the positions and working orders of the accounts under it, and the orders sent over it with an override) and enables Request increase… and Kill switch. Active kill switches show as banners with Turn trading back on. The footer counts limits by state. |
| `LimitBreaches` | `defaultStatus` (`open` (default) \| `acknowledged` \| `closed` \| `all`), `defaultSeverity`, `defaultBreachId` (e.g. from a notification), `supervisor` (the approver named on Request increase). Today's breaches; the detail pane has the facts, the timeline, a comment box (Enter sends) and Acknowledge, Request increase…, Escalate and Kill switch. Pending increase requests show above with Approve and Reject. |
| `IncreaseRequestDialog` | `target` (`IncreaseTarget`: the limit, its use and levels, and an optional breach), `dataSource`, `approver`, `onClose`. New limit (accepts `k` / `m` / `b`), the hard limit keeping its margin, expiry (end of day 22:00, end of week, or a date; `expiryTime`), reason and detail. |
| `KillSwitchDialog` | `entities` (the scope chain: account, desk, firm), `workingOrders(entityId)`, `dataSource`, `breachId`, `defaultReason`, `onClose`, `onDone`. Scope, cancel working orders, reason. |
| `UtilisationBar` | `utilisation`, `warningPct`, `hardPct`, `state`. A `role="img"` bar (`aria-label` "Utilisation 90%") on a 125% scale. |

## Limit setup

`LimitSetup` is the setup boards (Setup, SetupSession, SetupTree, SetupTreeSession, SaveSession, AddLimit, Approve).
The Tree | List toggle switches layout, in view mode and during a session. This section covers List and what both
share; see [Tree](#tree) for the rest. Props: `defaultLayout` (`list` (default) \| `tree`),
`defaultShow` (`all` (default) \| `pending` \| `temporary`), `defaultView` (`limits` (default) \| `templates`; see
[Templates](#templates)) and `user` (the signed-in user; default the authenticated user).

- **Read-only** until Edit limits. Each limit shows Warn %, the limit and Hard % (with Hard at), its period, unit,
  effective dates, owner and status. A pending change shows the value in force struck through before the new one;
  pending and temporary rows show their tag and note.
- **Edit limits** starts an edit session on `limitSetup` (vuu `EditableTableContainer`, with its own layout around an
  `EditableTable`): Warn %, Limit, Hard % and Owner are input cells and Period a dropdown cell. A changed cell gets vuu's edited bar, a
  changed row a Changed tag. A value the OMS refuses is marked not valid, and Save stays off until it is fixed.
  Delete (or Remove) marks the ticked rows (Space ticks one, Ctrl+click or Shift+click several) for removal, and the undo column takes a row's change back. Pending and
  temporary rows are locked: the OMS refuses edits to them. They can be ticked (`EditableTable` takes no
  `isRowSelectable`), so `removeSelectedLimits` undoes their removal and the grid says which were locked.
- **Add limit** opens `AddLimitDialog` (entity, metric, period, scope and RIC, Warn %, the limit, Hard %) and adds a
  row to the session (`EditSession.addRow`).
- **Apply template…** opens `ApplyLimitTemplateDialog`: see [Templates](#templates).
- **Discard** asks to confirm when there are changes (the container's `confirmDiscard`).
- **Save for approval** opens `SaveLimitChangesDialog`: the changes, then a reason (Ctrl+Enter saves, Esc goes
  back). It is the container's `confirmSubmit` function: it sends `setLimitChangeReason`, then resolves true and the
  container saves the session. If the OMS refuses the save, the session stays open and the reason is kept. The OMS makes one change set and locks its rows
  as Pending; the limits in force do not change.
- **Review changes (n)** opens `ApproveLimitChangesDialog` on the pending change sets. A supervisor other than the
  maker approves all of a set, or only the limits ticked (Space toggles; the rest are dropped), or rejects it.
  Ctrl+Enter approves. The maker can only withdraw.

`withSessionAddRowKey(dataSource)` makes the session data sources of `dataSource` answer the key of a row they add.
vuu's `EditSession` needs that key to track a new row, and vuu-data-engine-local 5.0.0 leaves it out. The setup
renderers (`registerLimitSetupRenderers()`) are `trading.limit-setup-value`, `-status`, `-unit`, `-effective`,
`-scope` and `-period`, plus the `trading.limit-setup-locked` row class generator.

### Tree

One row per entity (firm, desk, account, then a row for each RIC with its own limits) and one column per metric, from
`limitTree`. A limit the entity doesn't set is inherited from the nearest one above and shown in italics. Gross
position, net delta and daily loss are caps: a value can't be above its parent's. The other metrics override, so the
nearest value applies. Only values in force are inherited or act as caps.

- **Editing.** Type a value (`40k` and `1.5m` work) to set a limit, or clear it to inherit. Values below update as you
  go. Select a block of cells to fill, paste or clear it; locked cells, and those a metric doesn't apply to, are left
  out. Ctrl+Z undoes the last edit, and a row's Undo takes back all its changes.
- **Keep or reset.** Changing a desk's or the firm's value asks whether the entities below that set their own keep
  them or go back to inheriting (`getOwnValuesBelow`).
- **Caps.** A value newly above a cap isn't valid, and Save stays off until it is fixed. List edits are checked too.
  The OMS checks again on save and on approval. It doesn't look ahead to values that start later.
- **Details.** Space opens the focused cell's Warn %, Hard %, period and owner, and Esc closes them. Change them in
  List. **Add RIC carve-out** opens `AddLimitDialog` with `carveOut`, which only offers metrics and scopes for one RIC.

**One set of changes.** Only the `limitSetup` session is saved. The `limitTree` session gives live inheritance and the
prompt, and is always discarded. `LimitSessionSync` (internal) copies each value changed on one side to the other,
after pending edits finish, so refused values aren't copied. If a copy is refused, Save stays off until that limit
changes. Both layouts stay mounted once opened, and the hidden one is inert.

`useTradingDataSource` sets a source's `tree` option again in local mode (`withTree`), because
vuu-data-engine-local 5.0.0 drops it. Remove that once engine-local passes it on.

## Templates

The Limits | Templates toggle shows `LimitTemplates` (the Templates board). The toggle isn't shown during a limits
session. `LimitTemplates` has `defaultTemplateId`, `onApply` (no Apply buttons without it) and `onViewChange` (no toggle
without it).

- **The list** shows each template with its number of limits and of accounts it was applied to. While one is being
  edited, the other templates, the toggle and the toolbar (apart from Export CSV) wait until it is saved or discarded.
- **Edit template** starts an edit session on that template's `limitTemplateLimits` rows: Period, Warn %, Limit and
  Hard %. Notes shows what a changed limit was ("was 3,000,000"). Add limit offers the limits the template doesn't
  have; Delete or Remove marks the ticked rows. Save template needs no approval, because it changes no account.
- **New template** and **Duplicate** (`createLimitTemplate`) open the new template for editing. A template can't be
  renamed or deleted.
- **Used by** lists where the template was applied and how those limits compare with it now (`limitTemplateUses`).
  Applying a template is a one-off copy, listed once its change set is approved.
- **Apply to accounts…** (or Apply… in Used by) switches to Limits, starts a session and opens
  `ApplyLimitTemplateDialog`. It is disabled while the template is being edited, so it always applies the saved one.

`ApplyLimitTemplateDialog` (the ApplyTemplate board) takes the template, the accounts (choosing a desk adds its
accounts) and a mode, and previews the result. **Fill missing limits only** (the default) keeps every limit an account
has. **Match the template** also changes those that differ. Pending and temporary limits, and those marked for removal
in the session, are skipped. Limits the template doesn't have, and limits for one RIC, are left alone. Enter adds, Esc
cancels. The preview (`planLimitTemplate`, with `sessionLimitOf`) compares with the limits as the session leaves them,
using the same `compareWithLimitTemplate` as the OMS. Adding (`applyTemplatePlan`) makes session rows and cell edits.
If the OMS refuses one, those before it stay in the session and the dialog shows the error and what is left. Save for
approval sends the templates applied with the reason.

**Export CSV** writes every template, with the columns `template`, `metric`, `period`, `warnPct`, `soft` and `hardPct`
(`LIMIT_TEMPLATE_CSV_COLUMNS`, plain values). **Import CSV…** (vuu's `CsvUpload`) reads the same columns; only
`template`, `metric` and `soft` are needed. It lists errors by row and saves nothing if there are any. A new name makes
a template, and an existing one gains limits. A limit the template already has is an error, so to import an exported
file again, change its template names first. `withTemplateImportKeys(dataSource)` keys each imported row by its template
and metric, so the file needs no key column.

Cell renderers (`registerLimitRenderers()`, `limitRenderer(name)`): `trading.limit-utilisation`,
`trading.limit-state`, `trading.limit-metric`, `trading.limit-time`. Formatting helpers: `formatLimitAmount`,
`formatUtilisation`, `metricLabel`, `limitLabel`, `familyFilter`, `LIMIT_STATE_LABEL`.

## Order ticket

The `OrderTicket` shows the OMS's pre-trade limit check (the `orderEntry` `limitCheck` column,
`decodeLimitCheck`): one `LimitCheckLine` per limit the order is checked against, with usage before and after, its
state, whether the order breaks it, and the largest quantity under its hard limit. `limitCheckState` gives the
ticket's state:

| State | Ticket |
| --- | --- |
| `WARNING` | A card with the limits nearest their levels; no extra step. |
| `SOFT_BREACH` | Sending opens the override step: a reason (`LimitOverrideReason`, keys `1`–`4`) and a note, needed for `OTHER`. `sendOrder` carries `overrideReason` / `overrideNote`, and the OMS writes a `limitOverrides` row per limit. |
| `HARD_BREACH` | Send is blocked. Use the largest quantity that fits (`Alt+U`), or Request increase… on the blocking limit. |

`checkLimits` (an OMS RPC) returns the same check for any order without placing it. See
[order-ticket.md](order-ticket.md) for the keys.

## Theming

Class bases `tradingLimits`, `tradingLimitsDialog`, `tradingLimitSetup`, `tradingLimitChanges` and
`tradingLimitTemplates`. State colours are `--tradingLimits-*` tokens (`-ok`,
`-warning`, `-soft`, `-hard`, `-track`, `-tick`, `-hard-row`), with dark values under `[data-mode="dark"]`. In dark
mode the components also set dark row selection and a dark foreground for Salt's actionable-bold colours (the
group-by pills and solid neutral buttons), which vuu-theme renders white on white.
