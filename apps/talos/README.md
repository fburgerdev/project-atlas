# Talos

Plan a feature in a Hestia thread. Hestia presents a Markdown proposal with affected paths and named predecessors. **build** approves that version. Open **Open in Talos** in the thread header to see its effective order and builder. In Atlas, open **Apps → Talos** for the cross-repo inventory. History contains verified merges and superseded plans.

The Talos ledger lives in `talos/plans.json` in the Hestia data directory. Its single writer runs inside the Hestia executor. The ledger, conversations and worker metadata travel together through the existing data-repo handover. The standalone Talos service serves the UI and forwards plan requests to that executor. Atlas mirrors Hestia's data using the existing mirror configuration. Code checkouts, worktrees and local backups stay on their original device.

## First update with a stuck queue

1. On each device, open Hestia's update panel. Inspect the listed turns and any running merge. Let real writes finish. A stale unheld `working` record can keep the old idle gate closed indefinitely. Check its thread, actual process and worktree before deciding it is stale. Keep the laptop as the owner during the two-device upgrade.
2. Before updating a populated installation, use a separate checkout of the merged revision to run `node apps/talos/backup.mjs` on each device. Set `APP_AI_DATA` if Hestia uses a custom data root. The command copies the full data root, its Git metadata and any externally configured repo, shared and worktree roots to a fresh sibling directory. Keep the printed directory private. Check its `manifest.json`. If a real writer still needs to run, postpone the snapshot or take a consistent filesystem snapshot.
3. With the snapshot complete, **Lock for update** lets real work drain. Update the Pi first while the laptop retains its lease. Update the laptop next. Use the existing **Update now** button when the only remaining busy entry is confirmed stale. This uses the old updater's forced-check path. Both updaters fast-forward the deployment checkout. The build queue plays no part. If either deployment checkout has local edits, save a copy and resolve the deployment checkout separately. Never run the old hard-reset takeover script on a working tree.
4. Open `http://localhost:4317/talos/` on the owner. `GET /api/talos/plans` reports the running Hestia revision, ownership and inventory. Compare IDs, briefs and branches against the snapshot. Open History for verified legacy items. For a held active batch, inspect the listed original branch, worktree status and per-item commit. **Recheck merge evidence** re-reads the target. Resume a preserved waiting item deliberately, or propose a replacement in the source thread with the old plan ID and the specific work to recover. Each dependent requires confirmation of its replacement prerequisite.

For a paired installation, both versions must support the Talos handover protocol before the laptop starts building. A paired Pi persists its passive state across restarts and heartbeat expiry. Taking back the Hestia UI while the Pi is offline leaves builds waiting for a confirmed transfer. With a single Hestia executor no peer is required.

## Launcher and access

Use the Atlas Talos install action for the Pi. For the Atlas laptop runner, include `talos` in the configured `run` list. Talos listens on loopback port 4790. In development run `node scripts/dev.mjs hestia talos` and open port 5790. The embedded route in Hestia uses the same UI and Hestia's existing host and origin checks.

The standalone service follows the private Atlas app convention. For Tailscale Serve, set `TALOS_OWNER_LOGIN` on the service to your tailnet login. Set `TALOS_HESTIA_PUBLIC_URL` to Hestia's reachable URL for source links from another device. `TALOS_HESTIA_URL` selects the local executor and defaults to `http://127.0.0.1:4317`.

## Verify the handoff

Compare the revision in `/api/talos/plans` with the merged Git revision on both devices. In a new Hestia conversation, propose a small implementation in a disposable repo, say **build**, then open its Talos link. Check that the source waits, the builder has its own branch and unrelated held items keep their original IDs. After publication compare Talos's tested SHA with the actual target and check the source conversation for one merge notice.

## Pause or roll back

Create an empty file named `talos-paused` in each Hestia data directory to suspend dispatch and new publication. Let in-flight Git operations finish. Keep the current binaries and ledger to inspect the inventory with both dispatchers inactive. Removing the file on the active owner resumes Talos. The legacy pump is absent from this version.

For a binary rollback, keep both devices paused, stop **both** Hestia processes and their auto-restart/update services, and take a new backup on each device. Retain the current data and worktrees. Restore the before-cutover backup to its original absolute paths only after moving the current directories aside. Review every item against the current remote before allowing any old dispatcher to run. To retain new work and avoid replay, keep old queue threads empty and legacy retries disabled until individually reconciled. Start only one reviewed legacy installation with the Talos instances stopped. Never run old and new binaries against the same live data at the same time.
