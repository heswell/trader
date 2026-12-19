# Baskets

Reference: [Baskets](../api/trading-ui.md#baskets), [useBaskets](../api/trading-ui.md#usebaskets),
[useBasketLines](../api/trading-ui.md#usebasketlines) and the model helpers ([basketSections](../api/trading-ui.md#basketsections),
[basketTotals](../api/trading-ui.md#baskettotals), [lineCheckLabel](../api/trading-ui.md#linechecklabel)).

Showcase: `#baskets-page`, `#baskets-panels` (add `?baskets=UK100` to give every UK 100 name a live book). Feature:
Trading › Baskets ([portal integration](../portal-integration.md#features)). Design: the basket trading boards
([docs/design](../design/README.md)). Server side: [OMS baskets](../../packages/oms/README.md#baskets).

An index basket starts from a definition (UK 100, US 100, HK 80), is sized by a USD notional, is checked as a whole
and is sent as one ordinary parent order per name. Drafts are private to their owner.

| Component | Tables | RPCs | Roles |
| --- | --- | --- | --- |
| `Baskets` | `baskets`, `basketLinePrices` (the selected basket), `basketDefinitions`, `basketConstituents` (New basket's hint) | through its parts | view; creating and sending need the account's `trading-execute`, checked by the OMS |
| New basket (dialog) | `basketDefinitions`, `basketConstituents` | `createBasket` | |
| Draft and weights grid | `basketLinePrices` | `editCell`, `addBasketLine`, `scaleBasketWeights`, `resetBasketWeights` | owner only |
| Check and send (dialog) | – | `checkBasket`, `sendBasket`, `editCell` (Cut to, Leave out) | |

Only `Baskets` is exported: its parts (the list, the draft, the grid and the dialogs) are internal.

## The page and the panel

`Baskets` is both. As a page (the default) it has the basket list (drafts, working, done; Up / Down move) beside the
selected basket, and New basket. With `panel` it shows one basket, picked from a dropdown and saved with the
workspace item (`persistKey`), with fewer columns (RIC, Weight %, Quantity, Value USD, Check), and Open in Baskets
(`onOpenPage(basketId)`). The feature passes `panel` when it runs in a workspace and opens
`/trading/baskets?basket=<id>`.

| Prop | |
| --- | --- |
| `defaultBasketId` | The basket to show first (the page's `?basket=`). Else the first draft, else the newest. |
| `panel` | The workspace panel layout. |
| `persistKey` | Where the panel keeps its basket (default `baskets`). |
| `onOpenPage` | Open in Baskets, from the panel. |

## Keyboard

Everything works without the mouse:

| Where | Key | |
| --- | --- | --- |
| New basket | Up / Down | choose the index |
| | Enter | create the draft (Notional accepts `10m`, `250k`) |
| Weights grid | type | a new weight (`1.5` or `1.5%`) |
| | Enter / Up / Down | save and move to the next / previous row |
| | Esc | put the weight back |
| | Delete | leave the name out (or put it back) |
| Anywhere in the basket | F9 or Ctrl / Cmd + Enter | Check and send |
| Check and send | F9 | send (a warning counts as confirmed) |
| | Esc | keep editing |

## Weights

Changing a weight never moves the others: when the weights no longer add up to 100%, a banner offers Scale the rest
to 100% (the names not set by hand) or Keep as cash. An edited weight has an accent bar; Reset to index in the
footer puts every weight back. Add name takes any equity in the basket's currency. Start from Equal weights gives
every name the same weight.

## Check and send

The dialog checks the basket as soon as it opens and again whenever the basket changes. Blocked lines are grouped by
their limit (else by reason): Cut to N sets the line's cap to the largest whole lot the limit allows; Leave out
drops it. A basket never overrides a limit. Warnings (near a limit, halted, under one lot) are listed but do not
stop the send. The footer gives the order count and how long sending takes at 50 orders a second.

When the market has no session close (the local simulator), a VWAP basket needs an Until time.

## Sent baskets

A sent basket shows filled against the schedule, slippage, rejected lines and each line's order. This is a plain
read-only view for now: the working view (progress, retry, cancel the rest, Show in Orders) is phase 5 of the plan.
