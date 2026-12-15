# Page layout: panel chrome colours

These are the source files of the design canvas, kept with the code as the spec.

- Live canvas: https://claude.ai/artifact/GG2gXp6XX2eTu9Wq6hgGRm

## Chosen: option B (minimal)

Approved 2026-12-08, built in #166 (merged 2026-12-08). This canvas now holds only option B, and is kept up to date as the UI is revised.

| | Light | Dark |
| --- | --- | --- |
| App background | #FFFFFF, no grey | #101820, same as panels |
| Panel border | none | none |
| Header and tabstrip | panel colour, 1px bottom divider #EBEDEF | panel colour, divider #232B33 |
| Splitter | 9px gap, 1px line in the middle, #D5D9DD | #313A42 |
| Splitter hover | 2px bar, rgba(0,0,0,.4), resize cursor | rgba(255,255,255,.4) |
| Splitter focus | 2px dotted ring and bar in #00457E (Salt focus) | #8CC6FF |
| Watchlist filter bar and footer | white, keep their lines (filter bar bottom, footer top) | panel colour |
| Selected column-set tab | keeps its border, rgba(0,0,0,.4) | rgba(255,255,255,.4) |
| Table rows | row lines only, no zebra stripes | same |
| Stacked tabs | selected tab bold, label reserves its bold width (no shift) | same |
| Linked tab marker | none: tabs show no link marker or dot | same |
| Link dot | standalone panel: in its title bar. Stacked panel: in the component's top row (chart: left of the RIC), never in the tab. Following the active channel: the halo (below) | same |
| Toggle button groups | raised: #F5F7F8 track, 1px rgba(0,0,0,.18) border, radius 4, 1px padding; selected option a white chip with the same border | track #1A2229, rgba(255,255,255,.18), chip #101820 |

The other options (Current, A, C, the splitter focus studies and the tab-marker variants) were removed on 2026-12-08. They can be restored from the canvas's version history: version 1796718394-28ca has them all.

The layout is the default Trader workspace (`apps/portal-host/src/workspaces/traderWorkspace.ts`). Both workspace
boards mount `Main.dc.html`, whose defaults are option B; its Tweaks still offer the other panel modes, splitter styles and colours for trying changes. Boards are 1680×1050. Nav, panel, picker and filter-bar icons, the quick-filter bar, the column-set footer and the row dividers are copied from the running app. The vuu logo is left out.

| Board | Shows |
| --- | --- |
| Main.dc.html | Option B, light; the playground (Tweaks) |
| PanelBarDark.dc.html | Option B, dark |
| LinkTabs.dc.html | Chart stack top row at 2x, light and dark, with Chart then Depth selected: no tab marker, link dot in the component, bold selected tab with no shift |
| ThemeMode.dc.html | Light and dark mode in the user menu at 1.5x, light and dark: A, a Light / Dark / System toggle group under Appearance (chosen); B, the same as checked menu items |

## Decided: light and dark mode

Added and decided 2026-12-08: option A. The portal had no way to choose the colour mode. `ThemeMode.dc.html` puts it
in the user menu (from the name at the foot of the nav), under an Appearance heading above the nav display modes,
which get a Navigation heading. Three choices: Light, Dark and System (follows the operating system and changes with
it; the default). The choice is kept per user with the portal's saved state.

- **A (chosen):** one raised toggle group with icons and labels. Each option is a menu item, so ↑ ↓ reach them with
  the rest of the menu; ← → move along the group and choose. The mode changes at once and the menu stays open.
- **B (not chosen):** three checked menu items, like the display modes. Consistent with the menu, but four more rows,
  and choosing closes the menu.

## Decided: link channel in stacked tabs

Today the selected tab of a stack shows the link group button (a 9px dot and its gap) at its start, so tabs after it move 14px whenever the selection changes. Tabs carry no link marker at all. The link dot moves into each component's own top row, as the same plain dot button the panel headers use (no dropdown icon): left of the RIC in the chart; Depth, Depth chart, History, Tape and Ladder already have an instrument line where it can sit. Where the dot goes depends on how the panel is shown, not on the component: a standalone panel (Ticket, Ladder, Tape today, or the Chart if it were on its own) shows it in its title bar, which does not move; a panel in a stack shows it inside the component. The selected tab is bold; each tab label reserves its bold width with a hidden bold copy (as Salt tabs do), so bolding causes no shift. A 2px left edge and a short inset bar on linked tabs were tried and dropped.

## Decided: one marker for the active channel (halo)

Decided 2026-12-15. The active link channel was drawn four ways: a soft halo by the Ladder's title, an outlined ring
in the watchlist link column, a bordered dot with a grey ring in History's link dropdown, and a bordered dot with no
active state in the channel picker. The halo is now the one treatment everywhere (the `ChannelDot` component): a
plain 10px dot in the channel colour; the active channel, or a panel following it, is an 8px dot in a 3px halo of its
own colour at 28%, in the same 10px box; a channel with nothing on it is a hollow 1.5px ring in its colour. The
boards' panel dots (all following red) and the picker's active segment show the halo; the empty picker segments show
the hollow ring.

