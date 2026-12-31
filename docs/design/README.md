# Design boards

Every design canvas made for trader, in one place. Each one is a live, interactive canvas on claude.ai. Its source
files (`*.dc.html` boards plus `canvas.json`) are copied into a folder here, so a session can read a design without
opening the canvas.

**Before designing anything, check this index for an existing board on the same area, and keep new designs
consistent with it.** Settled decisions live in the canvas notes and in each area's plan doc.

## Adding or updating a design

1. Make the canvas on claude.ai as usual.
2. Copy its `project/*` files into `docs/design/<slug>/` and add a `README.md` (see
   [instrument-grid](instrument-grid/README.md)).
3. Add a row to the right area below, with its status. Add a new area if none fits.
4. When a canvas changes, copy its files again. When its status changes, update the row.

Status: **Exploring** (options open), **Awaiting feedback**, **Approved** (ready to build), **Built** (shipped; the
boards are now history, the code is the source of truth), **Superseded**.

## Workspace layout

| Design | Status | Canvas | Plan doc | Sources |
| --- | --- | --- | --- | --- |
| Page layout: panel chrome, option B (white throughout, no panel borders, header dividers, hairline splitters, link dot out of stacked tabs; canvas holds B only and is kept current) | Built (#166) | [canvas](https://claude.ai/artifact/GG2gXp6XX2eTu9Wq6hgGRm) | [plan](https://claude.ai/artifact/PGCeh7bCUkTym2qNph3tfi) | [page-layout-chrome](page-layout-chrome/README.md) |
| Light and dark mode (Light / Dark / System as a toggle group in the user menu, option A; board on the page layout canvas) | Approved (building) | [canvas](https://claude.ai/artifact/GG2gXp6XX2eTu9Wq6hgGRm) | | [page-layout-chrome](page-layout-chrome/README.md) |
| Active link channel marker: one halo everywhere (panel title link button, link dropdown, watchlist link column, channel picker), the `ChannelDot` component; boards on the page layout canvas | Built (this change) | [canvas](https://claude.ai/artifact/GG2gXp6XX2eTu9Wq6hgGRm) | | [page-layout-chrome](page-layout-chrome/README.md) |

## Instruments and market data

| Design | Status | Canvas | Plan doc | Sources |
| --- | --- | --- | --- | --- |
| Instrument picker (title-bar ChannelPicker, search dropdown, completion row; channel dots superseded by the halo marker) | Built | [canvas](https://claude.ai/artifact/TFaxdKxftNLYz3Uj6Usa7h) | | [instrument-picker](instrument-picker/README.md) |
| Instrument grid redesign (link column, pinned rows, panel header, footer, row actions, light/dark; link dot ring superseded by the halo marker) | Built (stack #84) | [canvas](https://claude.ai/artifact/YZNNasvzknSnRH3BEgBuE3) | [plan](https://claude.ai/artifact/WRKNzCxB7WhVXGHTDXfRj7) | [instrument-grid](instrument-grid/README.md) |
| Watchlists and column sets (New Watchlist dialog, column sets carry quick filters, shared or scoped sets) | Built (stack #105) | [canvas](https://claude.ai/artifact/4j7Zdx3DXQmqVEhJCP6tFa) | [plan](https://claude.ai/artifact/Lzx9JPCmxXS11kMibkLysx) | [watchlists-column-sets](watchlists-column-sets/README.md) |

## Screening and filters

| Design | Status | Canvas | Plan doc | Sources |
| --- | --- | --- | --- | --- |
| Instrument grid screening (fundamentals columns, column picker, column sets, number shorthand) | Built | [canvas](https://claude.ai/artifact/5dRbmjsZ6jRji9Qy1YYSiS) | [plan](https://claude.ai/artifact/RjHPphHR6GfmN1QB6hZ4Uw) | [instrument-grid-screening](instrument-grid-screening/README.md) |
| Compact filter bar (vuu-ui FilterBar, used as-is by the grid) | Built upstream | [canvas](https://claude.ai/artifact/Lntwf5HRb97dvnzoTXv2gE) | | [compact-filter-bar](compact-filter-bar/README.md) |

## Order entry

| Design | Status | Canvas | Plan doc | Sources |
| --- | --- | --- | --- | --- |
| Order ticket review (keyboard-first critique of current ticket) | Built | [page](https://claude.ai/artifact/DJyPP6tkJUnPJUMHPtkAWY) | [plan](https://claude.ai/artifact/D8tjXywxUAy7i94uyHne4F) | [order-ticket-review](order-ticket-review/README.md) |
| Order ticket concept | Built | [page](https://claude.ai/artifact/MxNxyfCP55hoipn4bX9LHk) | [plan](https://claude.ai/artifact/D8tjXywxUAy7i94uyHne4F) | [order-ticket-concept](order-ticket-concept/README.md) |
| Price ladder (following the market, header / footer, mid line, compact rows, queue view, Cancel all prompt; canvas holds the ladder as built only and is kept current) | Built (#170–#174); Following On \| Off, book in footer, orders beyond: building | [canvas](https://claude.ai/artifact/8M8CcNjsrJmJhhJ7WXNwQo) | | [price-ladder](price-ladder/README.md) |

## Baskets

| Design | Status | Canvas | Plan doc | Sources |
| --- | --- | --- | --- | --- |
| Basket trading (index definitions, weights grid, whole-basket check before sending, working view with schedule, slippage and retry) | Built (stack #182) | [canvas](https://claude.ai/artifact/HN7tPuSHMJ7D1Q7Bt7jhtf) | [plan](https://claude.ai/artifact/4mKzyp7CkXm8T54J2Gnouh) | [basket-trading](basket-trading/README.md) |

## Orders, fills and blotters

| Design | Status | Canvas | Plan doc | Sources |
| --- | --- | --- | --- | --- |
| Order blotter depth panel | Built | [canvas](https://claude.ai/artifact/R6zWzirg6zec5uxBeTKEox) | | [order-blotter-depth](order-blotter-depth/README.md) |
| Orders and fills redesign (SplitPane, Salt toolbar, Cancel all, display-only channel bookends) | Built (stack #103) | [canvas](https://claude.ai/artifact/Y4FG4GNu38vsvRji4VvCap) | [plan](https://claude.ai/artifact/8E4Jhe3KQP4mxUZMu6GRgs) | [orders-fills](orders-fills/README.md) |

## Risk and limits

| Design | Status | Canvas | Plan doc | Sources |
| --- | --- | --- | --- | --- |
| Trading limits (monitor tree grid, breaches, temporary increase, setup as a tree or list, edit sessions saved as change sets for maker-checker, templates, kill switch, ticket pre-trade check) | Built (phases 1–4 in stack #148, phase 6 in stack #158, phase 5 in stack #162) | [canvas](https://claude.ai/artifact/FmWSutmPWFBF6JJyMrb9FZ) | [plan](https://claude.ai/artifact/1yrcHpQS3sbVXfq6juqQxU) | [trading-limits](trading-limits/README.md) |

## Users and sign-in

| Design | Status | Canvas | Plan doc | Sources |
| --- | --- | --- | --- | --- |
| Standalone mode: sign-in and switch user (list of users or cards by role; Switch user as a list beside the user menu or back to the sign-in page) | Built (#190): 1A list and 2A menu list. The Demo list beside Switch user follows 2A and has no board; not merged | [canvas](https://claude.ai/artifact/WC8UiRq7dcPqk35HyaPUai) | [plan](https://claude.ai/artifact/GqYrLTeQd1qXgTifqbT8Fe) | [standalone-users](standalone-users/README.md) |

## Other trader plans (no canvas)

[Futures support](https://claude.ai/artifact/HEZguaQG68ZTyAqPPvHDWb) ·
[Options support](https://claude.ai/artifact/SUtfdfaCPMKjkDDxrpYmWy) ·
[Showcase CLI refactor](https://claude.ai/artifact/Gbh1TPEaDdpzwLsdVPFsSu)

## Vuu portal designs (not trader)

Made in vuu sessions; listed so they are not mistaken for trader work or redesigned twice. Sources are not copied
here.

[Vuu Portal Home](https://claude.ai/artifact/Bf5rhBgQYKoVgzCvZ1yydX) ·
[Vuu Portal Explorer](https://claude.ai/artifact/9WCYJzn9moTQUAah1fyqi2) ·
[Notifications browser](https://claude.ai/artifact/1E4MadFetGEn8DbzYq6QRM) ·
[User Admin workflow](https://claude.ai/artifact/61CkHP7uvhcdATndEobrvz) ·
[Module config views](https://claude.ai/artifact/UUubF4dewaiHuZj4jTkdRs) ·
[Vuu Tables panel](https://claude.ai/artifact/P1rouqUszcgmwXb8LwD95r) ·
[Portal runtime configuration](https://claude.ai/artifact/HefbdzpSZXQREYYJTzYsa5) ·
[Table performance benchmarking](https://claude.ai/artifact/E6WRgh8c5uLQaNxmwC95rN)
