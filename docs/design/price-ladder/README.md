# Price ladder

These are the source files of the design canvas, kept with the code as the spec.

- Live canvas: https://claude.ai/artifact/8M8CcNjsrJmJhhJ7WXNwQo
- Behaviour in full: [Market depth and price ladder](../../components/market-depth-and-ladder.md)

Status: built (#170 to #174, merged 2026-12-12). The canvas holds the ladder as built only and is kept current.
The header's Following On | Off, the new footer, the strips for my orders beyond the rows and the new status
line are on branch `feat/ladder-orders-beyond`, not merged yet (2026-12-15).
Discarded options and the earlier ladder are in git history, up to #174.

The ladders on the boards are the real component's output for sample data, at the Trader workspace's width (375 px),
converted to plain HTML. When the ladder changes, capture it again rather than editing a board by hand.

## Decisions

- **Following**: one state, and one control for it: **Following On | Off**, a toggle group like the trade mode. The mid
  may move 2 ticks from the centre row; after 750 ms beyond that the rows slide to put it back. Never under the pointer
  or during a confirm. Any scroll turns it off.
- **Centre is On**: centring always turned following on, so it is the same control. On goes back to the market now,
  even when already on; `C` does the same and moves the cursor there. A Follow switch beside a Centre button said the
  same thing twice (options A to D were compared on the canvas, 2026-12-15).
- **My orders beyond the rows**: a blue strip at that edge, with the count and the nearest price; clicking it goes there.
- **Footer**: the next order's quantity and trade mode as one control (`Quantity` is a placeholder, not a label), then
  the book (account) and Cancel all, every control 24 px tall. Below about 415 px the order settings take the top row
  and the book the rest of the second, as a book name can be long (options compared on the canvas, 2026-12-15).
- **Confirm in the footer**: the confirm bar covers the footer, beside the trading controls, rather than pushing the
  prices down from above, so the price just clicked stays where it is.
- **Status line**: says what was done (side, quantity, instrument, price, result, order id); a confirmation fades.
- **Quiet prices**: the last trade is a ▶ marker only, and round prices are landmarks, so a fast market doesn't look
  like the whole ladder moving.
- **Header and footer**: the header is where you are in the book, the footer is how you trade, and ⋯ holds the view
  options (Queue, Compact rows, Keyboard help).
- **Mid**: tinted spread and one dashed line, always broken at the price column. It waits 300 ms for a move to last,
  then glides. A line that jumped or changed shape read as two lines.
- **Compact rows**: off by default, chosen by the user, never switched on automatically. Gaps open to every price, so
  any price can still be traded.
- **Cancel all**: solid red with the order count, as in the order blotter, and it asks first with the same prompt.

## Boards

- `Main.dc.html`: following, Following off after scrolling, dark mode.
- `Behaviour.dc.html`: how the ladder follows as the market rises three ticks.
- `Queue.dc.html`: the queue view, and the `Q` panel of orders at the cursor price.
- `Compact.dc.html`: compact rows, and a gap opened to every price.
- `Toolbar.dc.html`: confirming an order, no working orders (with the footer on two rows), the ⋯ view menu, the Cancel all
  prompt.
- `Orders.dc.html`: my orders beyond the rows, in light and dark, and the status line after an order.
- `Mid.dc.html`: the mid with a 2-tick, a 1-tick and a 9-tick spread.
