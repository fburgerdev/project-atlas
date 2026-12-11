# lib-ui

The shared look of all of Florian's apps: one palette, one set of neutrals, one type stack. Dark only.

## Palette

| Role | Name | Hex |
| --- | --- | --- |
| Background | Night | `#1b1d2a` |
| Primary | Amber | `#f5b75c` (text on it `#2a1f08`) |
| Secondary | Deep Sea | `#2fbfb0` (variable `--sea`) |
| Palette | Lilac | `#c3a6ff` |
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
- One Amber star (the brightest) and one Deep Sea star, two where a figure needs a pair; the other stars and all lines are Moon. Lilac is a palette colour, not a secondary, and is not used in icons.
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

- CSS: load `tokens.css`, then `components.css`, and use the variables (`var(--amber)`).
- Anything else (canvas, games, scripts): read `tokens.json`.
- `preview.html` shows the whole palette and every component on a sample screen.

## Components

`components.css` holds the parts every app builds, taken from Hestia: buttons (`ui-primary`, `ui-quiet`, `ui-danger`, `ui-small`, `ui-icon`), fields, chips (`ui-chip` with `ui-amber`, `ui-sea`, `ui-lilac`, `ui-danger`, `ui-off`), cards, panels, tabs, tables, dialogs, the toast and text helpers (`ui-label`, `ui-muted`, `ui-hint`).

- `class="ui"` on `<body>` gives plain buttons, fields, tables and dialogs the look; the rest is opted into with `ui-*` classes, so an app can take them up part by part.
- **Add-only.** A class is never renamed or removed and never changes what it means; a new version of a part gets a new name. Every app takes a new lib-ui by itself, so a breaking change would break all of them at once.
- Colours stay named by what they are (`ui-sea`); each app says what they mean.

## How an app gets lib-ui

### Admin frame

Talos and Chronos serve [frame.css](frame.css) and [frame.js](frame.js) locally. Load the frame stylesheet after application CSS. Put a `header.frame-header`, `nav#frame-nav` and `main.frame-workspace` inside `body.admin-frame`. The header contains `button#frame-logo` with the app icon and name, `button#frame-refresh` and `button#frame-settings`. Give icon-only buttons accessible names.

Import `mountFrame` from the locally served module and call it once after the markup exists with `{ app, refresh, settings }`. Use the stable app name (`Talos` or `Chronos`). The app supplies the navigation entries, workspace, settings handler and asynchronous refresh handler. Refresh must throw on failure. The frame announces the outcome and ignores a second refresh while the first is running.

Above 700 px, the logo toggles pinning. The frame stores that preference under `<app>:navigation-pinned` in local storage and defaults to pinned. A 6 px amber button below the header reveals auto-hidden navigation on pointer entry or activation. Keyboard activation focuses the first entry. Both pinned and temporary navigation overlay the workspace. At 700 px and below, the logo toggles a drawer. Selecting an entry, pressing Escape or tapping outside closes it. Crossing the breakpoint clears a temporary reveal and preserves the desktop pin preference. Hidden navigation is inert, and reduced motion disables frame transitions.

Run the [headless interaction tests](test/test_frame.py) from the repository root with `python -m unittest discover -s packages/lib-ui/test`. Install Python Playwright and its Chromium browser, or set `CHROME_BIN` to an installed Chromium executable.

### Local assets

Each app keeps a copy in its repo, in `lib-ui/`: `tokens.css`, `components.css`, `tokens.json` and `sync.mjs`. It serves the files from there, so it starts fast and offline.

Once the app has started, `sync.mjs` asks GitHub once whether lib-ui changed; if it did, the new files go into a cache in the app's data folder and are used from the next load (Florian, 06-12-2026: only at start, and only after the app has booted, so loading is never slower). The check is one request when nothing changed; a file that looks wrong is not taken. Usage is at the top of `sync.mjs`. A new `sync.mjs` itself reaches an app only when its copy is updated in its repo.

Taken up so far: Atlas.
