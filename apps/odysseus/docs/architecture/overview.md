# Architecture

A desktop browser for Windows built on Electron (Chromium). It runs on the laptop now; it is the one Project Atlas app meant for several devices (the phone later), so its data syncs through Atlas.

The look is the night-desk palette and Instrument Sans font of Dot, Code Kit and Video Kit; each space has one of Dot's colours.

## The parts

| Part | File | What it does |
| --- | --- | --- |
| Model | `src/main/state.js` | Spaces, their pinned and normal tabs, the split, the archive, the settings. Pure data, no Electron; every rule about tabs lives here and is tested. |
| Window | `src/main/main.js` | One window without a title bar of its own; Windows draws minimise, maximise and close at the top right. Its own page is the sidebar and the top bar (navigation, address); each loaded tab is a `WebContentsView` with rounded corners, placed right of the sidebar and under the top bar; the overlay view sits on top. Turns clicks and keys into changes of the model, then redraws. |
| Sidebar | `src/renderer/index.html`, `sidebar.js`, `sidebar.css` | Draws what the window sends (`state`), sends back what was clicked (`action`). Holds nothing itself. The frame around the page takes the space's colour, as in Arc. The spaces are named chips in the top bar, right of the address. The archive replaces the tab list, grouped by day, and folds away by itself once the pointer has left the sidebar or the space changes. Whether the sidebar is hidden is a saved setting (`sidebarHidden`). With the sidebar hidden, the left edge brings it in over the page in a view of its own (`index.html?peek`): Dot's inbox drawer copied, a 6 px edge, a 90 ms dwell, a 220 ms transition that turns round mid-way, gone 320 ms after the pointer leaves. |
| Overlay | `src/renderer/overlay.*` | The command bar (Ctrl+T, Ctrl+L) and the find bar (Ctrl+F), in one transparent view. |
| Bridge | `src/preload.js` | The only door between the browser's own pages and the main process. Web pages get no preload. |
| Logins | `src/main/passwords.js`, `logins.js`, `src/tab-preload.js` | The saved logins, encrypted with age; the "Save password?" bar and the Passwords panel; the script in every tab that notices a login being sent and fills a saved one in. A page gets only its own site's logins, judged from the address Chromium reports for it. |
| Identity | `src/main/main.js` (session), `src/tab-preload.js` | The user agent without Electron, German languages, and a `window.chrome` filled as in real Chrome, so bot filters do not take it for headless Chromium. Its brand stays Chromium. `scripts/sitecheck.js` measures it. |
| Taskbar identity | `src/main/main.js` (`tieShortcutsToApp`) | The window's app id is `fburgerdev.app-browser`. On every start the packaged app writes that id into its Start menu and pinned taskbar shortcuts, so a window opens over its pin instead of getting a second taskbar icon. |
| Sync | `src/main/datasync.js`, `state.js` (`splitState`, `joinState`) | Syncs the data with Atlas over HTTP: shared items, newer wins; this device's own files beside them. See Saved data. |
| Areas | `src/main/areas.js`, `state.js` (`alignAreas`) | After every sync and at start, fetches the brain's areas from Atlas (`GET /api/brain/areas`, read from `apps/mnemo/Core/Areas` in the data repo, in the order of the Projects Index) and makes the spaces match: an area gets the space of that name or a new one with the id `area-<slug>`; any other space is removed, its tabs to the archive (Florian, 07-12-2026); Home stays, last. Offline or without a brain, nothing changes. |
| Dia import | `src/main/dia.js`, `scripts/import-data.mjs` | Spaces, pinned tabs and tabs from a Dia export; logins from a browser's CSV. |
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
- A space is an area of Florian's; Home is the one space outside the areas. The number keys give the areas 1 to 8 in their order and Home 9; the sidebar shows the spaces as named chips in that order, and the swipe follows it. Every change of space goes through one place in the model, so Ctrl+Space can go back to the space before.
- Tabs load only when first shown, so a start with many tabs is fast.

## Saved data

Everything about Florian is in one folder, `%APPDATA%\app-browser\data`, the working copy: the browser starts from it at once and works without Atlas.

- `state.json`: spaces, tabs, archive, settings, window.
- `history.json`: up to 3000 visited pages.
- `logins.age`: the saved logins, encrypted to Florian's age public key, the key the brain's secrets use. Writing needs only the public key; reading needs the identity at `~/.config/age/brain.agekey` (setting `ageKey`), which never leaves the laptop. Without it the logins stay locked and are never written over.
- `sync.json`: what was last synced: per item its time, device and whether it still waits to be sent.

Chromium's own profile (cookies, cache) stays beside it in `%APPDATA%\app-browser` and is never synced: Windows encrypts cookies to this user, so they would be useless elsewhere.

### Syncing through Atlas

Since 07-12-2026 the data goes to Atlas, the data home (`http://127.0.0.1:4700` on the laptop, setting `atlasUrl`), which writes it into `fburgerdev/data-project-atlas` and commits it in its own checkpoints. The browser no longer runs git on its data and never writes to `fburgerdev/app-browser-data` again; the folder's old `.git` is left as it was and unused.

| What | How it is synced | In the data repo |
| --- | --- | --- |
| A space: name, colour, place in the order, pinned tabs at their pinned address | an item, `space/<id>` | `apps/odysseus/items/space/<id>.json` |
| The settings, apart from this device's own (`ageKey`, `atlasUrl`, `sidebarWidth`, `sidebarHidden`) | an item, `settings/main` | `apps/odysseus/items/settings/main.json` |
| The logins, still age-encrypted (base64; never decrypted for syncing) | an item, `logins/main` | `apps/odysseus/items/logins/main.json` |
| Open tabs, which tab and space is active, the split, the archive, the window, this device's settings, the pinned tabs' current pages | this device's file, never merged | `devices/<device>/odysseus/session.json` |
| The history | this device's file, never merged | `devices/<device>/odysseus/history.json` |

- Every save compares the items with `sync.json`; a changed item gets the time it changed and this device's name (its host name, lower case).
- Every 3 minutes, on "Sync now" and when the browser closes, it asks Atlas which items it has, fetches the newer ones and sends its own. Atlas keeps the newer of two versions and answers an older one with the winner, which the browser takes (older versions stay in git history). Two devices editing different spaces both keep their change; the same space, the later edit wins.
- Deleting a space sends a tombstone, so the delete wins against an older edit on another device. A space deleted elsewhere takes its open tabs here to the archive.
- Atlas not reachable: the browser goes on, the sidebar says so, and what changed waits in `sync.json` until Atlas is back.
- The first start after the move took the data folder as it was as the starting state and sent it. A new device (no `state.json` yet) takes what Atlas has instead of its own Home space.
- Bookmarks do not exist in the browser yet; they would be items of their own.

`APP_BROWSER_DATA=<folder>` starts on another profile, which is not synced, unless `APP_BROWSER_ATLAS=<url>` names an Atlas to sync with. `scripts/import-data.mjs` writes into the data folder; the browser sends it at its next start.
