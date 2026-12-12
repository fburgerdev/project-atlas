# Talos

Talos execution is retired by default. See the [vision](VISION.md) for the distinction between today’s archive and a future coordinator. Open the dashboard to inspect saved plans and history. For new work, copy a Markdown artifact from Hestia into Codex using the [development workflow](../../docs/architecture/development.md). The operator instructions below apply to an explicitly restored legacy installation.

The standalone opening page maps Atlas health probes, client requests and Talos calls to the Hestia executor. Select Talos to browse repositories, plans and forwarded requests. Expanding a repository reads the executor inventory. Selecting a peer or arrow shows matching operations and recent outcomes. The loopback-only inspector stores up to 100 redacted exchanges in `TALOS_DATA`, falling back to `ATLAS_APP_DATA` and then `~/.local/share/talos`. Hestia serves the existing controls and deep links at `/talos/`. The standalone dashboard remains available at `/dashboard`.

Plan a feature in a Hestia thread. Hestia presents a Markdown proposal with affected paths and named predecessors. **build** approves that version. Open **Open in Talos** in the thread header to see its effective order and builder. In Atlas, open **Apps → Talos** for the cross-repo inventory. History contains verified merges and superseded plans.

The Talos ledger lives in `talos/plans.json` in the Hestia data directory. Its single writer runs inside the Hestia executor. The ledger, conversations and worker metadata travel together through the existing data-repo handover. The standalone Talos service serves the UI and forwards plan requests to that executor. Atlas mirrors Hestia's data using the existing mirror configuration. Code checkouts, worktrees and local backups stay on their original device.

## Handoff and dashboard controls

In an ordinary Hestia chat you can also ask to implement a Markdown document from earlier in the discussion or select a specific Markdown artifact revision. The handoff returns its Talos link and effective order. Continue chatting in the same source conversation under Working.

Expand a dashboard row for its dependencies, workers and activity. Delete is available until dispatch reserves a builder. A dependent waits for an explicit decision about its deleted prerequisite. In merge settings, choose the default Auto or Manual and set each repo to inherit or override it. Changes apply to pending work. For a manually held publication, use **Merge** on its row.

## First update with a stuck queue

1. On the active Hestia host, inspect the update panel, actual processes and worktrees. Let real writes finish. A stale unheld `working` record can keep the old idle gate closed indefinitely.
2. Run `node apps/talos/backup.mjs --retire-peer` from a separate checkout of the merged revision. This takes a full backup before clearing an obsolete `remote` setting on this host. Hestia will ignore any remembered handover when it next starts. For an installation already running standalone, `node apps/talos/backup.mjs` is sufficient. Set `APP_AI_DATA` if the installation uses a custom data root. The printed directory contains a manifest, the data root, its Git metadata and any externally configured repo, shared and worktree roots. Keep it private.
3. In the old UI use **Take back** if it still shows a handover to the retired device. **Lock for update** lets real work drain. If only a confirmed stale entry remains, **Update now** uses the old updater’s forced-check path. This fast-forwards the deployment checkout independently of the queue. Preserve any local deployment edits before updating.
4. Open `http://localhost:4317/talos/`. `GET /api/talos/plans` reports the running Hestia revision, ownership and inventory. Compare IDs, briefs and branches to the snapshot. Open History for verified legacy items. For a held active batch, inspect the original branch, worktree status and per-item commit. **Recheck merge evidence** re-reads the target. Resume a preserved waiting item deliberately, or propose a replacement in the source thread with the old plan ID and the work to recover. Each dependent requires confirmation of its replacement prerequisite.

For installations that still use two active devices, omit `--retire-peer`. Update the passive device first while the owner retains its lease, then update the owner. The handover requires confirmation from the passive device before the laptop starts building. A paired executor persists its passive state across restarts and heartbeat expiry. Standalone operation requires no peer.


## Launcher and access

For the Atlas laptop runner, include `talos` in the configured `run` list. Talos listens on loopback port 4790. In development run `node scripts/dev.mjs hestia talos` and open port 5790. The embedded route in Hestia uses the same UI and Hestia's existing host and origin checks.

The standalone service follows the private Atlas app convention. For Tailscale Serve, set `TALOS_OWNER_LOGIN` on the service to your tailnet login. Set `TALOS_HESTIA_PUBLIC_URL` to Hestia's reachable URL for source links from another device. `TALOS_HESTIA_URL` selects the local executor and defaults to `http://127.0.0.1:4317`.

## Verify the handoff

Follow the [development cycle](../../docs/architecture/development.md) to trace an individual plan. Newly dispatched builders supply an architecture review at finish. The plan ledger keeps its outcome, index, relevant page, reason and Git head in `architectureReview`. Repeating finish on that commit can reuse the review. A new combined commit needs a fresh review before publication. Builders dispatched before the rollout can complete with their original finish protocol.

Compare the revision in `/api/talos/plans` with the merged Git revision on the active host. In a new Hestia conversation, propose a small implementation in a disposable repo, say **build**, then open its Talos link. Check that the source waits, the builder has its own branch and unrelated held items keep their original IDs. After publication compare Talos's tested SHA with the actual target and check the source conversation for one merge notice.

## Pause or roll back

Create an empty file named `talos-paused` in each Hestia data directory to suspend dispatch and new publication. Let in-flight Git operations finish. Keep the current binaries and ledger to inspect the inventory with both dispatchers inactive. Removing the file on the active owner resumes Talos. The legacy pump is absent from this version.

For a binary rollback, keep Talos paused, stop every active Hestia process and its auto-restart/update service, and take a new backup on the active host. Retain the current data and worktrees. Restore the before-cutover backup to its original absolute paths only after moving the current directories aside. Review every item against the current remote before allowing any old dispatcher to run. To retain new work and avoid replay, keep old queue threads empty and legacy retries disabled until individually reconciled. Start only one reviewed legacy installation with the Talos instances stopped. Never run old and new binaries against the same live data at the same time.
