# app-browser

A fast Arc/Dia-style browser for the laptop: vertical tabs, spaces, pinned tabs, a command bar, split view and an archive. Built on Electron. How it is built: [docs/architecture/overview.md](docs/architecture/overview.md).

## Run and install

```
npm install
npm start               # run from the code
npm run install-local   # package and install for this user, with a Start menu entry "Browser"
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
| Ctrl+1…9 | Go to space 1…9 |
| Ctrl+Shift+N | New space |
| Ctrl+Tab, Ctrl+Shift+Tab | Next, previous tab |
| Ctrl+F | Find in page |
| Ctrl+Shift+C | Copy the address |
| Alt+Left, Alt+Right | Back, forward |
| Ctrl+R, F5 | Reload |
| Ctrl+plus, minus, 0 | Zoom |
| F11, F12 | Full screen, developer tools |

Right-click a tab for split, move to space, duplicate and close below; right-click a space for rename, colour and delete. Tabs drag between pinned and normal, and onto a space's square at the bottom. Middle-click closes.

## Not included

No extensions, no passkeys, no password manager, no sync. Netflix and Spotify web need DRM (Widevine), which plain Electron does not have.
