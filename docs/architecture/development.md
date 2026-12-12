# From a proposal to a published commit

The [Talos dashboard and recovery guide](../../apps/talos/README.md) describes the operator controls. The standalone service proxies requests. Hestia on the active build owner runs the scheduler and publisher.

## Proposal and approval

The Hestia source thread reads the target's architecture index and relevant pages on its default branch, checks source for gaps and lists active plans. Its [planning instructions](../../apps/hestia/prompts/thread.md) use the [read-only repo inspector](../../apps/hestia/server/buildqueue.js). In [propose and approve](../../apps/hestia/server/talos.js), Hestia saves the displayed Markdown in the conversation and the draft on the source thread. Florian's **build** approves that version. [Plan ordering](../../apps/talos/plans.mjs) persists the approved text, dependencies, order reason and source ID. If approval seems lost, compare the source thread's draft and latest plan ID with the inventory.

## Dispatch

Ordinary Hestia conversations on either provider can call `implement_markdown` after Florian asks to implement a document. The [executor](../../apps/hestia/server/talos.js) snapshots its text or the selected thread artifact revision into the approved ledger row. Its handoff key identifies repeat delivery. Source routing follows the source's outstanding plans. Hestia chat stays available under Working, while decisions and the final outcome surface in Inbox.

The [dashboard](../../apps/talos/public/app.js) also lists unsubmitted conversation drafts. Deleting queued work and reserving its builder use synchronous ledger transactions. A deleted prerequisite remains in its dependents' lists until Florian waives it. The source and dependent conversations are reconciled after deletion.

For an approved plan with no builder, open its Talos card or request `GET /api/talos/plans` on Hestia. Locate the ID in `talos/plans.json` under Hestia's data directory. A queued row's `dependencies` and the inventory's `waiting` identify unfinished predecessors. A replaced prerequisite needs confirmation. If the row is eligible, check the device owner and pause file in the [build guard](../../apps/hestia/server/buildguard.js).

Hestia's [pump and advance](../../apps/hestia/server/talos.js) allocate a builder ID, persist “Starting builder”, create its hidden thread and deliver the approved Markdown. Inspect the row's `builder` and `dispatched` fields and the builder conversation's dispatch message if startup stopped midway.

## Decisions and integration

The accountable builder uses `build_progress` to record a decision or obstacle with evidence in plan activity. The executor's `deliverOutcomes` wakes the source thread with a receipt. Florian's answer goes through `action`, which persists a pending reply. The pump sends it back to the same builder with a stable message ID. For a stalled reply compare the ledger's reply with that builder's messages and running state.

The builder opens its assigned worktree. [Stack management](../../apps/hestia/server/stack.js) tracks workers and their stack branch. After integration the builder tests the combined change and reviews the target's architecture guide. It commits affected pages or explains why the guide remains accurate. [finish](../../apps/hestia/server/talos.js) checks worker state, stack ancestry and the clean committed head, records the architecture review against that head and sets the builder's publication head. For a refused finish inspect outstanding workers, Git status and the recorded SHA.

The assigned builder calls `integrate_stack` with a clean worktree after its workers finish. The [executor](../../apps/hestia/server/talos.js) serializes integration with publication to the stack branch, fetches its tip and merges it into the local builder branch. The action returns the stack tip and resulting HEAD. A conflict aborts the merge and reports the affected paths. Repeating the action with the same tip preserves HEAD. The builder tests and reviews the integrated commit before calling `finish_plan`.

## Checks and publication

Talos [merge settings](../../apps/hestia/server/talos-policy.js) live in `talos/merge-policy.json` on the executor. The default is Auto, with per-repository overrides. A held plan's Merge action uses the same reviewed publisher as automatic publication. A final policy check in [repository publication](../../apps/hestia/server/repos.js) applies policy changes during CI.

The [publisher](../../apps/hestia/server/ship.js) acquires the repo, brings the branch up to date and checks the combined commit. A changed reviewed head needs another builder review. Inspect builder holds, retry times and plan activity for a clash, failed tests, outstanding CI or a manual merge gate. The publisher records candidate evidence before the checked merge. The executor verifies target ancestry through the [merge witness](../../apps/hestia/server/talos-migration.js), records the verified commit and wakes the source thread. If the branch reached the target but the plan still shows building, compare the candidate head, target history and verification attempts before retrying.
