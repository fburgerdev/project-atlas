# lib-ui

The shared look of all of Florian's apps: one palette, one set of neutrals, one type stack. Dark only.

## Palette

| Role | Name | Hex |
| --- | --- | --- |
| Background | Night | `#1b1d2a` |
| Primary | Amber | `#f5b75c` (text on it `#2a1f08`) |
| Secondary | Sea | `#9fcfca` |
| Secondary | Lilac | `#c3a6ff` |
| Secondary | Soft Red | `#ff8f8f` |
| Secondary | Moon | `#c9cde0` |

Neutrals (panel, raised, line, text greys) are derived from Night; see `tokens.css`.

## Rules

- Colours are named by what they are, not by what they mean. Each app maps meaning onto them itself (Dot: Amber = wants you, Sea = running, Lilac = done).
- One convention holds everywhere: Soft Red means danger and nothing else.
- Amber is the only primary: use it for the one thing on screen that matters most.
- Square corners, hairlines instead of fills, no decoration.
- Type: Instrument Sans for text, Literata for headings, JetBrains Mono for labels and code.

## Use

- CSS: `@import` `tokens.css` and use the variables (`var(--amber)`).
- Anything else (canvas, games, scripts): read `tokens.json`.
- `preview.html` shows the whole palette on a sample screen.
