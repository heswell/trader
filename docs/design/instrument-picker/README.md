# Instrument picker: design spec

These are the source files of the design canvas, kept with the code as the spec.

- Live canvas: https://claude.ai/artifact/TFaxdKxftNLYz3Uj6Usa7h

| Board | Shows |
| --- | --- |
| Main.dc.html | Prototype · title bar picker (click a channel, type, pick) |
| Compact.dc.html | Compact picker · variants and states |
| Dropdown.dc.html | Dropdown · states |
| Row.dc.html | Completion row · anatomy and states (2x) |

`canvas.json` holds the board layout.

## Channel marker since 2026-12-15

The dots on these boards predate the shared channel marker. The active channel is now drawn with the halo
(`ChannelDot`), not a ring or a bordered dot: see the decision in [page-layout-chrome](../page-layout-chrome/README.md).
