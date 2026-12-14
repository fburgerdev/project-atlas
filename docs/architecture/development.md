# Planning in Hestia and implementing in Codex

Ask for an implementation plan in an ordinary Hestia thread. Hestia reads the target repository's architecture index, relevant source and callers through [read-only repo inspection](../../apps/hestia/server/buildqueue.js). The inspector reads the remote default branch using a separate bare Git cache. It never needs a Talos builder, the build owner or a lease on the implementation checkout.

Hestia writes a change-named .md file to the thread's artifacts and revises that same file after feedback. The [thread instructions](../../apps/hestia/prompts/thread.md) tell it to address a fresh Codex session directly. The file names the repository and includes the problem, decisions, verified entry points, scope, acceptance criteria and targeted tests. Open the artifact, choose the latest version and use **Copy**. Paste the Markdown into a fresh Codex session for that repository. Earlier revisions remain available from the viewer.

For an explicit request to implement in Hestia, use an ordinary [thread branch](../../apps/hestia/docs/repos.md). Planning alone uses read-only inspection. Interrupted edits stay on the branch until coding resumes. Talos has no execution role.

## Check the impact of a change

Run from the repo root with Node 22 or later. No app needs to be running.

```sh
npm run impact -- athena
node scripts/impact.mjs apps/hestia/server/gtd.js --json
node scripts/impact.mjs --json
```

The [indexer](../../scripts/impact.mjs) combines the following sources at the current checkout.

- **Ownership** comes from each manifest and the [architecture index](README.md). Check the linked vision before deciding what behavior to change.
- **Operations** come from [inspector catalogs](utility-inspectors.md). Each declaration keeps its catalog and operation ID. A caller and a handler can describe the same request separately. Compare the implementation on both sides. Legacy entries can describe retired operations.
- **Echo** shows [configured sources and default intervals](../../apps/echo-consumers.mjs). An app can filter evidence further or use a different local interval. Check the owner’s latest successful review.
- **Journeys** use headings, app names and linked files in the [interaction map](interactions.md). They include intentions and gaps. A specific file puts sections linking to it first. Shared paths return the workspace view.

Use this as a starting point for code search. Some local tools, file transfers and service calls have no inspector yet. The [integration review](integration-review.md) lists the highest priority gaps. Keep the mapping current by linking handlers, callers and tests from the relevant interaction and updating changed catalog entries. [Ownership tests](../../apps/ownership.test.mjs) exercise the index in CI.

## Working in parallel

For company features, start with [access and ownership](company-workspace.md) and [employee workflows](employee-hestia.md). Check [deferred choices](employee-hestia.md#deferred-collaboration-decisions) before fixing a schema or making policy. Verify the [pilot scenarios](integration-review.md#company-pilot) affected by your change. A personal-mode test cannot establish employee isolation.

You can also start directly in Codex. The common reference for all sessions is the repository on main. A plan captures the context when it was written. Check what has landed since then.

1. **Start with the decision.** Read the [workspace vision](../vision.md), the affected app visions in the [index](README.md) and the relevant [interaction](interactions.md). Record an explicit change of direction on main as soon as it is decided. Keep unresolved proposals separate. If the copied plan and main disagree, check which decision superseded the other. Ask about any remaining product conflict before implementing that part.
2. **Trace the change.** Identify the owner of the record, its writers and readers, and what happens on replay or failure. Check the actual handlers, callers, background jobs and tests. Include changes to shared files and stored data as well as HTTP calls. For a shared component, check its consumers in [lib-ui](../../packages/lib-ui/README.md) and the apps.
3. **Choose independent work.** Use a separate branch and checkout per concurrent session. If two changes rely on the same field or behavior, agree on an example that both can test. Land a compatible producer change before a consumer requires it. Preserve support for existing consumers during rollout. Work without that dependency can proceed independently.
4. **Verify and publish.** Update the relevant interaction alongside the code, including remaining gaps. Run the affected tests on both sides. Refresh main before merging, review intervening changes even if Git reports no conflict and retest the combined result. Merge the tested change to main, verify it reached GitHub and report any behavior that still requires a live check.

### Example of an overlap

One chat adds review tasks from [incoming email](interactions.md#an-email-changes-my-work). Another adds the Hestia digest. Agree how Athena identifies a resolved wait and the related task so replaying the delivery produces one task and one digest entry. Until that evidence is available Hestia cannot claim the task was created. A third chat working on tab layout can proceed independently.

### What to leave for the next chat

Keep the durable information with the affected app and interaction. A short change description can answer these questions.

- What should the user experience, and what still falls short?
- Which app owns the change, who depends on it and what must remain compatible?
- Which test demonstrates the behavior, including the relevant failure or retry?
- Which decisions are still open?

There is no shared scheduler for separate Codex sessions. These checks reduce surprises when branches meet. [Talos’s possible future role](../../apps/talos/VISION.md) does not change this workflow.

## Talos archive

Talos is retired by default. Its [dashboard](../../apps/talos/README.md) and Hestia's plan inventory remain available for inspection. Use the source and builder conversation links to find prior proposals, approved text, activity and branch references. Existing Git branches and worktrees stay on the devices or remotes where they were created. Source conversations can continue planning in Hestia while their historical plan records remain available.

The [execution fence](../../apps/hestia/server/buildguard.js) covers builders and their stack workers. The [Hestia API](../../apps/hestia/server/index.js) and [standalone Talos proxy](../../apps/talos/server.mjs) reject old write requests. Hestia skips dispatch and Talos ownership transfer, including on restart and device handover. Update both Hestia devices before relying on retirement. An older process that already owns builds still runs its own scheduler.

To deliberately restore legacy execution, set `TALOS_LEGACY_EXECUTION=1` on Hestia and on any standalone Talos server that should forward writes. Use the same setting on both Hestia devices and restart them. Review the saved inventory and ownership first because the legacy scheduler can pick up existing work. Unset the variable and restart to return to the manual workflow.
