# Market depth and price ladder

Both components live in `@heswell/trading-ui`. They follow the selected instrument (`useSelectedInstrument()`) unless
you pass an explicit `ric`. They read EXCHANGE `depth`, `instrumentPrices` and `trades`, plus OMS `parentOrders`,
through `useTradingDataSource`, so they work against both the local test data and a remote server.

Showcase examples: `#market-depth-selected`, `#price-ladder-live` and `#price-ladder-stress`.

Reference: [MarketDepth](../api/trading-ui.md#marketdepth), [PriceLadder](../api/trading-ui.md#priceladder),
[PriceLadderView](../api/trading-ui.md#priceladderview).

| Component | Tables | RPCs | Roles |
| --- | --- | --- | --- |
| `MarketDepth` | `depth`, `instrumentPrices`, `trades`, `parentOrders` (own orders) | – | view only |
| `PriceLadder` | `depth`, `instrumentPrices`, `trades`, `parentOrders`; with the queue view on, `bookOrders` and `childOrders` | `createOrder`, `amendOrder`, `cancelOrder`, `cancelAll` | Trading needs `trading-execute`; the component has no read-only mode, so mount it only for users who can trade (the portal Ladder module is gated, see [permissions](README.md#permissions)). Clicks are blocked while the connection is down. |

Class bases `tradingMarketDepth` and `tradingPriceLadder`; bar colours `--trading-depth-bid` / `--trading-depth-ask`
(see [primitives.md](primitives.md#theming)). Account selection for own orders: `account` prop, e.g. from
[`useSelectedAccount`](selection-and-linking.md#accounts).

## MarketDepth

Aggregated two-sided book (bid | ask). Each side shows orders, quantity and price columns.

- **Depth bars** show cumulative quantity and grow outwards from the centre line. Side is conveyed by column
  position and `Bid` / `Ask` headers as well as colour.
- **Own orders**: working orders show a `◆ qty` marker at their price (screen readers hear "own").
- **Flash**: levels flash when their quantity changes.
- **Summary row**: spread (absolute and in ticks), mid and the trading phase.

```tsx
<MarketDepth account="ACC-US-01" levels={5} onLevelClick={({ side, price }) => prefillTicket(side, price)} />
<MarketDepth ric="VOD.L" showOwnOrders={false} />
```

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `ric` | `string` | selected instrument | Explicit instrument override. |
| `linkGroup` / `defaultLinkGroup` / `onLinkGroupChange` / `showLinkGroupSelector` | `LinkGroupProps` | inherited, else `red` | Link group to follow (ui-guide §5). The selector sits in the header. The choice persists with the layout. |
| `levels` | `number` | `10` | 1–10 per side (the exchange publishes `depthLevels = 10`). |
| `showOwnOrders` | `boolean` | `true` | Join own working orders (`useOwnWorkingOrders`). |
| `account` | `string` | all visible | Restrict own orders to one account. |
| `flash` | `boolean` | `true` | Flash levels on quantity change (honours `prefers-reduced-motion`). |
| `showDepthBars` | `boolean` | `true` | Cumulative-quantity bars. |
| `onLevelClick` | `({ side, price, level }) => void` | – | When set, prices become buttons. |
| …`HTMLAttributes<div>` | | | Forwarded to the root (the ref is forwarded too). |

States:

- **No instrument**: shows "Select an instrument".
- **Empty book**: shows "No orders in the book".
- **HALTED / CLOSED / POST_CLOSE**: shows a phase badge and dims the table.

Switching instrument clears the rows straight away, so the old book never shows under the new ric.

## PriceLadder (data-bound) and PriceLadderView (presentational)

A price-centred vertical ladder with one row per tick, built from the trading-schemas tick schedule (tick bands are
supported). Columns: **My bids | Bid qty | Price | Ask qty | My offers | (Volume)**.

- **Highlights**: the best bid and best ask prices are coloured and bold; the LTP has only a dark ▶ marker at the
  left of the price column, so its price stays in line and a fast-moving last price doesn't read as the whole ladder
  moving. Round-number prices are landmarks: every 5th tick bold, every 10th also with a stronger rule (`priceLandmark`). Quantity cells carry proportional bars.
- **Following** (auto-centre) keeps the inside market in the middle of the ladder.
  - It re-centres when mid / LTP has been more than 2 ticks (`RECENTRE_BAND_TICKS`) from the centre row for 750 ms
    (`RECENTRE_DWELL_MS`), putting it back on the centre row, so noise doesn't move the ladder. If the best bid or
    offer leaves the view it re-centres at once (`insideMarketOffScreen`).
  - Re-centring slides the rows by the ticks moved (180 ms) rather than changing the numbers in place, using hidden
    rows above and below the view; it doesn't animate with `prefers-reduced-motion`.
  - It holds while the pointer is over the prices or a confirm is open, so a price never moves under a click, and
    catches up when the pointer leaves.
  - Scrolling (wheel, keyboard, or dragging past the edge) turns it off. The header's **Following On | Off** toggle
    group shows whether it is on; `L` turns it on or off. A new instrument follows again.
  - **On**, or `C`, re-centres at once and follows: centring and following are one thing. On works while already on
    too. `C` also moves the cursor to the market.
  - When the inside market is off-screen, a strip at the top or bottom shows the best bid and offer; clicking it
    centres.
  - When my working orders are priced beyond the rows, a blue strip at that edge says so: `My offer at 146.68 above`,
    `My offers (2) at 146.68 above`, or `My bids (3), nearest 99.50 below` when they are at several prices. Clicking
    it centres on the nearest and stops following. Compact rows don't need it: they include every price I have an
    order at.
- **Mid**: the prices between the best bid and offer are tinted, and a dashed line crosses the ladder at the mid, broken at
  the price column: through its row when the mid is a price, or between two rows when it isn't. It is a single line
  that glides to its new place, in step with the rows. The line moves once
  the mid has stayed away for 300 ms (`MID_DWELL_MS`), or at once when the bid or offer reaches it or the ladder re-centres, so a mid that jumps
  and comes straight back doesn't look like two lines. The header adds
  the value when the panel is at least 460 px wide.
- **Quantities beyond the depth levels**: the exchange publishes 10 levels a side, so a price with my order can drop out
  of the data while the order still rests. The bid / ask cell then shows the order-by-order total when the queue is on,
  else my own quantity as a minimum (`300+`). Bars are relative to the largest level published on either side, so they
  rescale when another level changes.
- **Compact rows** (in the view menu, off by default, saved with the layout): rows only for prices with resting size or
  my orders, for sparse or wide books.
  - A thin **gap row** says how many empty prices were left out between two levels. A **spread row** stands in for the
    prices between bid and offer, with the mid, and stays in the middle while following. A last trade at a hidden price
    shows in the row that hides it.
  - Clicking a gap (or Enter on it) lists every price in it, for trading at one of them, until the pointer leaves the
    prices or the cursor leaves the gap. `B`, `S`, `M` and Delete do nothing on a closed gap; the status line says how
    to open it. A gap of more than 50 prices opens 25 from each end.
  - Rows don't come or go while the pointer is over the prices, or during a confirm or a move, so a price never moves
    under a click. The gap says what it is holding back ("3 ticks · +1 level").
- **Header** (where you are in the book): instrument and spread, Following On | Off (the word Following is hidden
  below 340 px), and ⋯, the view menu:
  **Queue** (the queue view), **Compact rows** and **Keyboard help** (also `?`), which shows the key reference under the ladder.
- **Footer** (how you trade): the next order's quantity and trade mode (Confirm / 1-click) as one control, with
  `Quantity` as the placeholder; then the `footerContent` content (the Trader feature puts the book, an account
  selector, there), and **Cancel all** with the number of working orders it would cancel, disabled when there are
  none. Every control is 24 px tall. With `footerContent` and below about 415 px the order settings take the top row.
- **Status line**: after an order it says what was done, e.g. `Sell 100 AAPL.OQ at 146.68 accepted (O-106953)` or
  `Buy 400 VOD.L moved to 224.95 (O-12)`. A confirmation fades after 6 s (`STATUS_INFO_MS`) and goes when the
  instrument changes; an error stays until the next action.
- **Click-to-trade**: click a bid cell to buy a limit order at that price, or an ask cell to sell.
  - Modes: `confirm` (default; a confirm bar over the footer, so no price moves when it opens; Enter / Escape) or
    `one-click`.
  - Set the quantity in the footer (default 100, rounded up to the lot size).
- **Amend**: drag an own order to another price. This calls `amendOrder` for each actionable order there. The keyboard
  path is `M`, then the arrows, then Enter.
- **Cancel**:
  - Double-click an own-order cell, or press `Delete` at the cursor, to cancel every own order at that level. If the
    cursor is on an own-order column, only that side is cancelled.
  - **Cancel all** asks first, with the blotter's prompt (focus starts on **Keep orders**), then calls `cancelAll` for
    the ric and account. With an account the server cancels every working order on it in that instrument: untriggered
    stops and algo orders, which the ladder doesn't show, and orders other traders placed. The button and the prompt
    count those too, and the prompt says how many someone else placed. Changing instrument closes the prompt.
- Amend and cancel apply only to NEW, PARTIALLY_FILLED and REPLACED orders (see `actionableOrders`). A drag changes the
  price, so the order goes to the back of the new level (only a same-price quantity decrease keeps queue priority).
- **Queue view** (**Queue** in the view menu, saved with the layout). Built from the order-by-order (L3) `bookOrders` table:
  - Each bid / ask bar is split into one segment per resting order, front of the queue next to the price. Your orders
    are drawn in the own-order colour. Small orders, and everything after 12 segments, merge into one lighter segment;
    your orders never merge.
  - The own-order cells show your place in the queue and the size ahead of you: `#3·900` is "3rd in queue, 900
    ahead". With several orders at one price it's the one nearest the front. These columns are wider while Queue is on;
    without room for both, the size ahead is left out first, then the place. `Q` always shows both.
  - `Q` opens a panel for the cursor row: each order's size, the size ahead of it and its age, yours highlighted. It
    follows the cursor; the cursor column picks the side, and on the price column the side the price is on.
  - Your orders are matched through the OMS: `childOrders.exchangeOrderId` of your working LIMIT orders equals
    `bookOrders.orderId`. The feed itself is anonymous.
  - The quantities stay the L2 `depth` sizes. The two tables arrive separately, so for up to one publish interval
    (100 ms) the segments may not add up exactly to the number. A price missing from the published levels is empty,
    whatever the queue still says.
  - With `exchangeSim.bookOrders=0` the table is empty; turning Queue on then says "Order-by-order data isn't
    enabled on this server".
  - `bookOrders` and `childOrders` are only subscribed while the queue or the panel is showing.

```tsx
<PriceLadder
  account="ACC-US-01"
  showVolume
  defaultTradeMode="confirm"
  onOrderEvent={(e) => log(e)}
  onError={(error, action) => toast(`${action.type}: ${error.reason}`, error.message)}
/>
```

### PriceLadder props

Supports every `PriceLadderViewProps` prop except the data props (`bids`, `asks`, `ownOrders`, `tickSchedule`,
`on*Orders`, …), plus:

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `ric` | `string` | selected instrument | |
| `linkGroup` / `defaultLinkGroup` / `onLinkGroupChange` / `showLinkGroupSelector` | `LinkGroupProps` | inherited, else `red` | Link group to follow (ui-guide §5). The selector sits in the header. The choice persists with the layout. |
| `notify` | `boolean` | `true` | Send acks and RPC failures to `useTradingNotifications()` when a provider is mounted (deduped with stream toasts). |
| `account` | `string` | – | Account for new orders. It also filters own orders. Without it, new orders are disabled ("No account: view only"). |
| `levels` | `number` | `10` | Depth levels per side. |
| `timeInForce` | `TimeInForce` | `DAY` | |
| `clOrdIdPrefix` | `string` | `"LDR"` | A unique `clOrdId` is generated for each order. |
| `onOrderEvent` | `(e: PriceLadderOrderEvent) => void` | – | Fires after each successful RPC, one of: `{ type: "create", request, response }`, `{ type: "amend", order, price, response }`, `{ type: "cancel", order, response }`, `{ type: "cancelAll", ric, account?, response }`. |
| `onError` | `(error: TradingRpcError, action: PriceLadderAction) => void` | – | The error is parsed with `parseRpcError` (`reason`, `message`) and also shown in the status line. |
| `enableQueue` | `boolean` | `true` | Offer the queue view (Queue in the view menu and the `Q` panel). |
| `showQueue` / `defaultShowQueue` / `onShowQueueChange` | `boolean` | `false` | The queue view (Queue in the view menu). Uncontrolled, it's saved with the layout when the ladder has an `id`. |
| `onQueuePanelChange` | `(open: boolean) => void` | – | The `Q` panel opened or closed. |
| `compact` / `defaultCompact` / `onCompactChange` | `boolean` | `false` | Compact rows. Uncontrolled, it's saved with the layout when the ladder has an `id`. |

Orders go through `sendTradingRpc` on the ladder's `parentOrders` viewport (`createOrder`, `amendOrder`,
`cancelOrder`, `cancelAll`). New orders are disabled while the phase is HALTED, CLOSED or POST_CLOSE.

### PriceLadderView props

A pure view, driven entirely by props. Use it with your own data (as the stress example does), or to put the ladder
behind a different data layer.

| Prop | Type | Notes |
| --- | --- | --- |
| `ric`, `priceFormat`, `tickSchedule`, `lotSize` | | Rows need a `tickSchedule` (use `instrumentTickSchedule(inst)`). |
| `bids`, `asks` | `readonly { price, size }[]` | Best first. |
| `last`, `referencePrice` | `number` | `last` drives the LTP highlight. Centring uses mid, then last, then the reference price. |
| `ownOrders` | `ReadonlyMap<string, OwnOrdersAtPrice>` | Keyed by `ownOrdersKey(side, price)`. |
| `tradedVolume`, `showVolume` | `ReadonlyMap<number, number>`, `boolean` | Keyed by `priceKey(price)`. |
| `rowCount` | `number` | Default: fills the height (min 5). |
| `autoCentre` / `defaultAutoCentre` / `onAutoCentreChange` | | Following the market. Controlled or uncontrolled. On by default. |
| `quantity` / `defaultQuantity` / `onQuantityChange` | | |
| `tradeMode` / `defaultTradeMode` / `onTradeModeChange` | `"confirm" \| "one-click"` | Default `confirm`. |
| `tradingEnabled`, `disabledReason` | | Disables new orders only. |
| `status`, `statusKind` | `ReactNode`, `"info" \| "error"` | Status line in a live region. |
| `footerContent` | `ReactNode` | Content in the footer after the quantity and trade mode, e.g. the book (account) selector. |
| `onTrade` | `({ side, price, quantity }) => void` | |
| `onAmendOrders`, `onCancelOrders` | `(orders: OwnOrder[], price) => void` | |
| `onCancelAll` | `() => void` | The button is hidden when omitted and disabled when there is nothing to cancel. Confirm here: the view doesn't ask (`PriceLadder` does). |
| `cancelAllCount` | `number` | Orders Cancel all would cancel, shown on the button. Default: the own orders in the ladder. |
| `queues` | `ReadonlyMap<string, LadderQueue>` | Keyed by `ownOrdersKey(side, price)` (see `buildLadderQueues`). Without it the Queue menu item and `Q` panel are hidden. |
| `showQueue` / `defaultShowQueue` / `onShowQueueChange` | `boolean` | Queue bars and own queue position. Off by default. |
| `queueUnavailableReason` | `string` | Shown in the status line while Queue is on (e.g. L3 off on the server). |
| `onQueuePanelChange` | `(open: boolean) => void` | |
| `compact` / `defaultCompact` / `onCompactChange` | `boolean` | Rows only for prices with orders. Off by default. |

### Keyboard and accessibility

The ladder (`<table role="grid">`) is a single tab stop. The cursor cell is exposed through `aria-activedescendant`
rather than a roving tabindex. Rows are recycled by slot, so moving DOM focus would chase ticking prices. Price cells
are labelled with their state (e.g. "3,440, last traded, best ask"), and own-order cells with their totals
(e.g. "my bids 500 in 2 orders"). With Queue on, bid / ask cells add the queue ("bid 600, 3 orders, mine 2nd in
queue, 300 ahead") and own-order cells add your position.

| Key | Action |
| --- | --- |
| ↑ / ↓ (Shift: ×5), PageUp / PageDown | Move the price cursor. At the edges this scrolls and pauses following. |
| ← / → | Move the cursor column. |
| `B` / `S` | Buy / sell at the cursor price (in confirm mode this opens the confirm bar). |
| Enter / Space | Trade on a bid / ask column, confirm a pending order, or drop a keyboard move. |
| `Delete` / Backspace | Cancel own orders at the cursor level. |
| `M` | Start a keyboard move of own orders at the cursor, then use the arrows and Enter (Escape aborts). |
| `C` | Re-centre and resume following. |
| `L` | Pause or resume following. |
| `Q` | Open or close the queue panel for the cursor row. |
| Enter on a gap (compact rows) | Show every price in the gap. Escape, or moving out of it, closes it. |
| Escape | Cancel a pending confirm or move, or close the queue panel. |

### Performance

The view renders a fixed set of recycled rows (slot keys), each memoised on its own props, so a depth update
re-renders only the rows that changed.

Numbers below come from the `#price-ladder-stress` showcase example. Setup: synthetic book, about 40 visible rows,
React Profiler plus an rAF frame counter, 10 s runs, headless Chrome on an Apple Silicon Mac, dev build.

| Target updates/s | Achieved | FPS (min) | Commit avg / p95 / max (ms) | Frames > 33 ms |
| --- | --- | --- | --- | --- |
| 50 | 50 | 60 (60) | 2.02 / 8.8 / 9.7 | 0 |
| 100 | 100 | 60 (60) | 1.29 / 7.4 / 9.0 | 0 |
| 200 | 197 | 60 (60) | 0.98 / 2.3 / 8.2 | 0 |

Production builds are faster: there are no dev checks and no Profiler overhead. For comparison, the real exchange
publishes depth roughly every 60 ms per instrument.

## Shared hooks and utilities

These are exported from `@heswell/trading-ui` for other components to reuse.

| Export | Purpose |
| --- | --- |
| `useDataSourceRows(dataSource, options)` | Subscribes to a `DataSource` and returns `TradingRow` objects keyed by column, rAF-coalesced. Use it for non-table components (see ui-guide §12). |
| `useMarketDepth(ric, levels?)` | `depth` rows for a ric, split into `bids` / `asks`, best first, with cumulative sizes. |
| `useInstrumentPrice(ric)` | The live `instrumentPrices` row (static data, prices and phase). |
| `useTradedVolume(ric, enabled?)` | Traded quantity per price: `trades` grouped by price. Limited to the trades ring buffer. |
| `useFollowedInstrument(ric?, { linkGroup? })` | The explicit ric, or else the selected instrument of the link group, merged with its live prices. |
| `useOwnWorkingOrders(ric, { account? })` | Working LIMIT `parentOrders` (and STOP_LIMIT once triggered: `restsAtLimit`) for a ric, plus `byPrice` keyed by `ownOrdersKey(side, price)`. |
| `useBookQueue(ric, { enabled?, ownOrderIds?, events?, eventWindow?, eventAdvanceMs? })` | The L3 queue of every level from `bookOrders`, front first, with your orders marked and your rank / size ahead per level. With `events`, it also follows the `bookEvents` tape and the `bookStatus` marker through a `BookFeed` ([`@heswell/book-model`](../../packages/book-model/README.md)): `activity` gives fills and cancels ahead of each of your orders, and `source` says whether events (`events`) or snapshots (`snapshot`, tape off) keep the book up to date. The tape is read forward from the marker's seq (`seq > N`, ascending, up to `eventWindow` 500 rows), and N moves to the highest seq received once half the window has arrived or every `eventAdvanceMs` (1 s). Activity is counted from when the tape first drives the book. It reads the `bookStatus` marker in either mode: `restingOrders` is the marker's order count, and `truncated` is set when that exceeds `maxOrders` (2,000). A truncated book stays on snapshots, since a partial snapshot never matches its marker. |
| `buildLadderQueues(rows, ownOrderIds, previous?)` | The pure grouping behind `useBookQueue`. Unchanged levels keep their object, so memoized rows skip re-rendering. |
| `useOwnExchangeOrderIds(ric, orders)` | Exchange order ids (`childOrders.exchangeOrderId`) of your working orders, to find them in `bookOrders`. |
| `queueSegments`, `queuePositionText`, `compactQuantity` | Queue bar segments, "3rd in queue, 900 ahead", and 1.2k-style sizes. |
| `useComponentSetting(key, default, { persistKey? })` | A small UI setting saved with the layout, in the same places as the link group. |
| `actionableOrders(orders)` | Keeps only NEW / PARTIALLY_FILLED / REPLACED orders. |
| `useLevelFlash(levels, version, resetKey)` | Flash state per `levelKey(side, price)` when quantity changes. |
| `tradingPhaseText`, `isInactivePhase(phase)`, `instrumentTickSchedule(inst)` | Phase labels, a halted / closed check, and a `TickSchedule` built from instrument static data. |
| `ladderPrices`, `ladderReferencePrice`, `needsRecentre`, `priceKey` | Ladder maths (built on `stepTicks`). |

## Known gaps

- The exchange simulator doesn't populate `depth.ownSize`. Own quantity comes from a client-side `parentOrders`
  subscription, so it covers only OMS orders the user can see.
- Traded volume at price covers only the trades still held in the exchange's trades ring buffer.
- The CSS class base is `trading<Name>`, following ui-guide §1.
