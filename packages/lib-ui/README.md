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

## Relationship inspector

The [Node adapter](inspector-server.mjs) owns a bounded journal and read-only HTTP endpoints. The [browser module](inspector.js) renders a local Mermaid flowchart, a lazy tree for the app's data and one exchange history per operation on a selected peer. The packaged Mermaid 11.17.2 browser build and its [license](vendor/mermaid-LICENSE) live in `vendor/`. All browser requests stay on the app's origin.

### Register the application

Create one inspector per process and app-specific writable directory. Supply the catalog from application source. Each operation names the actual caller and callee. For an incoming endpoint the caller identifies its documented consumer, not an authenticated identity. Model background jobs through the same outgoing operations as interactive requests. Use separate operation IDs for methods sharing a route.

```js
import { createInspector } from '../../packages/lib-ui/inspector-server.mjs';
const catalog = {
  app: 'example',
  nodes: [{ id: 'example', title: 'Example' }, { id: 'atlas', title: 'Atlas' }],
  operations: [{
    id: 'discover', from: 'example', to: 'atlas', method: 'GET',
    route: '/api/discovery', title: 'Discover apps',
    description: 'Resolve installed service locations.', responseFields: ['apps']
  }]
};
const inspector = createInspector({ catalog, directory, children, limit: 100 });
```

Use stable lowercase IDs beginning with a letter. Available methods are GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS and CALL. Use a route template for a dynamic resource. `limit` is a row count from 1 to 1000. Writes run serially and replace a single file atomically. Use a directory with a single writer. Optional `onError(message)` receives a fixed diagnostic for a journal I/O failure.

#### Preview field policy

Each operation can list up to twelve approved top-level keys per side in `requestFields` and `responseFields`. By default these produce type labels or array lengths. To preserve specific public protocol values, supply a matching `requestPolicy` or `responsePolicy`. For example, `responseFields: ['ok','count','phase','error'], responsePolicy: {ok:'boolean', count:'number', phase:{enum:['ready','busy']}}` preserves a strict boolean, a finite number and an exact listed string of at most 64 characters. Select only non-sensitive fields for these rules. Unrecognised strings including error messages stay redacted. Credential-like keys are excluded even when listed. Nested objects, headers and query strings are never copied. Approved literal values appear as `{value:…}` in the API and as formatted values in the viewer. Restoring a journal validates every literal against the current operation policy. Older shape-only entries remain readable.

Buffers, typed arrays, ArrayBuffers and Blobs are represented by a binary marker. For a streamed body set `payload.requestBinary` or `payload.responseBinary` to true. For a partial body set `payload.requestTruncated` or `payload.responseTruncated` to true. The adapter can set both flags without reading any bytes. The viewer also flags clipping when a present approved field exceeds the twelve-field limit or a redacted string exceeds 4096 characters. The journal uses `$body` for whole-body markers and `$truncated: true` for clipping. All marker values are validated on restore.

### Capture at the service boundary

For incoming requests call `inspector.incoming(operationId, res, payload)` once before the handler or its access checks. Supply an optional plain object and assign `payload.request` and `payload.response` to the parsed bodies when available. Finish or disconnect records exactly one outcome. For outbound work call `await inspector.outgoing(operationId, async () => { … }, payload)`. Its callback returns the original result, optionally with a numeric HTTP `status`, or throws the original exception. Set the payload on the normal parse path. A thrown failure records 503, and a disconnected incoming response records 499. For clients with custom error handling, `await inspector.record(operationId, numericStatus, startTimeInEpochMs, payload)` records directly. Instrument each boundary once. Journal records include only operation, numeric status, completion epoch milliseconds, duration milliseconds and the two redacted field summaries.

### Mount the inspector

Call `if (await inspector.handle(req, res)) return;` inside the app's HTTP server after any applicable app-wide authorization and before its fallback route. The adapter serves an exact allowlist of public static assets and three loopback-only read endpoints. The loopback check also inspects Host, Origin, proxy and fetch-site headers. Preserve each application's own access checks when integrating. Inspector requests never enter the traffic journal.

| GET endpoint | Response |
| --- | --- |
| `/api/inspector/catalog` | The catalog object above |
| `/api/inspector/data?parent=<opaque id>` | `{nodes:[{id,title,hasChildren}]}` from the async `children(parent)` adapter. An absent parent is passed as `null`. Return direct children only, and resolve opaque IDs against authorized app records. |
| `/api/inspector/exchanges?operation=<id>` | `{rows:[…]}`, newest first. Omitting the filter returns all retained rows. |

Load `/packages/lib-ui/tokens.css` and `/packages/lib-ui/inspector.css`. Import `mountInspector` from `/packages/lib-ui/inspector.js` and pass the workspace element once it exists. The module loads the same-origin Mermaid build on demand. Buttons provide keyboard access to each diagram location. Run the [headless inspector test](test/test_inspector.py) using the Playwright setup described under Admin frame.

See [Agora](../../apps/agora/README.md) for a complete integration and its route coverage test.

Each operation supplies `access` and `inputs` as brief descriptions from its handler. Multi-step operations can supply `sequence`, an ordered array of `[sender, recipient, action]` triples using static participant IDs and labels. Selecting one renders a local Mermaid sequence diagram. A relationship with several operations opens a menu of individually selectable arrows labelled by method, route and action. Peer views offer direction and failure filters. Examples come from redacted local history.

Use the [coverage assertion](inspector-coverage.mjs) in each application's tests. Pass `assertOperationCoverage(catalog, inventory)` an independently enumerated array of `{from,to,method,route}` entries from incoming dispatch and outgoing peer clients. Include scheduled calls and failure paths in the corresponding service tests.
