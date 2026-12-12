# Odysseus

Odysseus is the Atlas desktop browser. **Home** is where you browse. **Hestia** shows tabs you have handed to the assistant. New tabs and ordinary web links opened from the local Hestia inbox go to Home.

Choose **Send to Hestia** above a Home tab to hand it over. You can watch the live page and switch tabs while Hestia navigates. Choose **Return to Home** to take control at the page Hestia reached. Both buttons move the same tab, preserving its history and pin. Switching spaces by itself only changes what you see.

On upgrade, tabs and pins from the old area spaces appear in Home. Dia imports also go into Home. [Architecture and migration details](docs/architecture/overview.md#spaces-and-migration)

See the [vision](VISION.md) and [browser interactions](../../docs/architecture/interactions.md#browsing-alongside-hestia) for the intended experience and gaps in the current desktop browser.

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
| Ctrl+1 or Alt+1 | Go to Home (Ctrl+9 and Alt+9 also work) |
| Ctrl+2 or Alt+2 | Go to Hestia |
| Ctrl+Space | Switch between the two spaces |
| Ctrl+Tab, Ctrl+Shift+Tab | Next, previous tab |
| Ctrl+F | Find in page |
| Ctrl+Shift+C | Copy the address |
| Alt+Left, Alt+Right | Back, forward |
| Ctrl+R, F5 | Reload |
| Ctrl+plus, minus, 0 | Zoom |
| F11, F12 | Full screen, developer tools |

In Home, drag tabs between the pinned and normal lists, middle-click to close, or right-click for more actions, including **Hand off to Hestia**. In Hestia, you can select a tab, copy its address and switch spaces. Return the tab to Home to scroll, type, follow a link or change its pins.

The assistant can list handed-off tabs and navigate one to a web address on the same computer. A remote Hestia page opens links on the device viewing it. On Windows, starting Hestia with `--open` tries Odysseus first and falls back to the system browser. A failed link click in the local inbox shows an error.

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
