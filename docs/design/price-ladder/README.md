# Price ladder: Auto, Centre and Queue

These are the source files of the design canvas, kept with the code as the spec.

- Live canvas: https://claude.ai/artifact/8M8CcNjsrJmJhhJ7WXNwQo

Status: approved 2026-12-08, building. The canvas shows the Ladder panel only, at 380 px as in the Trader workspace.

The Main board's toolbar matches the build: Following is a Salt `ToggleButton` (selected = following), drawn as an
outlined chip rather than the theme's dark fill; Centre has no `C` key cap (the tooltip and accessible name carry it).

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
| Following | One state, shown as a status chip (green dot, "Following"). Clicking it or `L` pauses. |
| Band | Re-centre when mid is more than 2 ticks from the centre row, then put mid back on the centre row. |
| Under the pointer | No re-centre while the pointer is over the price rows or a confirm is open; catch up when it leaves. |
| Paused | Any scroll pauses, and the chip says Paused (amber). Kept until Centre or `L`; a new instrument follows again. |
| Centre | Primary button when paused: jumps to mid and resumes following. |
| Off-screen market | Edge strip at the top or bottom with the best bid and offer; clicking it does what Centre does. |
| Queue | Icon toggle beside Cancel all, with the view options. One toolbar row, no wrapping. |

## Boards

- `Main.dc.html` (1720×1100): today, proposed following, proposed paused after scrolling.
- `Behaviour.dc.html` (1720×1320): the same four ticks on an 11-row ladder under three policies: pinned, today
  (middle half), proposed (±2 ticks).
- `Queue.dc.html` (1720×1000): what Queue does, unchanged by this design. Queue off (one bar per level); Queue on
  (each bar split into resting orders, front of the queue at the price, my order its own segment, orders under 2% of
  the largest level merged, my place shown as `#3·900`); and `Q`, the panel of orders at the cursor price.
