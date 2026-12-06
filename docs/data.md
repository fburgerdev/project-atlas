# Data: one repo, synced by Atlas

**Abstract.** Every app's data lives in one repo, `fburgerdev/data-atlas`, one folder per app (`apps/<app>/`). All apps run on one server, so every folder has exactly one writer and git never sees a conflict. The apps only write files; Atlas commits all of them in one batch every few minutes and pushes. Restoring is per app folder. Nothing here is built yet: this is the concept for review.

Florian's decisions, 06-12-2026: one data repo, Atlas does the pushing, a subfolder per app, everything runs on one server for now, no devices in the design yet.

## Layout

```
data-atlas/
  apps/
    atlas/       registry, contracts, secrets/*.age (what data-atlas holds today)
    hestia/      threads, queue, settings (today app-ai-data)
    odysseus/    spaces, tabs, logins encrypted (today app-browser-data)
    lyra/
    hermes/      what it extracted from mails (today only on the device)
    chronos/     entries (no data repo today)
  .gitignore     caches, logs, anything an app can rebuild
```

`data-atlas` is reused rather than a new repo: it is already Atlas's data repo, and Atlas's own files move into `apps/atlas/`.

## How it works

1. **Atlas holds the one clone** of `data-atlas` on the server and gives each app its folder at start (`APP_DATA=<clone>/apps/<app>`).
2. **Apps write plain files** into their folder and never run git. Each write goes to a temporary file first and is then renamed into place, so a commit never catches half a file.
3. **Atlas commits every few minutes** if anything changed: one commit, named after the apps that changed (`hestia, lyra`), then one push.
4. **Pull only at start.** Since only the server writes, nothing else changes the repo in between.
5. **If a push is refused** (someone else pushed), Atlas stops syncing and shows it in its view. It never merges by itself.

## Restoring

- One app: Atlas stops the app, takes its folder back to a chosen commit (`git checkout <commit> -- apps/<app>`), commits that as a new commit, and starts the app again. The other apps are not touched.
- Everything: the same for all folders. A new server starts by cloning `data-atlas` through Atlas's bootstrapper.

## Secrets and size

- Logins and credentials stay encrypted with age, as today; the key is on the server, never in the repo.
- Hestia writes the most. Caches and anything rebuildable stay out through `.gitignore`. If the repo grows too big, its history can be shortened once; the last state is what matters.

## What changes in the apps

| App | Today | After |
| --- | --- | --- |
| Atlas | `datarepo.mjs` syncs `data-atlas` for its own files | syncs the whole repo for all apps, hands out folders, offers restore |
| Hestia | pushes `app-ai-data` every 2 minutes; handover with the Pi | writes into its folder, `dataRepo` empty; no handover |
| Odysseus | pushes `app-browser-data` every 5 minutes | writes into its folder |
| Lyra | (to check) | writes into its folder |
| Hermes, Chronos | data on the device only | write into their folders |

## Moving over

One app at a time, Atlas first: stop the app, copy its current data into `apps/<app>/`, start it on the new folder, check it, then archive the old data repo on GitHub. The history of the old data repos is not imported; the archived repos keep it.

## Left out on purpose

Devices, a writer per app, handovers, sparse checkout and merging conflicts. They come back only when a second device runs apps again.
