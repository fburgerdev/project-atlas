# Architecture

A desktop browser for Windows built on Electron (Chromium). It runs on the laptop only.

The look is the night-desk palette and Instrument Sans font of Dot, Code Kit and Video Kit; each space has one of Dot's colours.

## The parts

| Part | File | What it does |
| --- | --- | --- |
| Model | `src/main/state.js` | Spaces, their pinned and normal tabs, the split, the archive, the settings. Pure data, no Electron; every rule about tabs lives here and is tested. |
| Window | `src/main/main.js` | One window without a title bar of its own; Windows draws minimise, maximise and close at the top right. Its own page is the sidebar and the top bar (navigation, address); each loaded tab is a `WebContentsView` with rounded corners, placed right of the sidebar and under the top bar; the overlay view sits on top. Turns clicks and keys into changes of the model, then redraws. |
| Sidebar | `src/renderer/index.html`, `sidebar.js`, `sidebar.css` | Draws what the window sends (`state`), sends back what was clicked (`action`). Holds nothing itself. |
| Overlay | `src/renderer/overlay.*` | The command bar (Ctrl+T, Ctrl+L) and the find bar (Ctrl+F), in one transparent view. |
| Bridge | `src/preload.js` | The only door between the browser's own pages and the main process. Web pages get no preload. |
| Typing and keys | `src/main/url.js`, `suggest.js`, `shortcuts.js`, `history.js` | What typed text means, what the command bar offers, which key does what, the visited pages. |

## How a change flows

1. A key (read from every page through `before-input-event`) or a click in the sidebar names a command.
2. `main.js` changes the model through `state.js`.
3. `changed()` saves after half a second, lays out the tab views, and sends the sidebar the new view model.

## Rules of the model

- New tabs go on top of the normal tabs; a link opened from a tab goes right below it.
- Closing a normal tab archives it. Closing a pinned tab only unloads it and brings it back to its pinned page.
- Normal tabs not opened for `archiveAfterHours` (12 by default, 0 is never) go to the archive; checked at start and every 10 minutes. The active tab and the shown split stay.
- A split is two tabs of one space; both show whenever one of them is active.
- Tabs load only when first shown, so a start with many tabs is fast.

## Saved data

In `%APPDATA%\app-browser`: `state.json` (spaces, tabs, archive, settings, window), `history.json` (up to 3000 pages), and Chromium's own profile (cookies, logins, cache). `APP_BROWSER_DATA=<folder>` starts on another profile.
