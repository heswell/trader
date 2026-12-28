# Basket trading: design spec

These are the source files of the design canvas, kept with the code as the spec.

- Live canvas: https://claude.ai/artifact/HN7tPuSHMJ7D1Q7Bt7jhtf
- Build plan: https://claude.ai/artifact/4mKzyp7CkXm8T54J2Gnouh

| Board | Shows |
| --- | --- |
| Main.dc.html | Draft basket: weights, quantities and limit checks, light |
| MainDark.dc.html | The same, dark |
| NewBasket.dc.html | New basket dialog: index, side, notional, account, index or equal weights |
| EditWeights.dc.html | A weight changed and a name left out: scale the rest to 100% or keep as cash |
| CheckSend.dc.html | Check and send dialog: a line over a limit is cut or left out before sending |
| Live.dc.html | Working basket: progress against schedule, slippage, rejected lines first with retry |
| LiveDark.dc.html | The same, dark |
| Panel.dc.html | Baskets as workspace panels, side by side: a draft and a working basket, one basket each, picked from a list |
| PanelDark.dc.html | The same, dark |

## Proposed behaviour

- Lines that need attention (over a limit, rejected) come first, then by weight.
- Changing a weight never moves the others. An edited cell has the vertical bar on its left, as in limit setup.
- Quantities round down to the lot, and the amount left over is shown in the footer.
- Keyboard: notional takes shorthand (`10m`). Enter or typing edits a weight, Esc reverts, Delete leaves a name out.
  F9 opens Check and send, and F9 again sends. The dialog opens with focus on Keep editing.
- Cancel the rest asks first, with the same prompt as Cancel all in Orders.
- Added after the boards, so not drawn on them: Delete in the page's header, on the owner's drafts and finished
  baskets. It asks first.

## Decided

- Live books (2026-12-15): every UK 100 constituent always has a live book, adding 49 to today's 204. US 100 and
  HK 80 get books only when configured. On an M2 the simulator's benchmark went from 4.2x to about 3.6x faster than
  real time with UK 100, and to 2.6x with all three indices (336 books).
- Weights (2026-12-15): simulated market-value weights are fine for now. A definitions file can load real weights
  later.
- Names (2026-12-15): UK 100 keeps the universe's current names for now, including some that have left the
  index, such as SKY and SABMiller.
- Panel (2026-12-15): Baskets is a page and also a workspace panel (Panels palette, Trading group). The panel shows
  one basket, picked from a list, with fewer columns, and links to the page.
- Drafts (2026-12-15): a draft is seen and edited only by its owner. Once sent, a basket is visible to everyone on its
  account, as orders are.
- Strategy (2026-12-15): a new basket defaults to VWAP to the close. It can be changed for the basket or for one line.

## About the numbers

RICs, prices, lots and the ACC-EU-01 order limit (100,000) are trader's own. Weights come from its generated market
values, not from a real index. Positions, fills and slippage are made up.
