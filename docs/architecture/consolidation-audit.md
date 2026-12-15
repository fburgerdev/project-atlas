# Atlas consolidation audit

14 December 2026 · [Source reviewed](https://github.com/meet-project-atlas/project-atlas/tree/b2a2656d6db847cacda2ee8975c81a8fa3b4dba9) · Nine apps · Engineering recommendations for review

**Start with one supplier email.** Make the same request work from a scheduled check and from “Hestia, check this email.” Use the result to decide which code can disappear. Keep the existing services, data and inspectors through that comparison. Building a universal agent host first would leave the two most visible failures intact.

| What a person expects | What I found | First change to test |
| --- | --- | --- |
| A clear request becomes work even without a previous wait. | In a [disposable run](#reproduce-the-two-athena-failures), Athena advanced the mail cursor, made zero assessments and created zero tasks. | Assess a new professional request independently of matching a wait. |
| Opening that work lets me start it. | In the same run, waking an action immediately changed its state to `done`. | Link the thread to the open action. Require actual completion evidence to finish it. |
| If Hestia needs a decision, it advises me and learns from my correction. | The clarification export omits the advice shown. Daedalus selects artifact evidence. A fileless correction can fall between them. | Record the original recommendation before the answer, then link the owner’s result. |
| I can tell whether a message went out. | Personal Send records success after Gmail responds. The company adapter records uncertainty before contacting the provider. | Bring both behind Hermes with one delivery record per approved send. |

The [workspace decisions](workspace-contract.md) and [interaction map](interactions.md#how-an-app-gets-work-done) describe the intended experience. The sequence and deletions below are proposals. This audit changes documentation only. It covers the shared code these nine apps use, with no review or retirement decision for Odysseus, Dio, Lyra or Talos.

## Implementation update

The findings below describe the source revision at the top. For current behavior see the [mail journey](interactions.md#an-email-changes-my-work), [decision evidence](../../apps/deadalus/README.md), [workflow](interactions.md#workflow-rules-and-gaps) and [company pilot](company-pilot.md#selecting-the-company-tree).

- Personal Hestia can request the same Athena mail review that runs on a schedule. The [owner tests](../../apps/athena/test/work-mail.test.mjs) exercise delivery, a task with a deadline, replay and user correction. The [Hestia tests](../../apps/hestia/test/gtd-cutover.test.mjs) cover resuming work, advice and digest access.
- The [structured model runner](../../apps/model-provider.mjs) replaces the parallel launcher. The [waiting tests](../../apps/athena/test/waiting.test.mjs) exercise the production owner. The unused Markdown waiting service and vault calendar writer have been removed. Chronos and its integration tests now share the [outbound publisher](../../apps/chronos/lib/outbound.mjs). Only the Markdown importer remains.
- [Personal Gmail recovery](interactions.md#sending-a-message) uses a Hermes module with Hestia’s local transport. The [company adapter](../../apps/hermes/lib/company-delivery.mjs) shares Gmail Sent lookup and checks Outlook delivery headers. Retry needs a fresh review. The [personal Gmail scheduling flow](../../apps/hestia/test/meeting.test.mjs) checks one Chronos booking independently of reply delivery. Distributed mailbox grants remain open. No company rollout is implied.
- [Workspace tools and editable guides](workspace-tools.md) now cover the mail review, shared work and calendar reads and several app judgments. The audit below predates these changes. Hestia also uses the catalog for individual questions, sender batches and calendar filing reads. Its Athena outline shows stored titles directly. Action briefings and check-ins share the editable Hestia guide. Calendar placement uses the same conversation and revision checks for suggestions. [Company tests](../../apps/agora/test/company.test.mjs) exercise separate ports, employee sessions, approval binding and recovery. Proposed guide updates and full revision tracking remain open.

## Why the first email fails

1. **The feed can succeed while the request disappears from consideration.** [Hermes polling](../../apps/athena/lib/hermes-waiting.mjs) selects previously observed person waits. [Assessment](../../apps/athena/lib/evidence.mjs) returns immediately when there are none. Even with a match, its result vocabulary covers delivery, continued waiting and clarification. The separate outgoing request path creates waits.
2. **Echo does not fill the gap.** The [Hermes exporter](../../apps/mnemo/lib/echo-sources/hermes.mjs) puts eligible mail into readable correspondence. Its attributed chat records are WhatsApp. The [renderer](../../apps/mnemo/lib/echo-render.mjs) builds Athena's human evidence index from attributed records. Listing Gmail in [consumer settings](../../apps/echo-consumers.mjs) does not produce attributed Gmail events.
3. **Changing one prompt would still fail.** [Echo instructions](../../apps/athena/lib/echo-client.mjs) require confirmation for incoming actions. The [owner](../../apps/athena/lib/gtd-owner.mjs) also converts a contact's proposed commands into a question if any command does more than resolve a wait. A combined delivery and new request needs two independently validated outcomes. Keep protection against arbitrary instructions from correspondents.
4. **Opening work consumes it.** [Hestia wake](../../apps/hestia/server/nextactions.js) reserves a thread ID, then calls Athena before opening the conversation. The owner’s `act('wake')` transitions the action to done. A retry receipt prevents duplicate execution but cannot repair the wrong transition. This can also leave a project with no active next action.

**Proposed boundary.** Hermes supplies the authorized original and its identity. Athena can record a clear, correctable professional request under the agreed rule. The sender gains no power to create projects, reorder priorities, alter permissions or authorize a reply. Resolve a proven delivery even when the new request needs clarification. Preserve both the live feed and Echo recovery until replay tests cover their different inputs.

## What to keep and change

### Atlas

Keep the [instance installer](../../scripts/instance.mjs), [runner](../../apps/atlas/runner.mjs), device and connection registry, local routes, handover, backup and repair UI. [Atlas](../../apps/atlas/server.mjs) schedules publication every two minutes by default. [Mnemo renders](../../apps/mnemo/lib/echo-run.mjs) and [Atlas publishes](../../apps/atlas/echo-publish.mjs) a complete snapshot. This should work with models offline.

Keep deployment and device decisions here. Let Hestia inspect the last successful publication, consumer progress and owner reachability independently. A green publisher cannot certify a reader. Move workflow prose out of [central layout defaults](../../apps/atlas/layout-data.mjs) into app-owned seeds as each app starts reading the real guide. Preserve the [layout migration](../../apps/atlas/layout-migration.mjs) and existing edits. Avoid a new Atlas service for directing every AI decision.

### Hestia

Keep inbox threads, drafts, approvals, corrections, recovery and links back to current work. [Personal Hestia](../../apps/hestia/server/index.js) hosts the user session, refreshes the tree every minute, [checks questions](../../apps/hestia/server/waitingfor.js) every three minutes and hosts calendar and knowledge checks. Its [app tools](../../apps/hestia/server/apptools.js), [review tools](../../apps/hestia/server/review.js) and [employee tools](../../apps/hestia/company/assistant.mjs) expose different capabilities.

Reuse the review pattern for Athena and contact decisions. [Suggestions](../../apps/hestia/server/suggestions.js) also produce calendar batches, but the specialized review selector only covers clarifications and contacts. Bring calendar assignment, cleanup and improvements into ordinary inbox threads with current evidence, a recommendation, a reason and a way to correct it. Preserve discussion, revision checks, dismissal and one-batch delegation. No review settings page. Remove direct provider delivery after Hermes proves parity.

### Athena

Keep [tree transactions](../../apps/athena/lib/tree.mjs), state validation, observation times, owner receipts, graph and [check history](../../apps/athena/lib/dashboard.mjs). The [three-minute default check](../../apps/athena/server.mjs) runs Echo and Hermes checks. Manual dashboard refresh and a Hestia conversation are different entry points. Hestia can inspect and answer a question today. It needs a way to request the same evidence review on demand.

Use one assessment for both entry points. Keep the two input readers with their own cursors. Put judgment about waits and follow-ups in the editable tree guide. Keep structural rules for allowed parents, transitions and revisions in code. Fix wake separately so opening, setting aside and resuming preserve one action. Defer replacing the GTD tree format or expanding other workflows.

### Hermes

Keep account connections, [correspondence](../../apps/hermes/lib/correspondence.mjs), message evidence, contact indexes, privacy checks and the conversation explorer. The [server](../../apps/hermes/server.mjs) has a five-minute default mail cycle and ten-minute Echo corrections. [Classification](../../apps/hermes/lib/ai.mjs), [contact correction](../../apps/hermes/lib/contacts.mjs) and [Hestia reply preparation](../../apps/hestia/server/handoff.js) are separate decisions. A useful message need not merit a reply.

Return a stable source reference scoped to workspace, account, conversation and original message. Carry version separately. Give Athena scoped evidence and Hestia a professional digest that can be refreshed on demand. Preserve silent personal context and the narrow matching-wait check. Exclude archived chats and authentication codes from this new path. Check an explicit work exception for one message without reclassifying the entire relationship.

### Chronos

Keep [private and independent dates](../../apps/chronos/lib/owned-store.mjs), [routing to Athena](../../apps/chronos/lib/owners.mjs), recurrence, the calendar view and [outbound publication](../../apps/chronos/lib/outbound.mjs). The [installed server](../../apps/chronos/server.mjs) refreshes about every three minutes. The five-minute `chronos` consumer in [Hestia](../../apps/hestia/server/index.js) discovers the service, drains queued changes and refreshes event threads. It does not import Google or consume an Echo diff.

Keep those responsibilities distinct. Move ambiguous assignments through the Hestia review tools. Preserve tentative events, exclude waits and chases from publication, and keep [assigned employee dates](../../apps/chronos/lib/employee-calendar.mjs) local to their permitted view. The [server](../../apps/chronos/test/server.test.mjs), [source](../../apps/chronos/test/sources.test.mjs) and [Hestia](../../apps/hestia/test/chronos.test.mjs) tests now exercise these paths.

### Mnemo

Keep portable Markdown, the Echo folder map, [search](../../apps/mnemo/server.mjs), reading instructions, filing receipts and update history. The [hourly scheduler](../../apps/mnemo/lib/knowledge.mjs) runs inside Hestia and requests the same [extraction](../../apps/hestia/server/extract.js) as Update Brain. [Knowledge input](../../apps/mnemo/lib/knowledge-echo.mjs) selects workflow and calendar context, approved contacts and clarification answers. Ordinary conversations have separate per-thread progress. The consumer list overstates what a review actually reads.

Expose the last successful filing, held batch, outstanding input and next recovery action to Hestia. Keep the writer lock and [commit verification](../../apps/hestia/server/filingreceipt.js). Never advance knowledge progress on enqueue. Metabolize a changed decision and its reasons into current knowledge. Ask before activating an inferred personal lesson. Keep [employee review](../../apps/mnemo/lib/company-review.mjs) scoped while testing exclusion across later turns.

### Daedalus

Keep [versioned examples](../../apps/deadalus/evidence.mjs), original and final drafts, intermediate revisions and manual edits. The [15-minute reader](../../apps/deadalus/server.mjs) selects artifacts and user records marked as belonging to artifact threads. It attaches thread feedback to each artifact and derives a pool for closed threads. A correction about one draft can therefore be hard to attribute in a batch.

Add evidence for decisions without files. [Hestia export](../../apps/hestia/server/echo.js) deliberately skips clarification transcripts and emits the question and answer. Preserve that privacy boundary. Add a scoped record of the recommendation shown, linked to the correct decision or artifact. Display sample counts, propose an improvement round in the inbox and show the diff after an approved round. Keep Daedalus available for inspecting examples. Never infer that cancelling a proposed send means the writing was poor.

### Agora

Keep [identity, inherited roles, exceptions and channel grants](../../apps/agora/access.mjs). [Agora](../../apps/agora/company.mjs) also hosts the separate HTTPS employee Hestia pilot and triggers review every two minutes. Its [workspace](../../apps/hestia/company/workspace.mjs) previews actions and rechecks them on confirmation. The [source adapter](../../apps/hestia/company/sources.mjs) filters selected knowledge files, tasks and mail. It names the `oater` tree directly. This limits reuse for another organization.

Keep one instance per company with separate employee conversations. Share authorized operations gradually. Keep personal Hestia's privileged host integrations outside the employee interface. Configure the company tree once and check that reads, changes, delegations and permissions resolve the same tree. Test access to derived text, caches and search results after revocation. Filtering a path and stripping links alone cannot prove that a summary contains only permitted facts. Keep the directory inspector and make the role graph and effective access inspectable. Defer general rollout until the [pilot checks](integration-review.md#company-pilot) pass on the target deployment.

### Ktesios

Keep the explorer, primary folder, [catalogue](../../apps/ktesios/catalogue.mjs), [replication and archive checks](../../apps/ktesios/copies.mjs). The [server](../../apps/ktesios/server.mjs) scans about every 30 seconds. [Filing](../../apps/ktesios/filing.mjs) reviews Echo attachments every ten minutes by default, persists decisions and retries transfers separately. It verifies a stored revision before telling the source to clean up temporary bytes. Company document filing uses a direct upload.

Use one durable file identity across Hestia, Hermes and Echo. Distinguish temporary transfer cleanup from deciding a working document is obsolete. Wait indefinitely for a cleanup answer, verify the configured archive or wait for it, and use recoverable trash when none exists. The [store](../../apps/ktesios/store.mjs) retains versions. Before trimming historical copies to meet the single-current-file goal, prove that receipts, approved attachments and restore still resolve the exact bytes promised. Defer media expansion.

## Consolidate in place

### One way to review work

Start with the existing [MCP tool definitions](../../apps/hestia/server/mcptools.js) and owner handlers. Give Hestia and the scheduled job access to the same underlying operation. An in-process caller can invoke the handler directly. Preserve the owner checks at the point of use. No new central dispatcher is necessary for this experiment.

| Operation needed | Reuse today | Missing behavior |
| --- | --- | --- |
| Inspect the message | [Hermes evidence](../../apps/hermes/lib/evidence.mjs) and the [feed](../../apps/hermes/docs/inbox-feed.md) | Recheck account, grant and original revision from either caller. Treat a withheld inbox as unavailable. |
| Review the commitment | [Athena owner](../../apps/athena/lib/gtd-owner.mjs) and [Hermes reader](../../apps/athena/lib/hermes-waiting.mjs) | Accept one scoped source reference. Check for both delivery and new work. Return evidence, applied effects, pending choice or failure. |
| Discuss and decide | [Review MCP](../../apps/hestia/server/review.js) already supplies `athena_question` and `answer_athena`. [Question repair](../../apps/athena/lib/questions.mjs) suppresses conversational fragments. | Link the current subject, proposed change, evidence, uncertainty, recommendation and reason to one revision. If the subject is missing, re-read it or report no change. Never ask the user to reconstruct a stray sentence. |
| Record the result | [Clarifications](../../apps/hestia/server/clarifications.js), [dismissals](../../apps/hestia/server/dismissals.js), owner receipts and Echo | Tell apart proposed, answered, applied, superseded, failed and unanswered. Reconcile after restart before replaying. |

Use the same catalog with the same authority. Check instance, actor, resource, current access and approval on each call. A timer may inspect and perform already authorized maintenance. It cannot inherit an administrator's shell, channel access or prior Send click. The pilot's `echo_find`, `echo_read`, `mail_read`, `working_file`, `propose` and optional calculation tools already demonstrate a restricted selection. Keep the employee boundary even when handlers converge.

### One editable source of judgment

[Layout planning](../../apps/atlas/layout-data.mjs) seeds missing guides, and [Echo](../../apps/mnemo/lib/echo-layout.mjs) can publish them. Publication alone does not establish that the model used them. Athena loads a tree guide alongside bundled types, then supplies a fixed GTD prompt. Direct mail assessment uses a separate task string. Hermes corrections, Ktesios filing and Daedalus pooling also embed judgment in code.

1. Separate provider invocation from [Athena evidence](../../apps/athena/lib/evidence.mjs). Hermes contacts, Ktesios and Daedalus import its `codex` function. It partly duplicates [the shared provider](../../apps/model-provider.mjs). Today equality with the literal task string selects the compact row mapping, schema and decoder. Pass those explicitly **before editing any prompt**. Test both providers, missing or duplicate rows, cancellation, model selection and timeouts.
2. Seed app defaults once. Read the current workspace guide on each review, including the selected tree guide. Load company instructions before the person's workflow preferences where applicable. Keep approved artifact guidance identifiable. Record which revisions informed the recommendation. Propose default improvements in the inbox and preserve edits across upgrades and handovers.
3. Move only judgment, such as what counts as adequate delivery or when to follow up. Retain identity, access, allowed transitions, output validation, source eligibility, locks and replay protection in code. If a required guide is unreadable, pause that judgment and surface the cause. Deterministic work can continue.

### Learn from a decision without replaying it

> The supplier sent a draft. You were waiting for a signed copy. I recommend keeping the wait open because the signature is missing. Keep waiting for the signed copy?

Save the exact recommendation and reason the user saw, its subject, source revision and applicable instructions before accepting the answer. Link the person's response, optional reason, eventual owner result and later correction. Scope the record like its source. Carry only the permitted fields into the [Echo renderer](../../apps/mnemo/lib/echo-render.mjs) and authorized readers. Never let the assistant's advice enter Athena's human instruction stream.

- “The draft is enough this time” resolves this wait if confirmed. Mnemo can keep the relevant fact. Daedalus gets one correction about delivery criteria. The standing rule stays intact.
- “Accept drafts for this project going forward” also changes the relevant editable instruction within the person's authority. Show where that change was recorded.
- “What do you mean?” requests context. Dismissal, silence and an unavailable owner imply no decision. Changed evidence invalidates an old approval.

Count distinct proposals with answers, corrections, unresolved outcomes and unanswered proposals separately. Compare similar kinds of work under the same instruction version. A retry or several artifacts in one thread must not multiply a single choice. Keep the examples behind the counts.

## Removal list

These are candidates after verification. Repository references cannot rule out external clients. Preserve data readers needed to recover an older checkout.

| Candidate | Evidence and replacement | Checks before removal |
| --- | --- | --- |
| [Hestia vault calendar writer](https://github.com/meet-project-atlas/project-atlas/blob/2ff210361130a1f5b116d45e44a197c3c1b4262e/apps/hestia/server/calendarwriter.js) | No in-repo caller found for this exported writer. The original Hestia test injected its own writer. | Check external launch scripts and packages, then remove the unused module. Keep Chronos mutation and migration tests. |
| [Legacy Markdown wait service](https://github.com/meet-project-atlas/project-atlas/blob/2ff210361130a1f5b116d45e44a197c3c1b4262e/apps/athena/lib/waiting.mjs) | [Wait tests](../../apps/athena/test/waiting.test.mjs) and [Hermes grant tests](../../apps/hermes/test/gmail-access.test.mjs) import it. [Production](../../apps/athena/server.mjs) wires `hermesWaiting` and `gtdOwner`. | Port grant loss, baseline, restart, duplicate and answer cases to the live reader. Retain any required import of existing state. Remove the old service and superseded fixtures. |
| Removed [injected calendar engine](https://github.com/meet-project-atlas/project-atlas/blob/8e4641b/apps/chronos/lib/service.mjs) | [Server](../../apps/chronos/test/server.test.mjs), [source](../../apps/chronos/test/sources.test.mjs) and Hestia fixtures previously exercised a second sync engine. | Port still-relevant assertions to the [installed path](../../apps/chronos/test/outbound.test.mjs). Preserve shared mutation helpers and backups. Verify zero Google event reads. Then remove the branch and only the methods proven unused. |
| Parallel Codex launch in Athena | Three other apps depend on it. Prompt changes can accidentally remove response validation. | Move structured invocation first, compare decoded results on saved synthetic cases, switch all callers, then delete the duplicate launch code. |
| Personal Hestia Gmail transport | [Send](../../apps/hestia/server/index.js) calls [Google](../../apps/hestia/server/google.js) directly. [Company delivery](../../apps/hermes/lib/company-delivery.mjs) records uncertainty but handles simpler mail and keys receipts by content. Identical intentional sends can collide. | Move draft replacement, reply threading, recipients, exact attachment versions and sent-state checks behind Hermes. Use an operation ID plus a payload check. Distinguish a retry from a new approved identical send. Delete direct delivery only after parity. |

**Keep through consolidation** the local proxies, service boundaries, human inspectors, permission checks, per-source cursors, migration readers, history and recovery records. A shared UI or tool list does not make these redundant. Avoid a new queue, a peer Echo hierarchy or a universal workflow language until a concrete second use requires it.

## Build order and release checks

Each step should be independently reversible. Steps 1 and 2 can proceed independently once the baseline is recorded. Do not wait for shared AI infrastructure to repair action state.

| Step | Scope | Demonstration required before moving on |
| --- | --- | --- |
| 0. Capture failures | Convert the probe below into owner tests. Extend [project journey](../../apps/hestia/test/project-journey.test.mjs), [Hermes grant](../../apps/hermes/test/gmail-access.test.mjs) and [Echo ingestion](../../apps/athena/test/echo-ingestion.test.mjs) fixtures. | An empty tree, an existing wait, a partial delivery and a revoked mailbox are distinguishable. Capture existing receipts and cursors. |
| 1. Keep work open | Hestia and Athena wake, defer and resume. | Open, interrupt before creating the thread, restart, resume twice and finish once. One action and one thread remain linked. The project stays active until completion. Never reopen historical actions solely because they once had a wake receipt. |
| 2. Compare both reviews | Hermes, Athena and Hestia. Decouple schema selection, load one guide and run the same review from both triggers in disposable workspaces. | Change a project’s delivery rule once. Both triggers see it and explain the same proposed effects. Revoke the grant between lookup and application. Neither route may continue. Verify the [personal chat boundary](../../apps/athena/test/chat-review.test.mjs). |
| 3. Apply and learn | Enable one owner write path. Link Hestia decisions, Mnemo facts and Daedalus evidence. | Deliver the document plus a Friday request, with and without a prior wait. Run both orders of manual and scheduled checks, drop one response and replay after handover. Expect one task, one digest entry, the matching wait resolved once if present and no unnecessary question. Correct Friday to Monday and replay. Monday survives. A partial delivery yields one advised inbox question. An answer without a file counts once. |
| 4. Generalize only proven pieces | Start with contact review, then calendar assignment. Consolidate delivery before combining booking and sending. Move old fixture tests and make deletions in separate changes. | Demonstrate a revised batch, a refusal, a stale approval and a lost send response. Verify provider status first. Ask before risking a duplicate. If booking succeeded and delivery is unknown, show both states and never rebook on retry. |
| 5. Apply the same checks to company work | From step 2 onward, use synthetic employees on every new operation. Expand the pilot only after all checks pass. | On separate instance ports, use two devices for one employee plus a second employee. Revoke access mid-thread, disconnect Agora and restore it. Check search, tools, cached summaries, evidence, notifications and files. No cross-instance access, private thread sharing or personal-server fallback. |

**Stop and recover.** Stop rollout for duplicate work, lost corrections, unauthorized reads, unknown sends retried automatically or a checkpoint beyond unfinished input. Compare against fixtures or a read-only assessment first. Keep one writer active. Revert the affected change, preserve pending work and receipts, and reconcile by source ID before resuming. For format changes, verify a Git restore in a separate directory and check external files separately. Git cannot undo a send or recreate device-only bytes.

## Verification

On Linux with Node 24.22.3, the nine app commands reported **847 passed, 3 skipped, 0 failed** across the Node test summaries. The skips cover one Windows registry case and two browser launch cases. The separate ownership suite passed all seven tests. These are repository checks with simulated providers and disposable data. They establish neither live Hub behavior nor real mailbox access, model judgment, production isolation or employee readiness.

Run from the repository root with the test dependencies, including `age` and Linux bubblewrap, available.

```sh
for app in agora athena atlas chronos deadalus hermes hestia ktesios mnemo; do
  node scripts/impact.mjs "$app" --json
done
node --test apps/ownership.test.mjs
ATLAS_TEST_BWRAP=1 node scripts/test-all.mjs agora athena atlas chronos deadalus hermes hestia ktesios mnemo
```

The [impact index](../../scripts/impact.mjs) extracts ownership from the first sentence in the architecture table. Its Echo section comes from configuration. Confirm the real consumer, scheduler and production constructor before using either to remove a dependency.

### Reproduce the two Athena failures

Run this JavaScript from the root with `node --input-type=module` on standard input. The first round establishes a baseline. The next supplies a new Gmail feed item with no open waits. The fake reader fails if asked for an original and the model fails if invoked. The second check adds an action independently and invokes the same owner operation as Hestia. This isolates owner behavior from provider quality and UI timing.

```js
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {treeStore} from './apps/athena/lib/tree.mjs';
import {gtdOwner} from './apps/athena/lib/gtd-owner.mjs';
import {hermesWaiting} from './apps/athena/lib/hermes-waiting.mjs';

const dir=mkdtempSync(join(tmpdir(),'atlas-audit-'));
try {
  const trees=treeStore(dir);
  const read=()=>trees.read('gtd');
  let now=10, calls=0;
  const item={source:'mail',provider:'gmail',account:'demo',id:'m1',date:15,
    subject:'Please review the contract by Friday',category:'reply',conversationId:'conv',messageIds:['msg']};
  const pollHermes=hermesWaiting({trees,endpoint:'https://fixture.invalid',now:()=>now,
    model:async()=>{ calls++; throw Error('Unexpected assessment'); },
    fetcher:async url=>{
      if(url.pathname==='/api/mail/waiting') return Response.json([]);
      if(url.pathname!=='/api/mail/changes') throw Error('Unexpected evidence read');
      const changes=now===10?[]:[{type:'added',item,changedAt:20}];
      return Response.json({changes,fetchedAt:now,gmailFetchedAt:now,
        gmailRead:{allowed:true,account:'demo'}});
    }});
  const owner=gtdOwner({trees,pollHermes,boundary:async()=>'base',
    importGraph:async()=>({nodes:[]}),changes:async cursor=>({cursor,records:[]})});
  await owner.round();
  now=20;
  await owner.round();
  console.log('After mail',read().hermes.gmail.demo,calls,read().nodes.length,owner.work().requests.length);
  trees.apply('gtd',{op:'add',type:'next-action',title:'Review contract',revision:read().revision});
  const id=read().nodes[0].id;
  owner.act('wake',{id,threadId:'t1'});
  console.log('After wake',read().nodes.find(n=>n.id===id).state);
} finally {
  rmSync(dir,{recursive:true,force:true});
}
```

Observed at the reviewed revision, in order of Gmail cursor, model calls, nodes and questions, followed by action state.

```text
After mail 20 0 0 0
After wake done
```

These are observations of the defect. For the regression tests, supply an authorized original and a deterministic assessment, require a recorded task and assert that wake keeps the task unfinished.
