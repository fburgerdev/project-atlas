# lib-ui

The shared look of all of Florian's apps: one palette, one set of neutrals, one type stack. Dark only.

## Palette

| Role | Name | Hex |
| --- | --- | --- |
| Background | Night | `#1b1d2a` |
| Primary | Amber | `#f5b75c` (text on it `#2a1f08`) |
| Secondary | Deep Sea | `#2fbfb0` (variable `--sea`) |
| Secondary | Lilac | `#c3a6ff` |
| Secondary | Soft Red | `#ff8f8f` |
| Secondary | Moon | `#c9cde0` |

Neutrals (panel, raised, line, text greys) are derived from Night; see `tokens.css`.

## Rules

- Colours are named by what they are, not by what they mean. Each app maps meaning onto them itself (Dot: Amber = wants you, Sea = running, Lilac = done).
- One convention holds everywhere: Soft Red means danger and nothing else.
- Amber is the only primary: use it for the one thing on screen that matters most.
- Rounded corners: 8 px on buttons, rows and fields, 12 px on panels and cards, 22.5 % of the size on icon tiles. Hairlines instead of fills, no decoration.
- Type: Instrument Sans for text, Literata for headings, JetBrains Mono for labels and code.

## Icons

Every app's icon is a star pattern, so all icons read as one family.

- Stars (filled dots) joined by lines, on the Night tile with rounded corners (22.5 % of its size).
- Exactly one Amber star (the brightest) and one Deep Sea star; the other stars and all lines are Moon.
- One grid for every icon, on a 100 × 100 tile (Florian's pick, 06-12-2026, version B):

  | Part | Size |
  | --- | --- |
  | Figure (star centres) | 56 across, centred; a figure with thin spikes (Atlas's poles) may run to 70 |
  | Line | 3.4, round caps and joins |
  | Amber star | radius 8.5 |
  | Deep Sea star | radius 5.8 |
  | Moon star | radius 5 |
  | Night ring round every star | 3, so a star stands clear of its lines |

- `icons/make-icons.mjs` draws every app icon (and Hestia's brain mark) from its figure, stars and lines as data, on this grid, into `icons/`. No icon is drawn by hand: change a figure or the grid there, run `node icons/make-icons.mjs`, and copy the result into the app.
- The shape says what the app does (an envelope, a thread, a lyre). A real constellation or star sign is allowed when it is simple enough to read at 16 px (Corona Borealis, Libra); most are not, and blur into noise at small sizes, so the shape is invented then.
- Only the figure changes from app to app. It must still read at 16 px: few stars, clear lines.
- No gradients, no glow, no other colours.

## Use

- CSS: `@import` `tokens.css` and use the variables (`var(--amber)`).
- Anything else (canvas, games, scripts): read `tokens.json`.
- `preview.html` shows the whole palette on a sample screen.
