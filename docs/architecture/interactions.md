# How the apps work together

The [vision](../vision.md) describes the experience. This map follows interactions through their producers, owners and consumers. It covers part of the [app inventory](README.md). Use the [inspector catalogs](utility-inspectors.md) for individual operations.

Read the [workspace contract](workspace-contract.md) for the rules shared by these journeys, including how to recover a [missed project instruction](workspace-contract.md#a-project-request-during-an-outage) and how to [inspect and reverse changes](workspace-contract.md#inspecting-and-reversing-changes).

## Updating Hestia during active work

The [Atlas runner](../../apps/atlas/runner.mjs) checks GitHub every ten minutes and inspects the incoming version before changing the checkout. If Hestia or Atlas needs to restart, [Hestia](../../apps/hestia/server/managed-update.js) shows the pending version and stays available until idle. Lock for update queues new work. Unlock releases it. Update now can interrupt active turns only for the version shown and that deployment attempt. A transfer still waits for clean shutdown. The [deployment test](../../apps/atlas/test/hestia-update.test.mjs) covers both restart paths, a changed version, and unrelated changes.

[Upload tests](../../apps/ownership.test.mjs) verify their disposable data and attachment roots before creating messages. Automatic recovery, extraction and Echo skip the exact legacy upload sample unless a real follow-up arrives. The [brain update](../../apps/hestia/prompts/extract.md) skips missing attachments and treats private upload summaries as context only. Independent filing continues. [Attachment tests](../../apps/hestia/test/mailfiles.test.mjs) cover missing originals and available mail files.

## A calendar event belongs to a cause

Athena owns causes under the 40,000 ft horizon. Chronos and Hestia offer each current cause by its Athena ID alongside area and project destinations. Choosing a cause attaches the event directly to it. Athena initializes the agreed causes once on startup. Atlas exports the original horizon prose together with cause visions in Vision.md and priority order in Purpose.md at the next workspace checkpoint.

## An email changes my work

**Intended experience.** A supplier delivers a document and asks for a review by Friday. Hermes supplies the evidence. Athena resolves the matching wait and creates a correctable review task due Friday. A clear request is enough to create the task even without a prior wait. When no decision is needed, the change is visible in history and in the professional digest without an interruption. A question card is appropriate when a decision is needed.

**Current behavior.** Consider a supplier sending a document that someone is already waiting for.

| Step | What crosses the boundary | Where a change matters |
| --- | --- | --- |
| Hermes publishes a message | Athena reads `GET /api/mail/changes` and uses `GET /api/mail/evidence` to retrieve the exact published messages for an assessment. Scoped Gmail requires the account grant and has its own cursor. | Check the [Hermes feed](../../apps/hermes/docs/inbox-feed.md), [Athena reader](../../apps/athena/lib/hermes-waiting.mjs) and [Hestia mail integration](../../apps/hermes/docs/hestia-via-hermes.md) before changing message identity or authorization. |
| Athena assesses delivery | A clear match can resolve an existing person wait. Uncertain evidence can produce a question tied to the row. Athena owns both the tree mutation and the outstanding question. | Check [evidence selection](../../apps/athena/lib/evidence.mjs) and [tree updates](../../apps/athena/lib/hermes-waiting.mjs). Chronos also uses active waits for follow-up dates in its [calendar service](../../apps/chronos/lib/service.mjs). |
| The user asks for multiple emails | Hestia [plans one draft per send](../../apps/hestia/server/mail-plan.js) and asks for missing files once. Each Gmail send needs a separate user confirmation. Only the last confirmed send closes a ready batch. | Check the [mail handler](../../apps/hestia/server/index.js), [batch tests](../../apps/hestia/test/mail-plan.test.mjs) and [send flow](../../apps/hestia/test/app.test.mjs). |
| Hestia presents a question | Hestia reads Athena’s `GET /api/waiting/work` and matches conversations by source and question ID. If Athena is unavailable, an existing question survives. | Check the [client](../../apps/hestia/server/athena.js) and [card reconciliation](../../apps/hestia/server/clarifications.js). A reply thread opened from Hermes is a separate interaction. |
| The user dismisses a question | The user can close or delete it without answering. A [receipt](../../apps/hestia/server/dismissals.js) prevents polling from recreating a deleted question or the same outstanding items in a review batch. An unanswered question’s deletion reaches Athena on its normal Echo update without the chat contents. | Verify [offline deletion and Echo replay](../../apps/hestia/test/project-journey.test.mjs), [revised questions](../../apps/hestia/test/clarifications.test.mjs) and [account isolation](../../apps/hestia/test/suggestions.test.mjs). |
| The user answers | Hestia exports the attributed answer with its question ID. Atlas publishes Echo. Athena reads the revision diff and associates the answer with its own pending question. | Check [Hestia export](../../apps/hestia/docs/athena-gtd.md), [Atlas publication](../../apps/atlas/echo-publish.mjs) and [Athena reconciliation](../../apps/athena/lib/gtd-owner.mjs). Scoped Gmail evidence stays on the authorized Hermes path. |

**What qualifies for automatic action creation**

- After the first feed baseline, [Athena](../../apps/athena/lib/mail-request.mjs) checks new, positively classified professional Gmail and Outlook originals for explicit requests even if there are no waits. The model must cite an exact passage from the current body. Delivery and the request have separate outcomes in one revision. A clear request becomes a next action, optionally with a deadline. Without an explicit project label a follow-up can inherit the common parent of resolved waits. An ambiguous request goes to the Hestia inbox. Credentials, personal correspondence and uncertain classifications are excluded from new task creation.
- Ask personal Hestia to check work mail. Its [review_work_mail tool](../../apps/hestia/server/apptools.js) joins the scheduled Athena check. [Hestia](../../apps/hestia/server/hermes.js) obtains up to 30 recent professional items from Hermes with its own access, then matches them to tasks by original message identity. A revoked Gmail grant withholds that account. The digest shows resolved waits, the linked action and current deadline. Use the Athena inspector for the full history of wait resolutions.
- [Replay tests](../../apps/athena/test/work-mail.test.mjs) cover an empty tree, delivery with a follow-up, a corrected deadline and a lost grant. A replay or a revised summary cannot undo a correction. The first baseline does not backfill old mail. An unavailable original stops progress for that source until retry.
- The [Echo path](../../apps/athena/lib/echo-client.mjs) keeps its separate contact restrictions. The narrow request rule operates on the original at Hermes. An email cannot authorize arbitrary tree commands, [project creation](#maintaining-a-workflow-through-hestia) or [sending a reply](#communication-through-hestia). A deadline alone never reserves [calendar time](#keeping-the-calendar-current).
- The [Athena dashboard](../../apps/athena/lib/dashboard.mjs) now names up to three examples per observed change and keeps the last successful checks. Use the inspector for an individual decision. A snapshot comparison can miss intermediate changes.

**Acceptance example for the intended behavior.** Process the supplier’s email twice. Expect one resolved wait, one review task with the Friday deadline, a digest entry describing both changes and no approval card. Find the change in history, correct the deadline through Hestia and replay the same message. The correction should survive. Repeat with no prior wait and expect the task alone. These checks describe the target for a future implementation.

**Evidence.** [Hermes replay](../../apps/hermes/test/feed.test.mjs), [Athena evidence](../../apps/athena/test/evidence.test.mjs), [Hestia questions during an outage](../../apps/hestia/test/waitingfor.test.mjs) and [answer attribution](../../apps/hestia/test/gtd-cutover.test.mjs) exercise individual steps. The [Echo ingestion test](../../apps/athena/test/echo-ingestion.test.mjs) uses Hestia and WhatsApp records with simulated assessments. A single email containing both delivery and a new request still needs its own end-to-end example.

## I ask Hestia to use another app

**Intended experience.** I can ask Hestia to take an action in context. The app responsible for that action carries it out.

**Current example.** I ask Hestia to record a confirmed appointment. The [Hestia calendar client](../../apps/hestia/server/chronos.js) discovers Chronos through Atlas or a configured address, reads `GET /api/entries` and submits calendar changes through authenticated `POST /api/mutate`. [Chronos](../../apps/chronos/lib/service.mjs) coordinates calendar changes and publishes to Google. Hestia can queue a filing request for retry. Queuing a request gives no guarantee that Google has accepted the change.

**Impact and evidence.** A change to request identity, authorization or retry behavior affects both apps. A discovery change also touches Atlas. The [calendar integration tests](../../apps/hestia/test/chronos.test.mjs) exercise Hestia’s tools, filing and route recovery. This example establishes a working pattern. Other tools need their own checks.

## Planning and implementing a change

**Decision of 13 December 2026.** [Hestia](../../apps/hestia/VISION.md) helps me explore the design and prepare a versioned Markdown plan. I can hand the plan to a fresh Codex session or work directly in Codex. Explicit decisions go on main even when the code comes later. [Talos](../../apps/talos/VISION.md) stays available as an archive. An old plan cannot be a prerequisite for new work.

| Boundary | Current behavior and evidence |
| --- | --- |
| GitHub → Hestia | The [planning tool](../../apps/hestia/server/apptools.js) calls the [inspector](../../apps/hestia/server/buildqueue.js). [Repository inspection](../../apps/hestia/server/repos.js) fetches the remote default branch into a separate cache for each Atlas read. Successive reads can see different commits. |
| Hestia → Codex | The [planning instructions](../../apps/hestia/prompts/thread.md) ask for affected decisions, interfaces, callers and checks. The user copies the latest revision into Codex. The artifact stays in Hestia. Editing it does not update main or an already copied plan. |
| Codex → main | The session compares the plan with current code, updates decisions and interactions, and follows the [parallel development guide](development.md#working-in-parallel). [GitHub checks](../../.github/workflows/tests.yml) test branches. A successful check alone does not publish a change. |
| Hestia → direct implementation | An explicit coding request can open a normal [thread branch](../../apps/hestia/server/repos.js). [Shipping](../../apps/hestia/server/ship.js) withholds an interrupted attempt until work resumes. [Recovery tests](../../apps/hestia/test/ship-recovery.test.mjs) cover missing and recovered branches. The assistant must distinguish an implementation request from a planning request. |
| Hestia → Talos | Hestia owns the saved ledger. The [execution guard](../../apps/hestia/server/buildguard.js) prevents retired builders from running. The [standalone dashboard](../../apps/talos/server.mjs) can read the inventory and rejects legacy writes by default. |

**Verification.** The [Hestia retirement test](../../apps/hestia/test/talos-retirement.test.mjs) revises a plan across restart and reads a new decision published to a test remote while preserving an older builder’s unfinished work. The [proxy test](../../apps/talos/test/retirement.test.mjs) checks that stale requests cannot restart work through an older peer.

**Future direction.** A coordinator could point out overlapping changes and missing implementations while leaving execution to Codex. No automated cross-session dependency tracking exists today. Consider autonomous execution separately only after sustained reliable use. The [stale blocker](#i-ask-hestia-to-clear-a-stale-blocker) is a recovery example for that evaluation.

## I ask Hestia to clear a stale blocker

**Intended experience.** An app believes work is still in progress. I can ask Hestia in an ordinary thread to check the evidence and override the workflow for that item. Once the mismatch is resolved, other work can proceed. The next item still follows the normal rules.

**Example from Talos.** A change was already on GitHub’s main branch while the plan still appeared to be building. Deleting the plan was the requested way to unblock the queue. The outcome that matters is that completed work stops blocking later work.

**Current limits.** The [legacy deletion rule](../../apps/talos/plans.mjs) only permits unstarted plans and can leave dependents waiting for a separate decision. The [Hestia plan actions](../../apps/hestia/server/talos.js) offer verification for plans in the reconciliation state. A plan marked as building cannot use that action. [Talos execution is now retired by default](development.md). This incident illustrates a workspace requirement and leaves the retirement decision intact.

**Recovery decision.** Identify the specific plan and check whether its work reached the target branch. A verified merge can be recorded as complete. If verification fails and the user explicitly says to unblock it anyway, release the blocker as a manual exception. Preserve the work and record that the merge remains unverified. Keep that distinction visible to anyone inspecting the history.

**Acceptance example.** From an ordinary Hestia thread, ask to release a stuck plan while GitHub is unreachable. After an explicit override, the queue can proceed. Check that the plan’s work and history survive, that the record makes no claim of a successful merge and that repeating the instruction leaves unrelated plans alone.

**Existing evidence.** The [legacy deletion test](../../apps/hestia/test/talos-deletion.test.mjs) covers dispatch and dependent plans. The [retirement test](../../apps/hestia/test/talos-retirement.test.mjs) checks that the old executor stays frozen. Neither exercises the proposed recovery.

## Add a Hub to a named workspace

The laptop's [installer](../../scripts/instance.mjs) starts one workspace. From Devices, the operator confirms the workspace, trusted Linux account and Tailscale device. [Setup](../../apps/atlas/instance-peer.mjs) checks the selected device and revision, provisions a standby, and enables [startup](../../apps/atlas/instance-boot.mjs). Both endpoints must verify their private routes before setup succeeds. The existing laptop remains the publisher. Preparing a device or app never transfers ownership. A separate handover does.

The [operator guide](instances.md) describes prerequisites and boundaries. The [browser test](../../apps/atlas/test/instance-ui.test.mjs) checks the confirmation. The [device simulation](../../apps/atlas/test/instance-hub.test.mjs) covers a second workspace on the Hub, retries, handover, a Hub restart, the original localhost address and return.

## An app on another device stops responding

**Intended experience.** Follow the [Atlas vision](../../apps/atlas/VISION.md). A Hestia bookmark on Laptop should lead to a useful explanation and a way to investigate in Atlas even when the Hestia process on Hub cannot be reached.

**Current behavior.** The [loopback listener](../../apps/atlas/app-relay.mjs) forwards requests to the recorded owner. A browser visiting the local home page gets a recovery page if the relay cannot reach an owner. The page links to this Atlas instance and resolves the registry ID for details. API failures retain their status. A paired worker can return its own error page.

**Limits.** The listener must be running. Other paths, including OAuth callbacks, do not get replacement pages. A disconnected device and an app that failed to start can look alike.

**Acceptance example.** With Hestia on Hub, interrupt the private connection and visit the usual local bookmark. Check the app name, the explanation and the link to the correct workspace on a non-default port. Check another managed web app too. Restore the connection and reload the original URL. The [handover tests](../../apps/atlas/test/handover-http.test.mjs) exercise real relay traffic and the [instance tests](../../apps/atlas/test/instances.test.mjs) cover independent port ranges. The [service test](../../apps/atlas/test/app-service.test.mjs) checks the page, non-default port, app details link and API behavior.

## How an app gets work done

**Proposed architecture.** An app contributes its own data, MCP tools for working with it and editable instructions for how to do the work. Atlas starts a run on a schedule, an event or a person's request. The run reads the relevant app's `AGENT.md` first, then uses the current evidence and tools needed for that task. “Athena's AI” describes a run doing Athena's work. Its continuity comes from the app's records and instructions.

- **One tool catalog.** A scheduled Athena review and a Hestia conversation draw from the same catalog, including tools from other apps. With the same authority and approvals, either can perform the same operation. The owner checks [current access and approval](workspace-contract.md#permission-to-do-more) on every call. Starting a background job confers no extra rights.
- **One editable source for behavior.** Install a starting `Agent/AGENT.md` from the app's defaults. Keep supporting Markdown under the same `Agent/` folder. Subsequent runs use the workspace's entry point. Preserve edits during updates and show improvements to the defaults as proposed changes. Existing [company and personal instructions](employee-hestia.md#whose-instructions-apply) and approved Daedalus guidance remain visible and editable in their scopes. Avoid a second hidden set of workflow rules in prompts.
- **Execution.** Code handles triggers, tool schemas, authorization, valid state changes, retries and receipts. Keep deterministic operations such as Echo publication independent of model availability. When judgment is needed, the instructions guide the choice. Route unresolved decisions to Hestia with [a recommendation](workspace-contract.md#every-decision-includes-a-recommendation).

**First comparison.** Run the same review of a supplier wait from Hestia and on Athena's schedule. Both should consult the same authorized Hermes evidence and apply the same Athena instructions. Change the instructions once and verify both paths pick up the change. Replaying a delivery resolves the wait at most once. Revoke mailbox access and verify neither path can read it.

**Implemented review path.** The [shared catalog and editable guides](workspace-tools.md) connect personal Hestia, the employee pilot and Athena. Manual and scheduled mail review read the current Athena and GTD instructions and use one owner transaction. A human instruction in Echo can request bounded reads of work, questions, dates and knowledge. Correspondence supplies evidence only. [Structured reviews](../../apps/model-provider.mjs) also read the relevant guides for Hermes, Daedalus and Ktesios.

**Current gap.** Some specialist operations still use separate tool definitions. Existing workspace guides keep their contents. Offering updated defaults through the inbox and linking guide revisions to every decision remain open.

## What Atlas learns in Hestia

Hestia is where a person gets work done and where they can intervene when an app makes a poor decision. The same conversation can teach Atlas two different things. Preserve what the person saw, what they changed and any reason they gave so that each app can interpret the right part of the exchange.

Suppose Hestia offers to chase a supplier. I say “They sent the document yesterday. Stop the reminder. In future, check the project inbox before suggesting a follow-up.”

| Question | What the response means | Where it goes |
| --- | --- | --- |
| What changed in the work? | The document arrived. Resolve the matching wait. | Athena owns the wait. Mnemo can retain the relevant project context from the attributed conversation. |
| What did the intervention teach us about the workflow? | The suggestion came too late. Its wording may have been perfectly good. | Daedalus keeps the proposal, correction, reason and outcome together as one example about when to propose a follow-up. |
| Did I explicitly change how to work next time? | Check the project inbox before future suggestions. | Record the standing instruction in the relevant personal `AGENT.md` within the person's authority. Apply it on the next eligible occasion. |

[Every decision includes a recommendation](workspace-contract.md#every-decision-includes-a-recommendation). The [thread instructions](../../apps/hestia/prompts/thread.md) require a recommendation and reason. For an Athena clarification, [Hestia](../../apps/hestia/server/echo.js) preserves the first eligible advice for the revision as automated context. The attributed answer travels separately. [Mnemo](../../apps/mnemo/lib/echo-render.mjs) joins the owner's reported outcome when available. [Daedalus](../../apps/deadalus/evidence.mjs) updates one example per proposal, including ordinary Yes/No responses linked to a displayed proposal. Silence, withdrawal and supersession do not imply agreement. Free-form advice without a linked choice still needs coverage.

For quantitative review, compare how often people correct premature follow-ups with how often they accept them in similar circumstances. Count each proposal once. Track unanswered proposals separately and keep the original examples available to explain the numbers.

**When instructions change.** A clear standing instruction can take effect directly. A one-off correction stays scoped to the current work and can contribute evidence to an [approved improvement round](#from-examples-to-active-instructions). Neither path expands access or grants permission to send. Surface proposed changes in an inbox thread.

**Acceptance check.** Repeat the exchange without the final sentence. The wait still resolves, and the intervention still counts once, even after Echo replay. No standing rule changes. Then try the full exchange in a thread with no file. On the next follow-up, verify that Hestia checks the authorized inbox or explains that it cannot. Another employee's instructions stay unchanged. See [current gaps](#current-path-and-where-it-falls-short).

## Working through the Hestia inbox

In company mode [each employee has their own inbox](employee-hestia.md). Automatic preparation of assigned work and approval of a new initiative are separate decisions. Never share a thread between people.

**Design decision (14 December 2026).** Prefer an MCP tool that Hestia can use during a conversation over a new fixed form. The owning app supplies authorized context, validates changes and reports the result. Hestia chooses how to investigate and explain the decision. Reuse [inline Yes/No replies and Yes to all](../../apps/hestia/public/markdown.js) for concrete proposals. Keep the composer available for questions, corrections and delegation.

- **Athena** should identify the commitment, the evidence and what remains uncertain. For example, “I recommend keeping the wait open because the supplier sent a draft. Keep waiting for the signed copy? [Yes] [No]” If a change fails, look up the original item and check its current state before asking again. A previous answer like “fulfilled” alone cannot identify the task.
- **Hermes** should let me say “You decide for this batch.” Make the calls using the available evidence, show the reasons and let me correct exceptions in chat. For example, “Keep the university contact personal and ask me about the rest again in 30 days.” Distinguish proposals from changes already made. Delegation for one batch grants no standing rule.

**Acceptance checks for the intended experience.** After a failed Athena update, verify that the thread still identifies the wait and explains what happened. For Hermes, delegate one batch, correct one sender, then replay the original request. Check that the correction survives, no change runs twice and a new batch inherits no delegation. Without delegation, verify that a follow-up question leaves proposals pending and Yes applies only to the stated scope.

**Current implementation.** The [suggestion poller](../../apps/hestia/server/suggestions.js) checks Chronos and Hermes independently on the active host. Each source gets one open batch of up to 50 proposals. Calendar assignments keep their [existing controls](../../apps/hestia/public/suggestions.js). Opening a new contact review or Athena question starts a read-only recommendation in chat. The [review MCP tools](../../apps/hestia/server/review.js) are scoped to that conversation. Hermes checks [batch, account and decision revision](../../apps/hermes/lib/contact-review.mjs) on corrections. See the [tool and replay tests](../../apps/hestia/test/review.test.mjs). Hestia reads labels with the current authorization and checks selected IDs against both the thread and the owner before applying a decision. A partial answer leaves the other rows in the same conversation. A closed batch dismisses its remaining keys while they are outstanding. Requeue a batch to revisit it. Choosing **Suggest again in 30 days** asks Hermes to supply the identity again later.

Verify [restart, outage, lost response, grant change and discussion behavior](../../apps/hestia/test/suggestions.test.mjs). No background poll submits a decision. A successful response removes only the selected keys and records the result. If the owner withdraws an item, remove it without inferring approval.

**Intended experience.** Follow the [Hestia vision](../../apps/hestia/VISION.md). I can take one item at a time, change direction and set a thread aside without losing its context or having to remember to retrieve it. Hestia asks before starting new work it proposes. Routine calendar preparation continues automatically.

### Decide what deserves attention

The [queue](../../apps/hestia/server/queue.js) ranks ready threads using the time, mood line, learned profile and waiting items. Focus filters the list and dragging a thread can fix its position. The ranking prompt does not directly receive free time from Chronos or the goal hierarchy from Athena. The intended experience needs those signals as well as a way for my current instruction to take precedence.

The [Athena outline in personal Hestia](../../apps/hestia/docs/manual.md#the-outline) reads the [current tree](../../apps/hestia/server/projects.js) and [next actions](../../apps/hestia/server/nextactions.js) through the selected owner. Desktop and drawer show the same projects, actions, waits and ideas. The outline can refresh independently of Mnemo. An owner outage displays a retry instead of a misleading empty list. [Projection tests](../../apps/hestia/test/gtd-cutover.test.mjs) cover rank zero, linked and independent waits and exclusion of completed work.

[Proposal cards](../../apps/hestia/server/cards.js) use Athena’s active next actions as input. Accepting a proposal starts work in a thread. [Calendar preparation](../../apps/hestia/server/events.js) currently follows a separate automatic path. Recording a task in Athena and authorizing Hestia to perform it are distinct decisions.

### Set work aside and return to it

| Current control | What happens | What the user can rely on |
| --- | --- | --- |
| Requeue | The [queue](../../apps/hestia/server/queue.js) puts the thread behind other items for a configurable period, normally 20 minutes. | Relative order only. It can come up sooner if there is little else to do. |
| Later | The [inbox](../../apps/hestia/public/app.js) moves the thread out of Focus. | It is eligible again in Catch-up. The control sets no return time. |
| Defer | [Hestia](../../apps/hestia/server/nextactions.js) submits the note or title to [Athena](../../apps/athena/lib/gtd-owner.mjs) through `POST /api/next-actions/defer` before closing the thread. | The normal Athena integration archives the conversation after filing. [Search](../../apps/hestia/server/index.js) includes archived conversations. Waking the action can start a fresh thread with a [brief guided by Hestia’s instructions](../../apps/hestia/agent-default.md#working-from-athena). |

**Known gap.** The [Defer tooltip](../../apps/hestia/public/index.html) describes deletion and the toast describes a later write to a Markdown file. That matches the [legacy test path](../../apps/hestia/server/gtd.js). In the Athena workflow the action has already been saved when Defer succeeds. None of these controls promises that the same conversation will reappear at a particular time.

**Return to the same thread.** One click sets a conversation aside and advances the inbox. Hestia suggests a return time that the user can change. Test by changing the suggestion, restarting Hestia and letting the original time pass. At the chosen time the original thread should return once, with its messages and files intact. Simply setting it aside should create no new Athena task.

**Close with some work outstanding.** Finish writing a proposal and postpone asking for feedback. Move on to the next item immediately. After a brain update and a restart, find the completed result through Mnemo and return to the pending request with its context. The completed draft should stay complete and the request should appear once.

### Preserve context when work branches or comes together

**Decided experience.** Choose the plan thread as the one to continue. Fold the feedback thread’s context into it. The next reply in the plan thread should be able to use both sources. The plan thread keeps its identity. How to present the original feedback thread in history and handle conflicting edits remains open.

**Current behavior.** A [spin-off](../../apps/hestia/server/store.js) copies the original messages and files and records where the new conversation begins. [Thread export](../../apps/hestia/server/threadexport.js) and [Echo](../../apps/hestia/server/echo.js) distinguish inherited history from new turns. Combining two threads would need to preserve the same distinction for both sources. For example, a shared earlier instruction should never become a second task just because the two branches meet again.

**Verification today.** [Inbox tests](../../apps/hestia/test/app.test.mjs) exercise ranking and spin-off, [event tests](../../apps/hestia/test/events.test.mjs) cover Focus and legacy deferral, [Athena integration tests](../../apps/hestia/test/gtd-cutover.test.mjs) cover retries after a lost response and [thread export tests](../../apps/hestia/test/threads.test.mjs) cover inherited context. Timed return, partial deferral and combining two conversations still need their own tests.

## Keeping knowledge useful beyond Atlas

For a company, use [incremental reviews and exclusions](employee-hestia.md#what-the-brain-carries-forward). A complete server-side recovery snapshot and an employee’s authorized Echo view serve different audiences.

**Intended experience.** Follow the [Mnemo vision](../../apps/mnemo/VISION.md). When a decision changes, a future assistant should find the current direction and the lesson that explains it. It should be possible to resume the work from Echo with no running Atlas services.

### Peer Echos

**Deferred to independent workspaces.** The [company architecture](company-workspace.md#a-day-at-work) uses a single Atlas instance. Employees collaborate through the shared apps and their own Hestia inboxes. Company knowledge consolidation happens within Mnemo.

For example, Anna documents a better cleaning procedure and a pending test on an older machine. Once the procedure becomes approved Engineering guidance, Mnemo can replace the repeated passage in Anna's note with a reference. Keep her pending test, any qualifications and the source conversation. Verify she can still read the guidance before pruning. A missing file or lost permission gives no evidence that a fact was adopted.

If independently owned workspaces eventually connect, Agora could authorize read-only peer views. Mnemo could incorporate useful findings from peers labelled `Downwards` and prune local duplicates verified against peers labelled `Upwards`. Keep imported views out of republication. Requests to act would travel through Hermes separately. The [Echo builder](../../apps/mnemo/lib/echo-run.mjs) and [knowledge reader](../../apps/mnemo/lib/knowledge-echo.mjs) currently work within one workspace.

### A decision changes

| Boundary | Current implementation | What remains to verify or build |
| --- | --- | --- |
| Hestia and other apps → Mnemo | Hestia hosts Mnemo’s [scheduler](../../apps/mnemo/lib/knowledge.mjs) and [extraction queue](../../apps/hestia/server/extract.js). In addition to local thread and mail inputs, the [Echo reader](../../apps/mnemo/lib/knowledge-echo.mjs) reviews changed Athena nodes, Chronos entries and human clarification answers after a baseline. | The [filing instructions](../../apps/hestia/prompts/extract.md) ask before promoting inferred lessons. Test how real providers follow this instruction. Other sources still need individual inclusion decisions. |
| Mnemo → active knowledge | The [vault service](../../apps/mnemo/lib/vault.mjs) indexes notes and resolves links. Hestia still handles filing and [pruning](../../apps/hestia/server/prune.js). | Test a change of direction. Exploration leaves the current note unchanged. A clear decision in ordinary conversation replaces the old direction. Record the stated reason and ask through Hestia before promoting an inferred lesson. If declined, keep the decision and leave the inference out of active notes. If accepted, link the lesson to its evidence. Reprocessing the same change should leave one lesson. |
| Mnemo → Hestia | [Search, context and history](../../apps/mnemo/README.md) expose the record. | Distinguish an unresolved fact that Mnemo needs clarified from a pattern Hestia may want to discuss. Hestia owns the judgment about whether recent behavior conflicts with a longer-term value. |

### Continuing with Echo alone

The [Echo design](data-layout.md#echo) describes the target export. The evidence below describes the current implementation.

[Source collection](../../apps/mnemo/lib/echo-sources.mjs) brings together published app data including Athena workflow nodes and Chronos entries. The [renderer](../../apps/mnemo/lib/echo-render.mjs) combines these with the vault and converts resolvable links to ordinary Markdown. [Atlas](../../apps/atlas/server.mjs) schedules the job and [publishes](../../apps/atlas/echo-publish.mjs) complete Git trees. Both scheduled and on-demand reviews can read [selected Echo changes](../../apps/hestia/test/mnemo-echo.test.mjs). A [filing receipt](../../apps/hestia/server/filingreceipt.js) helps [recover interrupted updates](../../apps/hestia/test/brain-recovery.test.mjs). See [the two paths](workspace-contract.md#two-ways-work-reaches-an-app). Publication and knowledge maintenance are independent. An up-to-date export can still reflect an old decision if filing has fallen behind.

**Limits today.** The root README lists collections and points to the snapshot commit. The timestamp alone cannot establish that each source was current. Some records are deliberately withheld. For example, [Hermes](../../apps/mnemo/lib/echo-sources/hermes.mjs) excludes scoped Gmail, [Hestia](../../apps/hestia/server/echo.js) excludes unsent drafts and tool transcripts, and device-local attachments may be represented only by metadata. A reader needs to distinguish unavailable material from evidence that something never happened.

**Offline check.** The [continuity test](../../apps/mnemo/test/echo-continuity.test.mjs) publishes a synthetic project to a local repository, clones it and removes the original data and repository. It follows Markdown links from the copy to the active decision, an Athena action, the reusable lesson and the source conversation. The fixture supplies the revised note and an already approved lesson. It verifies portability, leaving automatic extraction and the freshness of a live deployment as separate checks.

## Maintaining a workflow through Hestia

**Intended experience.** Follow the [Athena vision](../../apps/athena/VISION.md). An explicit instruction in Hestia is enough to authorize the corresponding change in Athena. An inference about what I might want can instead lead to a clarification. My personal tree describes commitments. The Hestia queue reflects what needs my attention now.

### From conversation to tree

| Step | Current contract | Implication for changes |
| --- | --- | --- |
| Act on an explicit instruction | The [Hestia runner](../../apps/hestia/server/runner.js) recognizes [simple project commands](../../apps/athena/lib/project-request.mjs). The [GTD client](../../apps/hestia/server/gtd.js) posts the original turn and later the first-action answer to Athena at `POST /api/instructions`. | Both use the same source identities as Echo. [The journey test](../../apps/hestia/test/project-journey.test.mjs) covers a relay outage, replay and restart. |
| Identify a decision | [Hestia](../../apps/hestia/server/echo.js) exports attributed records. [Athena](../../apps/athena/lib/echo-client.mjs) consumes eligible turns and answers from a published Echo diff. | Preserve source identity and distinguish a user instruction from a suggestion by the assistant. Publication latency affects when a conversation changes the tree. |
| Resolve ambiguity | The [GTD owner](../../apps/athena/lib/gtd-owner.mjs) requests context before persisting a question. [Hestia](../../apps/hestia/server/athena.js) polls `GET /api/waiting/work`. The [conversation](../../apps/hestia/server/clarifications.js) carries a source and request ID. | A tentative wish can prompt a question about Someday. Repeated polls must show one conversation. Match the reply to its question and apply it once. |
| Apply a change | The [tree API](../../apps/athena/lib/http.mjs) serves `GET /api/trees/:workflow` and accepts revisioned commands on the same path. The [tree engine](../../apps/athena/lib/tree.mjs) checks parent types, ordering and transitions. | A stale command receives 409. Reread before deciding whether a change is still needed. The ability to execute a move does not establish that the user authorized it. |
| Show the result | [Hestia](../../apps/hestia/server/gtd.js) reads GTD project state. The [Athena dashboard](../../apps/athena/lib/dashboard.mjs) serves the GTD tree with Athena’s work events. | The [graph](../../apps/athena/public/dashboard.js) uses colour for roots, selection and node roles. Distinguishing membership by branch and displaying other workflows need further work. |

### Pausing and resuming a personal project

These are acceptance examples for the intended GTD behavior.

1. Say “Create project Pilot” in Hestia. The project exists immediately, paused for lack of an action. Hestia asks what to do first. Repeating a poll should show the same question.
2. Answer “Request the signed brief”. Add that action to the same project and resume it. If the project also depends on budget approval, preserve that condition and leave the project paused.
3. Send the request and verify that the action is complete. If it was the last active action, pause the project. Keep the wait for the signed brief active so [Hermes evidence](../../apps/athena/lib/hermes-waiting.mjs) can resolve it.
4. A delivery resolves the wait. If there is a clear request to review the brief, the [email decision](#an-email-changes-my-work) supplies the action. If the next step is only a suggestion, ask through Hestia. The project can resume once it has an actionable step and all other conditions are met.

### Workflow rules and gaps

The [personal workflow](../../apps/athena/workflows/gtd.json) uses the [GTD project rules](../../apps/athena/lib/gtd-projects.mjs) to pause projects without an active next action. Only this specific automatic pause lifts when an action appears. A new requested project without a first action gets a question in the same transaction. Imported projects do not flood the inbox with questions. [Waking an action](../../apps/athena/lib/gtd-owner.mjs) links it to a thread and leaves it active. [Hestia](../../apps/hestia/server/nextactions.js) reuses the linked thread on resume. Defer keeps the linked action and deadline. Completion requires separate evidence. Historical wake receipts cannot by themselves reopen completed work.

The [Oater workflow](../../apps/athena/workflows/oater.json) advances the next queued sibling card inside the same case. This uses a rule in the workflow definition. It gives no authority to invent the next step for a GTD project. The shared tree supports both definitions. The current conversation integration and dashboard still select GTD explicitly.

**When a proposed edit fails.** A request to explain what happened belongs in its existing conversation. Athena should never ask someone to reconstruct an unidentified task from a fragment of chat. The [question builder](../../apps/athena/lib/questions.mjs) can name the proposed edit, keep a previous concrete question or record a failed assessment without asking. Old placeholder questions without a subject disappear on the next successful reconciliation. Hestia preserves conversations already in progress. [Regression tests](../../apps/athena/test/project-requests.test.mjs) cover ambiguous reactions and a failed change to an identified wait.

**Verification.** The [clarification test](../../apps/hestia/test/athena-clarification.test.mjs) uses a simulated assessment and Echo delivery with the real Athena question endpoint, Hestia card, answer export and tree transaction. It checks that a tentative idea leaves the tree unchanged and that replaying the answer creates only one Someday item. [Tree tests](../../apps/athena/test/tree.test.mjs) cover project identity, reactivation conditions, revision conflicts and Oater successor isolation. The [project tests](../../apps/athena/test/project-requests.test.mjs) cover the direct path and replay. Live model judgment remains a separate check.

## Communication through Hestia

**Decided on 12 December 2026.** [Hermes](../../apps/hermes/VISION.md) owns communication channels, contact details and conversation history. [Hestia](../../apps/hestia/VISION.md) is where I handle professional messages. A summary several times a day covers incoming professional communication, including messages that require no action. Conversations with friends and family stay available for context but are excluded from the summary and automatic reply drafting. I read and answer them myself. The distinction depends on the conversation, even within one account or channel.

### From receipt to attention

In company mode, [connection grants](company-workspace.md#connections-and-mcp-tools) determine which correspondence enters each person's view. Shared mailbox assignment remains open.

| Incoming evidence | Intended outcome |
| --- | --- |
| A supplier delivers a contract and asks for a review by Friday | Follow the [email interaction](#an-email-changes-my-work). Include the resolved wait and new task in the digest. Interrupt only for a decision. |
| An important delivery has no matching wait | Hestia prompts me directly. A clear new task can still be recorded by Athena. |
| A newsletter matters to a current project | Hestia draws my attention to the relevant part even when no reply is needed. |
| An ordinary professional group update or bank statement | Keep the message available for later use by Mnemo. Account for it in the summary without a separate prompt. |
| A friend sends a personal message in the same channel | Keep it available for context. Leave it out of the digest, reply queue and any automatic outreach. |

**Current inputs and gaps**

- [Hermes](../../apps/hermes/README.md#what-it-does) defaults to five-minute checks for mail sync, WhatsApp sorting and Hestia contact corrections from Echo. [Athena’s automatic review](../../apps/athena/README.md#import-and-evidence) also defaults to five minutes.
- [Hermes](../../apps/hermes/server.mjs) exposes categorized inbox changes at `GET /api/mail/changes`. For all channels, including older pending items, [Hestia’s poller](../../apps/hestia/server/handoff.js) requires a professional classification as well as a reply request. Personal or unclassified bursts remain context. Already opened threads remain available. Incorrect professional classifications can still lead to drafts. The daily report is retired. A frequent, on-demand professional digest remains open.
- [Hestia’s card run](../../apps/hestia/server/cards.js) independently requires professional outreach for opportunities and chases. Proposals and calendar preparations must be internal work. [Event debriefs](../../apps/hestia/server/events.js) instruct the assistant to restrict unsolicited follow-ups to clear professional commitments. [Privacy tests](../../apps/hestia/test/whatsapp-privacy.test.mjs) check both intake paths. In direct Gmail mode the [brain update](../../apps/hestia/server/extract.js) accepts a professional reply suggestion only once per thread whose latest collected message was incoming. [The app test](../../apps/hestia/test/app.test.mjs) covers a duplicate and an unrelated ID. Without that evidence, including on an older saved batch, filing can proceed without opening an automatic draft.
- A disconnected Hermes can return cached WhatsApp data. Update Brain defers that source and keeps its checkpoint, including through [handover and crash recovery](../../apps/hestia/test/brain-recovery.test.mjs). Gmail-only updates leave WhatsApp alone. A restored link allows the next full update to request the outstanding range. Provider retention and delayed arrivals still limit coverage.
- [Managed Hestia](../../apps/hestia/server/config.js) can resume its existing Outlook and WhatsApp feed on a device with direct Gmail. The [Hermes client](../../apps/hestia/server/hermes.js) checks Atlas discovery for each resumed read and fails closed if the route is unavailable, cached, remote or inconsistent with a pinned origin. [Handover tests](../../apps/hestia/test/whatsapp-privacy.test.mjs) cover replay, privacy and isolation from Gmail.
- An independent digest reader can replay [published versions](../../apps/hermes/docs/inbox-feed.md). It needs its own checkpoints and message identities. Acknowledging a message, reclassifying it or extending a WhatsApp burst must not count earlier messages twice. [Gmail inbox discovery](../../apps/hermes/lib/gmail.mjs) defaults to unread inbox mail from the last 30 days, up to 300. Mail read elsewhere before sync can therefore escape this feed. Check coverage at the provider as well as at the Hestia reader.
- [Athena](../../apps/athena/lib/hermes-waiting.mjs) reads exact evidence for incoming messages. It also consumes outgoing requests from `GET /api/mail/waiting` and posts to `/api/mail/waiting/:id/done` after saving. Hestia needs the resulting outcome to report a resolved wait accurately. A missing match and an unavailable Athena service mean different things.
- The [contact directory](../../apps/hermes/lib/contacts.mjs) joins identities and imports correspondence metadata. The local `GET /api/hierarchy` and source inspector do not provide a complete searchable lifetime conversation for each person. A replayable inbox snapshot is insufficient to reconstruct the original texts. [Mnemo’s Echo export](../../apps/mnemo/lib/echo-sources/hermes.mjs) uses filtered WhatsApp history and Outlook summaries and withholds scoped Gmail. Preserve account grants and protected content when adding context. Channel preferences, relationships that are going quiet and useful introductions belong in Mnemo.

### Sending a message

**Required path.** Hestia shows the outgoing message, sending account, recipients and attachments. I authorize that message by clicking **Send** in Hestia or **Choose & Send** for a displayed scheduling reply. Hermes delivers it over the chosen channel and reports the result. A prompt, a draft, a timer, an Athena follow-up or a retry after an uncertain result cannot independently authorize a send. After a lost response check provider delivery first. If delivery remains uncertain, ask before risking a duplicate. Atlas can continue to broker credentials. [Calendar invitations](#keeping-the-calendar-current) go through Chronos after confirmation in Hestia.

**Personal Gmail today.** The [send route](../../apps/hestia/server/index.js) uses [Hermes delivery logic](../../apps/hermes/lib/gmail-delivery.mjs) with the [local Gmail connection](../../apps/hestia/server/google.js). Hestia saves an attempt ID and a fingerprint covering account, version, contents and attachment bytes before dispatch. After a lost acknowledgement it looks in Sent by Message-ID. Retry repeats that check and requires explicit confirmation if still uncertain. A changed payload is blocked. [Simulated delivery tests](../../apps/hermes/test/gmail-delivery.test.mjs) cover a late acknowledgement, restart, duplicate risk and different approvals for identical text.

**Remaining gap.** The company adapter and personal Gmail still use different transports and receipt stores. Personal [WhatsApp](../../apps/hermes/lib/whatsapp.mjs) is receive-only and [Outlook](../../apps/hermes/lib/outlook.mjs) ingests mail. Combined booking and reply currently supports personal Gmail with Chronos. Company mail checks existing attempts through its [Hermes adapter](../../apps/hermes/lib/company-delivery.mjs).

### Verification

The [handoff tests](../../apps/hestia/test/handoff.test.mjs) show that a quiet statement remains available to a second reader after acknowledgement and restart while only the request opens a reply thread. See also [feed replay](../../apps/hermes/test/feed.test.mjs), [contact and account boundaries](../../apps/ownership.test.mjs) and [Hestia send tests](../../apps/hestia/test/app.test.mjs).

**Future acceptance checks**

1. Read a work email on the phone before sync. Receive two work messages in a chat burst and a family message on the same service. Replay the batch. The digest covers the email and both work messages once, with no family content or personal draft. A disconnected account must be visible as a coverage gap.
2. Run the [supplier example](#an-email-changes-my-work) and inspect the digest. A later correction to the deadline should be reflected in the next summary of that task.
3. Prepare a professional reply. Let the follow-up date pass and restart both apps. Verify no delivery until **Send**. Simulate a lost response after delivery and verify only one message reaches the recipient. Find the sent message under the same contact after clearing the inbox.

**Open questions.** How often should the digest appear, should there also be an on-demand button, and how should Hestia handle a conversation whose personal or professional status is uncertain?

## Keeping the calendar current

**Decided on 13 December 2026.** [Athena](../../apps/athena/VISION.md) owns productivity events. [Chronos](../../apps/chronos/VISION.md) owns private events, displays both lists and publishes upcoming dates including tentative events to Google in one direction. Exclude wait reminders. Remove Google imports locally only. Review clear work matches automatically and group ambiguous matches for a decision. Hestia handles choices, workload and preparation. Hermes provides incoming evidence and delivers correspondence. Chronos sends calendar invitations after confirmation in Hestia.

### What crosses the boundary

| Situation | Expected outcome |
| --- | --- |
| An email confirms a meeting or travel | File it automatically. Match an existing entry before creating one. Receiving a confirmation grants no permission to invite anyone. |
| A sender proposes several times | Hestia shows the reply and **Choose & Send** for each slot. One click books only that slot in Chronos and sends that reply through Hermes. No additional confirmation for the reply. |
| A relevant event might be worth attending | Show it automatically as tentative. Hestia warns about an overlap while leaving the time selectable. |
| A review is due Friday | Athena keeps the task. Show the clear deadline automatically in Chronos. If the review needs four hours, Hestia raises the workload with me. That estimate produces no calendar change. |
| A meeting is cancelled | Remove the matching entry automatically. Hestia alerts me and keeps any discussion available. Leave the time free. |
| The day is overloaded | Hestia asks what to change. Leave commitments in place until I decide. |
| I want to invite guests | Confirm the event and recipients in Hestia. Chronos sends the invitation. Choosing a meeting time and sending a reply through Hermes do not also authorize guest invitations. |

**Recovery behavior.** For **Choose & Send**, track booking and reply delivery separately against the same choice. A queued write, a successful booking and a delivered reply are different outcomes. If booking fails, avoid telling the recipient the time is booked. If delivery fails after booking, make that visible in Hestia and recover without creating another entry. Check uncertain outcomes before repeating either operation.

### Current implementation and gaps

- **Filing.** [Hestia’s brain update](../../apps/hestia/server/extract.js) supplies [calendar instructions](../../apps/hestia/server/chronos.js) for confirmed dates. The [filing tool](../../apps/hestia/server/google.js) derives a request ID from the source and mutation. The [background poller](../../apps/hestia/server/index.js) drains queued requests through authenticated `POST /api/mutate`. [Chronos](../../apps/chronos/lib/service.mjs) remembers completed requests. Different sources or changed wording can produce different IDs for the same meeting. Google events never supply incoming evidence.
- **Reading.** The [server](../../apps/chronos/server.mjs) serves all rows through `GET /api/entries`. `GET /api/events` excludes tasks and includes the row kind and tentative flag. The [view](../../apps/chronos/public/view.js) distinguishes timed commitments from deadlines. Tentative events are transparent in Google. [Athena lookups](../../apps/chronos/lib/sources.mjs) provide projects and optional follow-ups, with no general task deadline projection. People come from Hermes or, if absent, Agora.
- **Changes.** [Hestia’s event reconciliation](../../apps/hestia/server/events.js) updates linked threads by Chronos ID and preserves existing discussion when an appointment disappears. This does not guarantee a cancellation alert or a workload prompt. [Sync conflicts](../../apps/hestia/server/calendarconflicts.js) have their own Hestia threads. The opening turn has read-only calendar tools. For uncertain delivery Hestia recommends verifying the event before retrying. The resolver checks the conflict revision. A reply alone does not establish approval for a particular action.
- **Delivery.** For personal Gmail with Chronos, a [scheduling reply](../../apps/hestia/prompts/mail-connected.md) offers one to six explicit times. The [card](../../apps/hestia/public/app.js) previews each reply and flags overlaps. [Choose & Send](../../apps/hestia/server/meeting.js) checks the selected time, message version, account, attachments and overlaps. It persists one selection, submits a stable request across all alternatives and checks the resulting Chronos event before [Hermes delivery](#sending-a-message). Google publication can remain queued. This path never requests guest invitations. The preview uses Europe/Berlin. Chronos checks each candidate interval against recurring events and exceptions, returning one overlap per series. In Hestia, [calendar creation](../../apps/hestia/server/google.js) can pass guests to Chronos or call Google directly when Chronos is disabled. [Tool policy](../../apps/hestia/server/policy.js) allows calendar tools in connected threads. Guest instructions rely on the agent to check agreement. [Chronos’s Google provider](../../apps/chronos/lib/google.mjs) sets `sendUpdates=all` on creation with guests. The [Hestia callback](../../apps/hestia/server/runner.js) records delivery afterwards. An enforced confirmation for the specific invitation is still missing.
- **Google publishing.** The [installed publisher](../../apps/chronos/lib/outbound.mjs) sends upcoming dated events from both owners and never reads Google events. The [migration](../../apps/chronos/lib/owned-store.mjs) verifies a private backup and removes recognized imported rows from Atlas only. Existing items with pending changes stay for review. The [assignment service](../../apps/chronos/lib/owners.mjs) uses exact labels and model review. Chronos groups uncertain events for a decision. A [Hestia inbox conversation](../../apps/hestia/server/review.js) recommends destinations. Approve a group in chat or select rows directly. Both routes use the same [batch checks](../../apps/hestia/server/suggestions.js). A changed event or destination requires fresh review. New arrivals stay outside the batch. Placement alone never invites guests. See [migration, replay and delivery tests](../../apps/chronos/test/outbound.test.mjs).

### Verification

[Booking tests](../../apps/hestia/test/meeting.test.mjs) check tentative overlap, changed alternatives, a lost booking response, uncertain delivery, recovery through Sent and cancellation. [Hestia integration tests](../../apps/hestia/test/chronos.test.mjs) cover replay of a confirmation after cancellation, same-title meetings, invitation retries and conflict resolution. [Ownership tests](../../apps/ownership.test.mjs) check local storage and active waits. [Chronos service tests](../../apps/chronos/test/server.test.mjs) exercise access checks, offline replay, account changes, refused deletions and migration from the old vault. The [outbound tests](../../apps/chronos/test/outbound.test.mjs) cover the installed service. [Provider tests](../../apps/chronos/test/provider.test.mjs) check the outgoing Google request. These tests use fixtures.

**Future acceptance checks**

1. Repeat the fixture on the deployed owners with a test mailbox and three proposed slots, one overlapping a tentative event. Select that slot despite the warning. Simulate a lost delivery response and retry. Expect one booking, one displayed reply delivered through Hermes and zero guest invitations. Confirm a guest invitation separately and expect one Chronos delivery.
2. Replay mail confirmation and cancellation evidence and verify no Google calendar read occurs. Keep the cancelled entry off the calendar, preserve another appointment with the same title and surface the cancellation once in Hestia.
3. Add a Friday deadline and then a four-hour estimate. Expect one deadline, a workload prompt and no reserved work block. Check that the deadline stays visible without the follow-up filter.

## One company workspace

**Company direction, 14 December 2026.** Follow the [company architecture](company-workspace.md) and [employee experience](employee-hestia.md). The following is a target. Read the [implementation gaps](#current-code-and-implementation-gaps) before planning an employee pilot.

- **Entry.** Atlas keeps the company running, including publication, when the administrator closes their laptop. Employees use Hestia through private Tailscale HTTPS. [Installing a Linux standby](instances.md#install-on-a-linux-hub) leaves publication on the original device.
- **Knowledge.** Mnemo maintains one shared company brain. Agora scopes access to the same company Echo for each participant. The employee's read-only Echo view, direct queries and MCP tools must agree on what they may use. A role change affects fresh access immediately.
- **Work.** Athena maintains one logical tree organized around the work. Agora connects people and roles to resources. A reassignment leaves a task in its case. Reading a case gives no responsibility for it.
- **Personal experience.** Hestia applies personal instructions and Daedalus guidance over company defaults. Hermes correspondence follows assigned connections. Ktesios considers generated files automatically. Chronos shows the employee's commitments. A change in one person's access must reach all these paths.
- **Overview.** A button in Hestia opens a read-only company view built from authorized Atlas records. Start a conversation from it. Decisions and suggestions stay in inbox threads. Apps apply changes to their own records. The first sections and the future of the existing Intranet are open.

**Example.** A Sales employee completes a card in a shared case. The [Oater workflow](../../apps/athena/workflows/oater.json) advances the next queued card, which belongs to a Finance employee. Finance sees the new work in Hestia. Sales can see the agreed case status without seeing a restricted margin calculation. Both views refer to the same case. If the Finance employee hands the task to a colleague, check the colleague's access separately.

**Implementation recommendations.** Use stable record IDs for assignments and explicit exceptions. Evaluate inheritance against the current parent chain. Check both source and destination on a move and flag changes in visibility before committing it. Apply access decisions before material reaches an employee, a model or its tools, including through search, Echo, summaries and counts. Keep the complete Echo and Git history server-side. The [role rules](#a-document-inside-a-restricted-folder) and [outage behavior](#workspace-transitions) also apply to the overview.

**Checks before an employee pilot.** Sign in as two employees with different roles. Verify the same case through the overview, inbox, direct link and AI search. Revoke a role mid-session and repeat with cached results. Move a card between branches with different access rules. Verify that an unrelated edit in another case cannot overwrite the first employee's work. The current [tree editor](../../apps/athena/lib/tree.mjs) checks one revision for the entire workflow and rejects stale commands. Test concurrent cases before choosing finer-grained revisions. See [current gaps](#current-code-and-implementation-gaps) for missing enforcement.

## Working together through Agora

**Revised 14 December 2026.** [Agora](../../apps/agora/VISION.md) is optional. In a team workspace everyone works through a personal Hestia inbox. Company records stay with the app responsible for them. Agora keeps the relationships between those records, employees and roles. The [employee service](../../apps/agora/company.mjs) enforces the [pilot subset](company-pilot.md). The directory alone supplies no employee checks. Keep Agora out of routine personal workflows.

### What the other apps need from Agora

These are intended operations. There are no corresponding team endpoints yet.

| Interaction | What the caller needs | What stays with the caller |
| --- | --- | --- |
| Join the workspace | The administrator associates verified Tailscale access with one employee and assigns the specific roles needed. Show the effective change for approval by default. | Hestia owns the conversation. A matching name in Hermes or a calendar entry cannot establish identity. |
| Find my work | Given a workspace and employee, identify the records for which that person is responsible. Each task has exactly one owner even if the owner holds several roles. | Athena keeps the task, workflow position and progress. Hestia shows the responsible person their inbox. |
| Read or act | Given the employee, requested action and resource, evaluate effective roles, explicit exceptions and applicable connection assignments. Apply the result before giving content to a person or an agent. | Mnemo keeps notes, Ktesios keeps files, Hermes keeps correspondence, Chronos keeps appointments and Hestia keeps threads. Each app still applies its own rules, including send confirmation. |
| Delegate or clarify | Identify the delegated task and its current owner, then move responsibility to the next individual. Replaying a request must preserve one assignment and one task. | Hestia presents the question and reply. Athena tracks the separate task. The original conversation remains with its author. |

### A document inside a restricted folder

Follow [role and resource inheritance](company-workspace.md#roles-and-resources). Resolve folder and file exceptions within each effective role. Use the strongest grant across roles. Hide restricted resources from discovery by default. Deliberately sending selected information in a [specific handoff](#a-handoff-that-needs-clarification) and granting [temporary Read](company-workspace.md#three-different-ways-to-help-a-colleague) have different effects.

| Resource | Sales role | Finance role | Person with both roles |
| --- | --- | --- | --- |
| Customer folder | Allow | Restrict | Allow |
| Visit notes | Inherit allow | Inherit restriction | Allow |
| Margin analysis | Explicitly restrict | Explicitly allow | Allow |
| Management assessment | Explicitly restrict | Inherit restriction | Restrict |

**Future check.** Remove the Finance role. The same person can still read the visit notes. The margin analysis must disappear from the content they can retrieve, including excerpts in search results, project context, historical versions and new model inputs. Recheck access when a queued job resumes. A shared Echo snapshot or a link to a file must never become an alternate route to restricted contents.

### A handoff that needs clarification

1. Max keeps his original task and thread. He delegates a separate inspection to Anna. Max can add a summary or selected information. Hestia scans the proposed content for potentially confidential information before Anna receives it. If anything is flagged, ask Max whether to **Leave out** the flagged material or **Send anyway**. Anna receives the task with the context Max chose in her own inbox thread.
2. Anna sends the inspection back with a question. Max owns it while he clarifies it. Anna’s question remains attached to that inspection.
3. Max answers. The inspection returns to Anna with the answer. A second round follows the same path. A retry of an earlier request must neither duplicate the inspection nor reverse a later handoff.

**Scope of the sharing exception.** Treat Max’s decision as applying to the selected content and recipient in this handoff. Anna can read what Max knowingly shared, including flagged passages if he chose **Send anyway**. The handoff itself grants no standing role or direct access to a linked source document.

**Future check.** Give Max access to the margin analysis and Anna only the Sales role. Include a margin figure in the thread. Test both choices. With **Leave out**, the figure must be absent from the shared context, including quoted replies and the model input for Anna. With **Send anyway**, Anna sees the shared figure. In both cases the original thread stays intact and Anna still cannot open the restricted analysis.

**Assignment.** If the intended assignee is unclear, the role lead owns the work until it can be assigned. If no lead is known, the administrator owns it. Use AI judgment informed by responsibilities, prior work and availability. Keep [assignment and access questions](employee-hestia.md#deferred-collaboration-decisions) separate.

**Administration check.** For a clear instruction to assign Sales, show the administrator the change and its inherited effects. Expect a Yes before applying it unless the administrator has explicitly relaxed this exact prompt. A No or an unanswered proposal leaves membership unchanged. With two employees of the same name and no other identifying information, ask which one first and change neither. An ordinary employee giving the same command has no administrative authority.

### Workspace transitions

| Event | Required behavior |
| --- | --- |
| Enable Agora | Establish exactly one administrator. Assign existing combined inbox threads to that person. Employees sign in for their individual views. |
| Lose contact with an enabled Agora | Pause operations that require Agora until it recovers. Keep inboxes separate. A failed discovery request or device handover cannot authorize a mode change. |
| Administrator explicitly disables Agora | Merge the inboxes and stop requiring employee sign-in. Retain the information, assignments and access rules unless explicitly purged. Existing restrictions are inactive in this mode. |
| Enable it again | Put the combined inbox under the administrator. Preserve prior records without silently restoring earlier inbox ownership. |

**Future check.** Start with two employees and distinct inboxes. Disconnect Agora, restart Hestia and try to open an assigned task. Expect a pause with no combined inbox. Reconnect and verify the original views. Then explicitly disable and re-enable Agora. Verify one combined inbox during the disabled period, one administrator afterwards and no lost history.

### Current code and implementation gaps

The following entries describe the personal installation and local directory. The opt-in [company pilot](company-pilot.md) adds a separate service boundary. [Role checks](../../apps/agora/access.mjs) filter the [employee projection](../../apps/hestia/company/sources.mjs) before it reaches the [assistant](../../apps/hestia/company/assistant.mjs). [Athena assignments](../../apps/athena/lib/delegations.mjs) move between two individual inboxes. [Chronos](../../apps/chronos/lib/employee-calendar.mjs) derives an assignee's calendar. [Mnemo](../../apps/mnemo/lib/company-review.mjs) invalidates an employee summary when its source changes. The employee gateway is the only supported entry to these operations.

- [Agora](../../apps/agora/server.mjs) exposes `GET /api/health` and private `GET /api/directory` and `GET /api/hierarchy`. The latter returns `{nodes}` from the [people index parser](../../apps/hermes/lib/contacts.mjs). The [inspector](../../apps/agora/inspector.mjs) shows contact groups. Employee invitations, roles, status, permissions, assignments and the administration graph still need implementation.
- [Chronos](../../apps/chronos/lib/sources.mjs) prefers Hermes for participants and falls back to Agora when Hermes is absent from discovery. Its historical `assignments.agora` key can identify multiple contacts. It cannot establish an employee’s identity, authority or task ownership.
- [Hestia](../../apps/hestia/server/index.js) returns the shared [thread list](../../apps/hestia/server/store.js) from `GET /api/state`. Search, direct thread reads, background jobs and inbox updates all need employee context. The current spin-off copies a thread. Cross-person delegation needs a separate operation. [Thread transcripts](../../apps/hestia/server/threadexport.js) assume a single human author. The [Echo export](../../apps/hestia/server/echo.js) identifies user turns without a workspace employee ID.
- [Athena’s tree API](../../apps/athena/lib/http.mjs) exposes workflow nodes and revisions. The pilot adds a revision-checked delegation endpoint to the Oater tree. [Mnemo queries](../../apps/mnemo/server.mjs), [Echo publication](../../apps/atlas/echo-publish.mjs) and [Ktesios file access](../../apps/ktesios/README.md) need a consistent policy for direct and derived content. Existing device or owner checks cannot express employee roles.
- [Atlas handover](../../apps/atlas/transfer-contracts.mjs) names an Agora data directory. Before enabling company transfers, verify that the mode, administrator, rules and assignments survive restart, backup and moving the service to another device.

**Evidence today.** See the [company pilot checks](integration-review.md#company-pilot) for the missing end-to-end coverage. [Agora tests](../../apps/agora/test/inspector.test.mjs) cover group membership, local reads and redacted traffic. [Chronos tests](../../apps/chronos/test/sources.test.mjs) exercise directory selection and participant matching. The [pilot tests](../../apps/agora/test/company.test.mjs) cover the implemented subset with synthetic employees.

## Learning from my work

**Decided on 12 December 2026.** [Daedalus](../../apps/deadalus/VISION.md) learns how to work with a person. That includes creating artifacts, thinking together, researching, asking questions, making recommendations and deciding when to propose work. Hestia collects the person’s actions and presents the choice to improve a type. Mnemo keeps the facts and decisions about the work itself.

### What counts as evidence

| Observation | What Daedalus should learn from |
| --- | --- |
| I say an introduction sounds too formal | Keep my words with the version I was reacting to. |
| I replace two paragraphs or delete half a draft | Compare the assistant’s draft, my edits and the version I used. Distinguish a changed fact from a writing preference. |
| I send the draft unchanged | Keep it as an example I used as written. One send does not establish a general rule about every choice in the draft. |
| I decide there is no need to send an email | Learn about when Hestia should propose an email. Avoid judging the writing from that decision. An unsent draft alone leaves my intent unknown. |
| The recipient praises the email | Leave their reaction in Hermes. Only my own feedback and choices count towards my preferences. |
| I say a research question helped me change direction | Keep the relevant exchange as an example of method, even if there is no file. |
| I edit an instruction or tell Hestia a change made things worse | Give the correction strong weight in the next approved round. That round may revise my edit. |

### From examples to active instructions

1. **Collect continuously.** Keep the examples and their context available alongside extracted observations. Preserve which person made each change and which version they saw or used. A thousand individual conclusions cannot substitute for comparing a thousand originals.
2. **Ask periodically.** Hestia shows sample counts by type. I decide whether there is enough evidence. A decline leaves examples available and instructions unchanged. The Echo polling interval is independent of this review.
3. **Run one approved round.** Review the selected type across original examples, individual observations, current instructions and manual corrections. Apply the revised instructions and show the changes in Hestia afterwards. One yes covers the update. A later round needs its own decision.
4. **Use the result.** Hestia needs the current instructions for the person, type and context. If one file branches excessively by audience, project or person, Hestia can suggest a split. Types and their instructions are data. Adding one should require no application release.
5. **Correct through use.** The user judges quality. Future examples, explicit feedback and manual edits inform the next round. Git history provides recovery. No separate automatic performance evaluation or rollback is planned.

An [Agora administrator](../../apps/agora/VISION.md) may initialize an employee’s preferences with a copy of the administrator’s instructions. Subsequent changes are independent. Keep the source examples with the original person. Approval to improve instructions does not authorize a message, a change to access permissions or a new fact in [Mnemo](#a-decision-changes).

### Current path and where it falls short

| Boundary | Implemented today | Gap |
| --- | --- | --- |
| Hestia → Echo | The [store](../../apps/hestia/server/store.js) keeps attributed versions. The [mail route](../../apps/hestia/server/index.js) records the sent version. The [export](../../apps/hestia/server/echo.js) publishes an artifact reference with a version number and a working link. The [renderer](../../apps/mnemo/lib/echo-render.mjs) preserves these fields. | The working link opens the latest version. Hestia supports `GET /api/threads/:id/artifact?name=…&v=…` for a specific version. The export includes bounded examples of Markdown and text versions. The latest version can differ from what the person sent. |
| Echo → Daedalus | The [consumer](../../apps/echo-consumers.mjs) reads [revision and diff pages](../../apps/atlas/echo-diff.mjs) every 15 minutes by default, filtering for Hestia. The [server](../../apps/deadalus/server.mjs) indexes artifacts by ID and user turns marked `artifactThread`. Its [evidence writer](../../apps/deadalus/evidence.mjs) keeps available versions and feedback separately from the generated page. | Hestia exports the most recent user edit of a Markdown or text file as a separate turn without that flag. Daedalus misses this edit record, unstructured comments without artifacts and structured send outcomes. It also removes a thread’s generated page when its last artifact disappears. |
| Daedalus → Echo | For a closed thread, [extraction](../../apps/deadalus/agent-default.md) asks for reusable style and method feedback. The server combines results in `Artifacts/Hestia/Pool.md` and publishes Markdown through [Mnemo](../../apps/mnemo/lib/echo-sources.mjs). | The generated pool can be overwritten. It provides neither a durable manual instruction file nor a review of original examples across threads. User turns in the same thread are not necessarily feedback on every artifact. |
| Daedalus → Hestia | The [Daedalus page](../../apps/deadalus/public/index.html) lists links from `GET /api/artifacts`. [Hestia](../../apps/hestia/server/runner.js) loads vault instructions. | The page shows decision counts. Per-person artifact counts, improvement proposals and approved instruction revisions remain open. |

### Verification and remaining choices

The [Daedalus replay tests](../../apps/deadalus/echo.test.mjs) use a synthetic Echo feed to verify that two user comments survive an artifact revision and restart, replaying the same comment ID adds no duplicate and assistant, system and recipient records stay out of the feedback. They also check removal of the final artifact. See [Hestia export tests](../../apps/hestia/test/gtd-cutover.test.mjs) and [mail version tests](../../apps/hestia/test/app.test.mjs) for upstream evidence.

**Future acceptance checks**

- Compare short updates where I cut the introduction with first-contact emails where I add context. Check that the round can recover both patterns from the originals even if the individual observations all say “edit the introduction”.
- Decline a round, then approve a later one. Verify the original examples remain available, the manual edits are considered, the revised instructions reach the next relevant Hestia thread and I see the change afterwards. A replay of the same approval must not run a second round.
- Add a research example without a file. Verify it is available for that type. Initialize a colleague from my instructions and check that their subsequent corrections do not alter mine.

**Open choices.** The review interval and how to count one sample across several revisions still need decisions. Daedalus may retain independent examples when [Ktesios retires working files](#keeping-useful-files). How to handle explicit erasure of the source evidence remains open.

## Keeping useful files

**Decided on 12 December 2026.** [Ktesios](../../apps/ktesios/VISION.md) maintains the active collection. Consider files from Hestia and Hermes and use the context to judge what is worth filing. Choose descriptive names and a conventional folder hierarchy that people can navigate without Atlas. The [earlier proposal](../Ktesios%20-%20file%20storage.md) contains additional recovery and retention ideas that were never adopted.

### A signed contract arrives

1. Hermes keeps the correspondence and makes the attachment available to Ktesios. Ktesios identifies the signed contract as useful and files it somewhere understandable, for example `Customers/Example/Contracts/2026 Service Agreement.pdf`.
2. Hestia can find the working file or refer to the exact revision received. A later rename should preserve both links. In the [email workflow](#an-email-changes-my-work), Athena independently evaluates whether the delivery resolves a wait.
3. Mnemo keeps the agreement’s meaning in its own Markdown. [Daedalus](#learning-from-my-work) can keep its own drafts and examples. Clearing the working folder must not erase the other apps’ records.
4. A temporary screenshot from Hestia deserves a different decision. Skipping automatic filing and deleting the only copy are separate actions.

### Where a file goes

| Example destination | Intended behavior |
| --- | --- |
| Hub | Authoritative working folder containing the complete active collection. Local edits here affect the current file. |
| Google Drive | One-way copies of selected files, such as important documents and things to print. |
| SharePoint | A safety copy of the active collection. Changes on this copy do not flow back. |
| Separate archive, for example another SharePoint folder | Receive files leaving the active collection under the configured cleanup policy. Keep archive contents separate from the current safety copy. |

These are configurable examples. A later publication may overwrite edits to one-way copies. Keep separately shared working documents outside that process. Multiple destinations supply redundancy. Ktesios has no separate backup and disaster recovery mandate.

### Cleanup and sharing

Ktesios proposes candidates automatically. Hestia can present the list at the next user-initiated update, explaining why each file was selected and where it would go. Opening an update presents the decision. It does not authorize removal.

| Decision and archive state | Expected behavior |
| --- | --- |
| No answer yet | Leave the file active and the decision pending across updates and restarts. No timeout. |
| Keep | Close the proposal and leave the file in place. |
| Remove, no archive configured | Move the file to recoverable trash. |
| Remove, archive configured but unavailable | Keep the file active and wait for the configured destination. Never fall back to trash because of an outage. |
| Remove, archive available | Verify that the selected revision arrived before removing it from the active collection. |

For a delivery to another person, including a colleague, Hestia needs explicit approval. Support a specific attachment revision, a download link, continuing folder access and an editable shared document. Hermes delivers messages. Ktesios supplies the file or controls access. Apply [Agora’s file and folder permissions](#a-document-inside-a-restricted-folder) with inheritance and exceptions. Giving someone a file identifier alone must never grant access.

**Collaborative editing.** Create a separate editable copy for the approved audience. The primary remains authoritative. Routine publishing must skip that copy. Hestia brings edits back only on request. This is a deliberate import, independent of automatic one-way publication.

### Current implementation and gaps

- **File catalogue.** [Ktesios](../../apps/ktesios/catalogue.mjs) owns a Markdown proxy per eligible current file. The storage scan repairs its tree and caches local descriptions by revision and path. Before publication the director refreshes `apps/ktesios/Files/` from that owner. [Mnemo](../../apps/mnemo/lib/echo-layout.mjs) copies the tree into Echo without opening originals. The private revision index stays local. [Proxy tests](../../apps/ktesios/test/proxies.test.mjs) cover repair, revision changes, moves, trash, restore and matching Echo output. [Parser limits](../../apps/ktesios/README.md#file-proxies) apply to image-only and unsupported material.
- **Primary files.** The [store](../../apps/ktesios/store.mjs) manages a single local working folder, rescan, file IDs, immutable revisions, trash and restore. The [explorer](../../apps/ktesios/public/app.js) offers direct management. [Atlas handover](../../apps/atlas/transfer-contracts.mjs) moves the service only. It leaves the working folder, catalogue and history on their device. Moving an app therefore does not establish a new primary collection.
- **Hestia artifacts.** A user can save a shown version through [Hestia](../../apps/hestia/server/ktesios.js) using a relative destination. [Ktesios](../../apps/ktesios/server.mjs) accepts `POST /api/files?path=…` and returns an ID, path and revision. `GET /files/:id` follows the current file. `GET /files/:id/versions/:revision` retrieves that retained version. These are private reads, with no external sharing grant.
- **Hestia uploads.** The [Echo consumer](../../apps/echo-consumers.mjs) checks Hestia by default every ten minutes. [Filing](../../apps/ktesios/filing.mjs) assesses upload metadata and conversation context, then uses `Hestia/<attachment ID>/<filename>`. It verifies the stored revision, records a receipt and requests cleanup from the [source device](../../apps/hestia/server/attachments.js). This removes a temporary duplicate after transfer. Automatic folder organization and the pending cleanup decisions above are still missing.
- **Other inputs and destinations.** [Hermes](../../apps/hermes/server.mjs) exposes mail attachments, but the filing consumer only follows Hestia. Automatic selection of finished Hestia work and Hermes attachments, secondary destinations, separate archiving, team permissions, approved sharing and configuration through Hestia remain gaps.

### Verification

The [interrupted filing test](../../apps/ktesios/test/filing.test.mjs) moves and edits a saved file before Hestia receives its location. On restart the original revision still matches the receipt and the current file holds the edit. See also [source cleanup](../../apps/ownership.test.mjs), [Hestia version selection](../../apps/hestia/test/ktesios.test.mjs), [storage failures](../../apps/ktesios/test/store.test.mjs) and [HTTP access](../../apps/ktesios/test/server.test.mjs).

**Future acceptance checks**

- Deliver the same contract twice from the same message. Find one useful file on disk without running Atlas. Select it for printing and verify the Drive copy. Edit only that copy and verify that the primary is unchanged.
- Leave a cleanup question unanswered through another update and a restart. Confirm the file stays active. Choose **Keep** and verify the proposal closes. A stale answer must never remove a newer revision or a replacement at the same path.
- Approve removal with no archive and restore the file from trash. Repeat with an offline archive. Verify the file stays active and out of trash until the archive returns and the selected revision is verified.
- Edit a shared proposal and run a normal one-way update. Check that the collaborator’s changes survive and the primary is unchanged. Ask Hestia to bring the edits back and verify the primary reflects them.
- Approve sending revision one, then save revision two. Verify that only revision one reaches the recipient. Check that the folder and file exceptions apply to the link and its contents.

## Browsing alongside Hestia

[Odysseus](../../apps/odysseus/VISION.md) owns the tabs and their arrangement. [Hestia](#working-through-the-hestia-inbox) owns the thread and the work the user has authorized. [Athena](#maintaining-a-workflow-through-hestia) supplies project context and action status. Changing an action’s status can retire a tab. Closing a tab by itself says nothing about whether an action is complete.

### Intended behavior

Suppose I ask Hestia to research an application. I give it a tab from my laptop, leave it working on the Hub, then return to finish the application.

1. **Identity.** A handed-off tab normally keeps its current account. For a fresh task prefer a dedicated Hestia account for that site when available. Stay within the accounts and access granted to this person and task. If the required identity is unavailable, surface that problem before continuing under another account.
2. **Control.** Hestia can keep working with the laptop off. Reopening Odysseus fetches Hestia’s current tabs and state. A busy tab is watch-only. Allow takeover once idle and invalidate Hestia’s old control handle. Switching spaces or reconnecting must never transfer control by itself.
3. **Approval.** Research and filling fields can proceed within the authorized work. Stop before a payment or delivery to another person, including a final submission, publication or invitation. Check what the action does, including implicit delivery. Keep [Send in Hestia](#communication-through-hestia), [calendar confirmation](#keeping-the-calendar-current) and [file sharing approval](#keeping-useful-files) effective even if the page offers another way to act. A browser session cannot bypass them.
4. **Organization.** Group and order tabs by related content, thread and project. A manual move overrides subsequent automatic placement for that tab until I request a full reorganization. That request changes layout only. Use eligible before-and-after arrangements as examples for [Daedalus](#learning-from-my-work) under its ordinary improvement rules.
5. **Completion.** When Athena marks the associated action done, archive its finished pages, including manually moved ones. Protect pins, active tabs and unsaved work. Independent short-lived pages can retire when their purpose expires. On resumption, recover only useful context and avoid opening duplicates.

### Privacy and knowledge

Exclude incognito and sensitive visits before saving local history, restorable sessions, archives, synchronized data or learning examples. Filtering at Echo publication alone is too late. For ordinary pages, keep visit records in Odysseus and Echo. Only extracted knowledge belongs in [Mnemo’s active notes](#keeping-knowledge-useful-beyond-atlas).

**Open design questions.** How does Odysseus recognize a sensitive visit before persistence? How should it detect unsaved work and resolve a tab linked to several actions? How should a remote session preserve identity and recover a busy tab after a disconnect? Automatic revisiting of sources for extraction is still exploratory.

### Current implementation and gaps

- **Tab lifetime.** The [model](../../apps/odysseus/src/main/state.js) and [desktop process](../../apps/odysseus/src/main/main.js) archive stale normal Home tabs at startup and every ten minutes. The default threshold is twelve hours. Zero disables it. Pins, active tabs, split views and Hestia tabs are protected. The timer has no unsaved-work check, project association or knowledge of completion. Contextual grouping, manual placement protection, full relayout, thread reconstruction and layout feedback to Daedalus remain gaps.
- **Control.** [Hestia’s local link route](../../apps/hestia/server/index.js) uses `POST /api/browser/open` to open a Home tab. [Thread tools](../../apps/hestia/server/apptools.js) use `browser_tabs` and `browser_navigate` through the [client](../../apps/hestia/server/odysseus.js) and [local control service](../../apps/odysseus/src/main/hestia-control.js). A tab can move between spaces with the same live page. Return to Home immediately revokes the handle and stops pending navigation. The connection requires both processes on the same machine. This interface lacks remote control, idle-only takeover, page interaction and approval handling for the proposed actions.
- **Persistence.** [Atlas sync](../../apps/odysseus/src/main/datasync.js) shares pins, settings and encrypted logins. Session and history files are saved under `devices/<device>/odysseus/`. Chromium cookies stay on the device. Saved data does not provide a running Hub browser or select a task-specific account. See the [browser architecture](../../apps/odysseus/docs/architecture/overview.md).
- **Exposure.** [Echo collection](../../apps/mnemo/lib/echo-sources.mjs) renders history, archive entries and pins under `Browsing/`. It strips URL credentials, queries and fragments. Titles and paths can still reveal a visit. There is no end-to-end exclusion for sensitive browsing or incognito in this flow.

### Verification

Current coverage includes [tab state](../../apps/odysseus/test/state.test.mjs), [device sync](../../apps/odysseus/test/sync.test.mjs), [live handles and revocation](../../apps/hestia/test/odysseus.test.mjs) and [Echo URL filtering across all three sources](../../apps/mnemo/test/echo-sources.test.mjs).

**Future acceptance checks**

- Move a research tab, reorganize automatically twice and check it stays put. Request a full layout and verify it becomes eligible again. Move it manually once more, finish its action and replay the completion. Expect one archive entry. Repeat with pinned, active and unsaved tabs and expect each to stay open.
- Start fresh with two available accounts, then hand over a tab signed in as the other account. Verify the correct identity in each case. Disconnect the laptop while Hestia works. Reconnect, watch, try takeover while busy, then take over when idle. Expect one current page and no further control through the old handle.
- Prepare an application with a saved payment method. Reach both the payment step and the final submission in separate trials. Verify neither proceeds without its own user decision, including after a reconnect.
- Visit a distinct test page in incognito, then a sensitive page in an ordinary window. After close, restart and sync, verify neither visit appears locally, on a peer, in Echo, in Mnemo or in Daedalus examples. Include an ordinary control visit to check the pipeline ran.
