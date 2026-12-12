# Planning in Hestia and implementing in Codex

Ask for an implementation plan in an ordinary Hestia thread. Hestia reads the target repository's architecture index, relevant source and callers through [read-only repo inspection](../../apps/hestia/server/buildqueue.js). The inspector reads the remote default branch using a separate bare Git cache. It never needs a Talos builder, the build owner or a lease on the implementation checkout.

Hestia writes a change-named .md file to the thread's artifacts and revises that same file after feedback. The [thread instructions](../../apps/hestia/prompts/thread.md) tell it to address a fresh Codex session directly. The file names the repository and includes the problem, decisions, verified entry points, scope, acceptance criteria and targeted tests. Open the artifact, choose the latest version and use **Copy**. Paste the Markdown into a fresh Codex session for that repository. Earlier revisions remain available from the viewer.

## Talos archive

Talos is retired by default. Its [dashboard](../../apps/talos/README.md) and Hestia's plan inventory remain available for inspection. Use the source and builder conversation links to find prior proposals, approved text, activity and branch references. Existing Git branches and worktrees stay on the devices or remotes where they were created. Source conversations can continue planning in Hestia while their historical plan records remain available.

The [execution fence](../../apps/hestia/server/buildguard.js) covers builders and their stack workers. The [Hestia API](../../apps/hestia/server/index.js) and [standalone Talos proxy](../../apps/talos/server.mjs) reject old write requests. Hestia skips dispatch and Talos ownership transfer, including on restart and device handover. Update both Hestia devices before relying on retirement. An older process that already owns builds still runs its own scheduler.

To deliberately restore legacy execution, set `TALOS_LEGACY_EXECUTION=1` on Hestia and on any standalone Talos server that should forward writes. Use the same setting on both Hestia devices and restart them. Review the saved inventory and ownership first because the legacy scheduler can pick up existing work. Unset the variable and restart to return to the manual workflow.
