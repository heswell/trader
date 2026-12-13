# Price ladder

These are the source files of the design canvas, kept with the code as the spec.

- Live canvas: https://claude.ai/artifact/8M8CcNjsrJmJhhJ7WXNwQo
- Behaviour in full: [Market depth and price ladder](../../components/market-depth-and-ladder.md)

Status: built (#170 to #174, merged 2026-12-12). The canvas holds the ladder as built only and is kept current.
Discarded options and the earlier ladder are in git history, up to #174.

The ladders on the boards are the real component's output for sample data, at the Trader workspace's width (375 px),
converted to plain HTML. When the ladder changes, capture it again rather than editing a board by hand.

## Decisions

- **Following**: one state, shown by the Follow switch. The mid may move 2 ticks from the centre row; after 750 ms
  beyond that the rows slide to put it back. Never under the pointer or during a confirm. Any scroll turns it off.
- **Centre**: goes back to the market and turns Follow on. One style always: an action, not a state.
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

- `Main.dc.html`: following, Follow off after scrolling, dark mode.
- `Behaviour.dc.html`: how the ladder follows as the market rises three ticks.
- `Queue.dc.html`: the queue view, and the `Q` panel of orders at the cursor price.
- `Compact.dc.html`: compact rows, and a gap opened to every price.
- `Toolbar.dc.html`: confirming an order, no working orders, the ⋯ view menu, the Cancel all prompt.
- `Mid.dc.html`: the mid with a 2-tick, a 1-tick and a 9-tick spread.
