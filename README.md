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

## Tests

Each folder keeps its own `package.json` and tests. `npm test` at the root runs them one folder after another (`npm test -- atlas lyra` runs only those). On GitHub, `.github/workflows/tests.yml` runs every folder in its own job.
