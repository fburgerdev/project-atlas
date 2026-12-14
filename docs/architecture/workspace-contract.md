# How Atlas earns trust across apps

These workspace decisions include the company extension of 14 December 2026. The [interaction map](interactions.md) describes the individual journeys. The implementation notes below distinguish what a chat can rely on today from behavior that still needs work.

## Two ways work reaches an app

In a company both paths preserve the workspace, acting employee or authorized service, source and current access. The [inbox](employee-hestia.md#three-ways-apps-cooperate) carries questions and results to individuals. Delivery of a question never implies a Yes.

| Path | Who acts | What Hestia can tell me |
| --- | --- | --- |
| Direct instruction | Hestia calls the app that owns the state. For “Create project Pilot”, Athena validates the change and returns the result. | Report the result the owner confirmed. Distinguish an accepted request, a completed change and an unknown outcome. |
| Background review | Each owner reads new evidence on its own schedule or when requested. It applies the rules for that kind of evidence. | Leave routine changes inspectable. Ask about ambiguous intent or a decision that needs approval. |

Mnemo participates in the second path twice. Its code turns eligible app data, including saved Hestia conversations, into Echo. Atlas publishes the snapshot. Mnemo should then read changes in Echo to maintain active knowledge, both on schedule and when I press **Update Brain** in Hestia. Athena can independently use the same published conversation to update its tree. Neither app needs to wait for the other to interpret it.

A new Mnemo note derived from that conversation can appear in the next Echo. Preserve attribution so a summary, assistant suggestion or regenerated note never becomes a second instruction. Keep the existing [privacy](interactions.md#privacy-and-knowledge) and [access rules](interactions.md#working-together-through-agora) on all paths. A restricted source can require a direct authorized read, as with [scoped mail](interactions.md#communication-through-hestia).

## A project request during an outage

1. I say “Create project Pilot” in Hestia. The direct call cannot reach Athena. Tell me what failed and how recovery works. For example, “I couldn’t reach Athena. Your request is saved in this thread. Athena can pick it up after the next update when it reconnects.” Only promise what the saved record and the available recovery path support.
2. Echo includes my attributed instruction. Athena resumes from its last processed revision, checks for an existing result and any later decision, and creates the project once if the instruction is still current. Follow the [first action rule](interactions.md#pausing-and-resuming-a-personal-project).
3. If Athena had committed before the response was lost, reuse that result. A successful direct call followed by Echo review must also produce just one project. Match the originating instruction to the owner's recorded effect. Two different requests can deliberately use the same project name.
4. I can check the result, why it happened and anything still pending in Hestia or Athena. A successful Echo publication proves only that the snapshot was published.

**Conflicts.** A clear user decision takes precedence over inference, independent of processing order. If I cancel Pilot, an older email arriving later cannot reopen it. A genuinely new, contradictory development deserves a question in Hestia. If I explicitly reverse my decision, follow the new one. Check source, scope and decision time before relying on the order in which records arrived.

**Delivery is different.** A saved “send this” conversation never substitutes for [Send in Hestia](interactions.md#sending-a-message). If a response goes missing after Send, check the provider for evidence of delivery first. If delivery is confirmed, show the result and stop. If it is still uncertain, explain the risk of a duplicate and ask before attempting another send. Keep the original account, recipients, content and attachments visible. Recovery for other operations needs its own evidence and approval rules.

## Every decision includes a recommendation

**Product decision.** Whenever any Atlas app asks a person to choose, give a specific recommendation before the answer and briefly explain why. In a batch, make the recommendation clear for each choice. If evidence is insufficient, recommend a concrete next step such as checking a particular source or leaving the current state in place until a specified fact is known. Keep uncertainty visible. Asking someone to supply a missing fact requires no invented answer.

For example, “I’d keep the wait open. The supplier sent a draft and we need the signed agreement. Keep waiting or close it?” If there is no identifiable commitment or decision, [resolve the missing context](interactions.md#working-through-the-hestia-inbox) before interrupting the person.

Preserve each recommendation as shown, its reason and the evidence available at that point. Link the person's response to the version they saw. Keep the original advice when a correction leads to a second recommendation. Record what actually happened separately when known. A recommendation carries no authority to act. Dismissal, silence and a request for explanation convey no decision.

[Daedalus](interactions.md#what-atlas-learns-in-hestia) can then compare initial advice, corrections and outcomes across comparable cases. Count a decision once across retries. Distinguish an initial miss from agreement after discussion. Agreement measures alignment with the person. Check outcomes separately to judge whether the advice worked.

## Permission to do more

Separate [authority from autonomy](company-workspace.md#what-decides-whether-an-action-can-happen). An employee controls their own Hestia prompts within existing authority. An administrator can also relax a specific administration prompt. Recheck the underlying access on each operation, including delayed jobs. Losing access takes effect even when an approval still exists. Keep an authorized exception distinguishable from a standing grant.

Repeated approvals give Hestia a reason to suggest a narrower set of prompts. Show the exact proposed action, when it applies and what will still require approval. Keep the existing rule until I explicitly accept the proposal. Silence, dismissing the suggestion, approving one task and granting a one-off exception leave the standing rule intact.

For example, authorizing preparation of a particular recurring report for one project would leave other reports and projects unchanged. Sending that report would still need Send. A learned preference in [Daedalus](interactions.md#learning-from-my-work) cannot grant permission. The same scope must hold after a restart, a handover and a background review.

## Inspecting and reversing changes

I should be able to ask Hestia, “What did Atlas change automatically for Pilot since yesterday?” Each owner should be able to show the relevant changes, what triggered them, whether I approved them, the result, the current state and what can be reversed. In a personal workspace I can also inspect that app directly. Company employees need an authorized account of the change inside Hestia. [Utility inspectors](utility-inspectors.md) help me build confidence until I rarely need to open them. Keep these views available even then.

For “Undo those changes”, identify the affected records across apps and check for dependencies and later edits. Explain concrete risks and offer a smaller correction through the owners’ normal APIs. For example, reopening a wait might leave a review task and its deadline in place. If I still want the wider reversal, carry it out wherever technically possible within my access. Preserve unrelated work and report what succeeded, what remains and why. A delivered message cannot be unsent by restoring a database. Any corrective message needs its own approval.

## Evidence and gaps today

| Boundary | What exists | What still needs work |
| --- | --- | --- |
| Hestia → Echo | [Committed records](../../apps/hestia/server/echo.js) carry IDs and authors. Saves signal Atlas. [Mnemo renders the snapshot](../../apps/mnemo/lib/echo-run.mjs) and [Atlas publishes it](../../apps/atlas/server.mjs) separately from knowledge filing. | Surface whether a particular instruction was exported and processed. A thread save or brain update alone cannot establish that. |
| Echo → Mnemo | [Update Brain and scheduled reviews](../../apps/hestia/server/extract.js) process [selected Echo changes](../../apps/mnemo/lib/knowledge-echo.mjs) using a saved revision and page continuation. | The first revision establishes a baseline. Selected owner records supplement thread and mail extraction. Check [recovery](../../apps/hestia/test/brain-recovery.test.mjs) and verify real filing quality separately. |
| Hestia and Echo → Athena | [Direct actions](../../apps/hestia/docs/athena-gtd.md) include wake, defer, simple project instructions and first-action answers. The [owner](../../apps/athena/lib/gtd-owner.mjs) matches saved turns and answers to [Echo evidence](../../apps/athena/lib/echo-client.mjs). | Complex requests still rely on review. A first import pins its first known publication. Recovery cannot guarantee coverage of older requests or every later conflict. |
| History and approval | [Athena’s inspector](../../apps/athena/lib/inspector.mjs) can show individual assessments. [Other apps](utility-inspectors.md) expose different slices of state. | Cross-app history and undo, a shared way to inspect approved exceptions and consistent enforcement of their scope. The local API journal alone cannot reconstruct these. |

**Executable example.** The [recovery test](../../apps/hestia/test/athena-recovery.test.mjs) starts with an initialized Athena, saves a Hestia instruction during downtime, publishes to a local Echo repository, interrupts assessment and publishes a later knowledge note. After restart the user turn results in one project. The inspector connects the decision to its reason and follows subsequent changes to the item. The assessment is simulated. The [project journey](../../apps/hestia/test/project-journey.test.mjs) covers direct communication, first-action questions and offline replay. The [knowledge test](../../apps/hestia/test/mnemo-echo.test.mjs) exercises the separate review.

**Acceptance checks for future changes**

- Run the same instruction with a successful direct response, with a lost response after commit and with Athena offline. Replay Echo twice in each case. Find one project, one first-action question and an accurate status. Issue a second independent request with the same title and check that it survives.
- Cancel the project before the delayed review. Deliver older evidence, then a genuinely new conflict. Expect no silent reopening and one relevant question. Run scheduled and manual knowledge review over the same publication and verify that the generated note creates no new work.
- Lose a Send response and try both a confirmed provider result and an inconclusive search. Verify no second delivery occurs automatically.
- Approve one precise rule change. Try another project, a related action and another user. Each retains its original rules. Repeat after handover.
- Request a project-wide undo after a later manual edit and an external delivery. Inspect the warning and narrower option, choose the wider reversal and verify the resulting state in every affected owner. Repeat the request and verify it cannot reverse unrelated changes.
