# app-browser

Odysseus: a fast Arc/Dia-style browser for the laptop: vertical tabs, spaces, pinned tabs, a command bar, split view and an archive. Built on Electron. How it is built: [docs/architecture/overview.md](docs/architecture/overview.md).

## Run and install

```
npm install
npm start               # run from the code
npm run install-local   # package and install for this user, with a Start menu entry "Odysseus"
npm test
```

## Keys

| Key | Does |
| --- | --- |
| Ctrl+T, Ctrl+K | Command bar: search, address, or jump to an open tab |
| Ctrl+L | Edit the current tab's address |
| Ctrl+W | Close tab (a pinned tab goes back to its pinned page) |
| Ctrl+Shift+T | Reopen the last closed tab |
| Ctrl+D | Pin or unpin |
| Ctrl+Shift+S | Split view with the previous tab, or leave it |
| Ctrl+S | Hide or show the sidebar |
| Ctrl+1…8, Alt+1…8 | Go to the areas' spaces, in order |
| Ctrl+9, Alt+9 | Go to Home |
| Ctrl+Space | Back to the space before |
| Ctrl+K, then a few letters | Jump to a space by name ('kst' is KStW) or to any tab |
| Ctrl+Shift+N | New space |
| Ctrl+Tab, Ctrl+Shift+Tab | Next, previous tab |
| Ctrl+F | Find in page |
| Ctrl+Shift+C | Copy the address |
| Alt+Left, Alt+Right | Back, forward |
| Ctrl+R, F5 | Reload |
| Ctrl+plus, minus, 0 | Zoom |
| F11, F12 | Full screen, developer tools |

Right-click a tab for split, move to space, duplicate and close below; right-click a space for rename, colour and delete. Tabs drag between pinned and normal, and onto a space's square at the bottom. Middle-click closes.

## Logins and your data

When you log in somewhere, a bar offers to save the login; next time it is filled in. Right-click a field for "Fill login". Settings has Passwords… (view, copy, delete, import a CSV) and Import from Dia….

Everything is synced through Atlas into `fburgerdev/data-project-atlas`, the logins encrypted with your age key (`~/.config/age/brain.agekey`). Details: [docs/architecture/overview.md](docs/architecture/overview.md#saved-data).

To bring in a Dia export and a password CSV with the browser closed:

```
node scripts/import-data.mjs --dia "Dia Data Export.md" --passwords "Passwords.csv"
```

## Sites that screen out bots

The browser presents itself as the complete Chromium it is: a filled `window.chrome` in every frame, German first in its languages. `APP_BROWSER_DATA=.smoke/sc APP_BROWSER_SITECHECK=.smoke/sitecheck.txt` runs it against Kleinanzeigen and two public bot checks and writes down how they answered. A site that still refuses: right-click the tab or the page, Open in Edge.

## Not included

No extensions, no passkeys, no sync of cookies. Netflix and Spotify web need DRM (Widevine), which plain Electron does not have.
