# project-atlas

All apps of Project Atlas and their shared look in one repo, so that one change across several apps is one commit, one merge and one revert.

| Folder | App | Came from |
| --- | --- | --- |
| `apps/hestia` | Hestia, the inbox app (internal name `app-ai`) | `fburgerdev/app-dot` |
| `apps/atlas` | Atlas, devices, connections and apps | `fburgerdev/app-atlas` |
| `apps/odysseus` | Odysseus, the browser | `fburgerdev/app-browser` |
| `apps/lyra` | Lyra, music discovery on the Pi | `fburgerdev/app-music-ai` |
| `apps/hermes` | Hermes, the communication layer | `fburgerdev/app-hermes` |
| `apps/chronos` | Chronos, the calendar | `fburgerdev/app-chronos` |
| `packages/lib-ui` | lib-ui, colours, type and look of all apps | `fburgerdev/lib-ui` |

Each folder was imported with its full history (`git subtree add`, 06-12-2026). Data stays in the data repos, never here.

## Status

The old repos are still the ones that run and get changed. This repo is the copy that takes over once the switch is made; until then a change made in an old repo is not here.

## Trying it next to the live apps

`npm run dev` starts Hestia, Atlas, Hermes and Chronos from this repo (`npm run dev -- hestia lyra` picks others, `--list` shows all). Each runs on its live port + 1000 (Hestia 5317, Atlas 5700, Hermes 5950, Chronos 5720), with its data in `.dev-data/<app>/`, and nothing goes back to GitHub or to the live apps' data:

- Hestia: stand-in Claude and a throwaway vault, no self-update, no data repo.
- Atlas: a local registry, copied once from the live one; credentials it hands out stay in `.dev-data/atlas/connections`.
- Hermes: no Gmail sync unless `--sync`; it reads the live brain.
- Chronos: its own data; it reads the live brain's Projects Index.
- Lyra: no timers. Odysseus: its own profile, no sync (opens a window).

`--fresh` starts an app's data over. Ctrl+C stops all of them. Logs are in `.dev-data/<app>/dev.log`.

On the laptop the copy for this is `C:\Users\Florian\project-atlas`, started hidden by `scripts/dev-start.ps1` (log in `.dev-data/dev-run.log`); `scripts/dev-stop.ps1` stops it by the ports.

## Tests

Each folder keeps its own `package.json` and tests. `npm test` at the root runs them one folder after another (`npm test -- atlas lyra` runs only those). On GitHub, `.github/workflows/tests.yml` runs every folder in its own job.
