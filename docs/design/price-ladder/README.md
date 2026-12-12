# Price ladder: Auto, Centre and Queue

These are the source files of the design canvas, kept with the code as the spec.

- Live canvas: https://claude.ai/artifact/8M8CcNjsrJmJhhJ7WXNwQo

Status: approved 2026-12-08, building. The canvas shows the Ladder panel only, at 380 px as in the Trader workspace.

The Main board's toolbar matches the build: Follow is a Salt `Switch` (on = following), label first. It replaced the
Following / Paused status chip (a `ToggleButton`), which read as a button you had to click to resume. Centre has no
`C` key cap (the tooltip and accessible name carry it), and shares Cancel all's width so the right edges line up.

## Before this change (`packages/trading-ui/src/components/PriceLadder`)

- **Auto** follows mid (rounded down to a tick, `ladderReferencePrice`), but re-centres only when it leaves the middle
  half of the rows (`needsRecentre`). On a 22-row panel the inside market can sit 5 rows from the centre.
- Any scroll (wheel, arrows past the edge, dragging) turns Auto off without saying so.
- **Centre** (`C`) jumps to mid once. It does not turn Auto back on.
- **Queue** toggles the L3 order-queue view. It has nothing to do with centring, but sits beside Auto and Centre and
  looks the same.
- The toolbar wraps: Cancel all ends up on a second row.

## Proposed

| | Behaviour |
| --- | --- |
| Following | One state, shown by the Follow switch. Flipping it or `L` turns it on or off. |
| Band | Re-centre when mid is more than 2 ticks from the centre row, then put mid back on the centre row. |
| Under the pointer | No re-centre while the pointer is over the price rows or a confirm is open; catch up when it leaves. |
| Follow off | Any scroll turns the switch off. Kept until the switch, Centre or `L`; a new instrument follows again. |
| Centre | Jumps to mid and turns Follow back on. One style always (outlined): an action, not a state. |
| Off-screen market | Edge strip at the top or bottom with the best bid and offer; clicking it does what Centre does. |
| Queue | Icon toggle beside Cancel all, with the view options. One toolbar row, no wrapping. |

## Follow-up (#171)

Built after trying #170 on a fast, wide book (AAPL.OQ in the simulator), where the ladder re-centred about twice a
second and the shaded last price made the whole ladder look like it was moving:

- Mid must stay outside the band for 750 ms before the ladder follows; it follows at once if the best bid or offer
  leaves the view.
- Re-centring slides the rows by the ticks moved (180 ms) instead of changing the numbers in place.
- Prices are quiet; round numbers are landmarks (every 5th tick bold, every 10th with a stronger rule).
- The last trade is a ▶ marker only, with no fill or outline. Best bid and offer stay coloured and bold.

The boards show these; the "before #170" column keeps the old styling.

## Compact rows

For sparse or wide books (AAPL.OQ in the simulator: 1-cent ticks, a 15-tick spread), most tick rows are empty.
A Compact view option, beside Queue and saved with the layout, shows only prices with resting size or my orders.

- A thin gap row between two levels shows how many empty ticks were dropped.
- A spread row replaces the empty prices between the bid and the offer, showing the spread in ticks and the mid. It is
  the centre row while following, so the ladder moves only when levels come or go.
- ↑ ↓ move by level. Clicking a gap row, or Enter on it, opens it to every tick, so any price can still be traded.
  B / S on a closed gap does nothing and says so.
- Open questions: switch on automatically for sparse books (proposed: no); traded volume only on level rows.

Status: built 2026-12-12. Added while building: rows hold still under the pointer, and the gap says how many new
levels it is holding back.

## Toolbar: each control where it belongs

Seven unrelated controls shared two cramped rows. Split by purpose:

- **Header**: where you are in the book and how to get back. Instrument and spread, the Follow switch, Centre, and ⋯.
- **Footer**: how you trade. Confirm / 1-click, Qty, Cancel all (solid red as in the order blotter, with the count
  of working orders).
- **⋯ view menu**: Queue (`Q`), Compact rows, Keyboard help; saved with the layout.

Salt components in the Vuu theme as built. An earlier pass (one shared style for every control in the same two rows)
was rejected: the problem was too many unrelated controls together, not their styling.

Status: approved 2026-12-10, built after #172 (`LadderHeader`, `LadderFooter`). Compact rows joined the ⋯ menu
2026-12-12. Queue has no key in the menu: `Q` opens the queue panel, not the view.

## Showing the mid: spread band and line

Nothing marked the mid, though it is what the ladder centres on. It falls on a price when the spread is an even
number of ticks and between two prices when it is odd, so a mark sits at its exact height. The value
joins the spread in the header when the panel is at least 460 px wide: a label beside the mark covers sizes when the
spread is one tick.

- **A · Line**: a thin line across the ladder, broken at the price column. It covers nothing, since the
  mid is always on an empty price or on the edge between two rows.
- **B · Spread band** (chosen): tint the prices between bid and offer, with a dashed line at the mid across the whole
  ladder as in A (first drawn only in the price column). The line is always broken at the price column. In compact
  rows the spread row carries the tint and the line.
- **C · Pointer**: a small ◀ opposite the ▶ last trade. Quiet, but easy to confuse with it.
- **D · Bracket**: joins the bid to the offer inside the price column, with a notch at the mid. The most to decode.

Status: B chosen 2026-12-12, with A's full-width line, and built. The line waits 300 ms for a move to last: on a wide
AAPL.OQ spread the mid jumped about 10 times a second, which read as two lines. For the same reason it is one element that glides,
and always broken at the price: full between prices and split on them looked like two different lines.

## Boards

- `Main.dc.html` (1720×1240): before #170, Follow on, Follow off after scrolling.
- `Behaviour.dc.html` (1720×1320): the same four ticks on an 11-row ladder under three policies: pinned, today
  (middle half), proposed (±2 ticks).
- `Queue.dc.html` (1720×1000): what Queue does, unchanged by this design. Queue off (one bar per level); Queue on
  (each bar split into resting orders, front of the queue at the price, my order its own segment, orders under 2% of
  the largest level merged, my place shown as `#3·900`); and `Q`, the panel of orders at the cursor price.
- `Compact.dc.html` (1720×1180): every tick versus compact on the same AAPL-like book, and a gap opened to
  every tick for trading at a price that isn't shown.
- `Toolbar.dc.html` (1900×880): the toolbar as built (#172); header / footer split, following and Follow off; the ⋯
  view menu.
- `Mid.dc.html` (1760×1240): four ways to show the mid, each with a 2-tick, a 1-tick and a 9-tick spread.
