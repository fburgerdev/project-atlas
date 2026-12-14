# Hestia for each employee

**Company design, 14 December 2026.** Read alongside [identity and access](company-workspace.md). The [private pilot](company-pilot.md) has its own [employee store](../../apps/hestia/company/store.mjs). Keep the [personal thread store](../../apps/hestia/server/store.js) private. This page describes the intended experience and identifies the open implementation choices.

## The same Hestia on every device

An employee opens Hestia in a browser and gets the full experience, including Focus, their queue, spontaneous conversations, suggestions and tools. Each person can turn features on or off, change the interface, edit personal instructions and choose how much Hestia can do independently. Keep the queue, drafts, dismissals, notifications, working files and ongoing runs attached to that person across devices. Closing a suggestion affects only the intended person's inbox. Follow [ordinary inbox behavior](interactions.md#working-through-the-hestia-inbox).

A company overview opens from Hestia. It draws on authorized Atlas records and can offer a way into the relevant conversation. Changes happen through the responsible apps. A new task, clarification or proposed change belongs in an actionable inbox thread. Keep settings for configuration. The first overview sections and any transition away from an existing intranet remain open.

### Whose instructions apply

| Information | Place to maintain it |
| --- | --- |
| Company defaults for Hestia | Company Hestia `AGENT.md`, editable by the administrator |
| How this employee wants Hestia to behave | Their own Hestia `AGENT.md`, read alongside the company file |
| Learned guidance for a particular activity | Company and personal Daedalus instructions for that app and activity |
| Facts about the person that become useful | A small employee section in Mnemo when needed |
| What a role does and how to select someone for work | Company knowledge in Mnemo, located through Agora's `AGENT.md` |
| Permission to act on a resource or connection | [Agora and the owning app](company-workspace.md#what-decides-whether-an-action-can-happen) |

Personal workflows override company defaults. A request to “keep Friday mornings free of analytical suggestions” belongs in the employee's instructions. Avoid manufacturing a personal knowledge tree for every hire. Durable facts and reasons can live in Mnemo where useful. An instruction for this one conversation need not become a lasting preference.

Daedalus can initialize an employee from a copy of the administrator's instructions. Future changes are independent. Company improvement rounds may use existing personal evidence from people explicitly selected by the administrator. Personal instructions take precedence when both apply. Keep private examples out of published guidance. Role-specific artifacts are deferred.

## Three ways apps cooperate

| Path | Example | Recovery |
| --- | --- | --- |
| Authorized Echo view | Research the customer, find relevant decisions and understand earlier work | Show freshness. Rebuild from eligible sources and current grants. |
| Direct MCP call | Ask Athena to update a case or Hermes to send the approved reply | Use the owner's current response and recorded result. Apply [recovery rules](workspace-contract.md#a-project-request-during-an-outage) on timeout. |
| Durable inbox delivery | A colleague needs clarification, or Athena has a proposal | Identify the recipient, source item and decision. Reconnect or retry into the same thread without repeating the effect. |

For a current decision check the owner directly. Echo may lag the source. When the same instruction returns through Echo, reconcile it with the original effect. Preserve the person, workspace, source and decision time so a quotation or forwarded request never becomes a second instruction.

### What the agent can reach

Give each employee a sandbox with an ordinary filesystem. A logical example follows. The [data layout](data-layout.md#company-data) describes persistent records separately.

```text
Echo/              authorized, read-only view
Working Files/     persistent files available across this person's threads
Current Thread/    files and versions belonging to this conversation
Temporary/         disposable space for analysis
```

Search, scripts, calculations and document generation can run inside this boundary. Keep the server filesystem, complete repositories, Git history, other employees' work, secrets, unrestricted network access and internal app endpoints outside it. Use scoped tools for operations on live data. The personal coding environment's host privileges cannot carry over to employee sessions. Containers are one possible implementation. A separate app for building and running reusable automations is deferred.

**Projection.** Generate the employee's readable view before data reaches the model. A searchable folder lets the agent list files and run ordinary queries. Keep the complete company Echo on the server. No employee needs an independent Git clone. Materialized folders, filtered mounts and reuse of identical authorized content are implementation options. A role-only cache is insufficient when two employees have different inboxes, channels or temporary grants.

**Revocation.** Treat a changed grant as a reason to invalidate the old view immediately, independent of the Echo generation interval. Prevent a running or queued tool from continuing with stale authority. Renew the execution context when necessary. Rebuild indexes, links, folder maps and derived results with the same rules as source reads. If current access cannot be established, pause the affected operation. Test this with a lost device and an expired temporary grant as well as a role change.

**Files.** A generated spreadsheet stays traceable to its thread. The employee can reuse it later. Ktesios considers it automatically and decides whether it belongs in maintained storage. Filing it does not widen its audience. Check the destination before exposing a title, catalogue entry, summary or file. File delivery and cleanup remain separate [decisions](interactions.md#keeping-useful-files).

## When Hestia takes the initiative

Applications can wake a person's Hestia with a relevant event. Scheduled personal reviews can also look for work using that employee's authorized communications, commitments and outstanding actions. Deduplicate both paths. Once a person is selected for work, their Hestia prepares it with their instructions and personal artifacts.

A company background job has an explicit purpose and access scope. Mnemo can maintain shared knowledge and Athena can reconcile changes without pretending to be an employee. There is no unowned company Hestia inbox. Route questions to a real person's Hestia. The exact service identities and how administrators configure their scopes remain design work.

| Situation | Expected default |
| --- | --- |
| Assigned work needs research, calculations, a document or a reply draft | Prepare it automatically in the assignee's environment. Surface the result and remaining decisions. |
| Completing the work would change lasting records, commit funds or deliver something to another person | Obtain the applicable decision before the effect. An authorized preparation step cannot silently authorize delivery. |
| The employee explicitly authorizes a recurring category | Allow automatic completion within that exact scope. Keep results inspectable and the rule change reversible. |
| A genuinely new initiative outside existing instructions | Follow the [proposal rule](../../apps/hestia/VISION.md#when-hestia-takes-the-initiative). A short inbox proposal lets the employee decide. |

Keep already established automatic behavior, such as routine calendar preparation and clear Athena updates. Employees can independently relax prompts within their authority. Outgoing messages still require Send. Repeated approvals, another employee's choices or a company template cannot replace that decision. Any exception for unattended external delivery needs a separate explicit decision.

## Handing work to a colleague

A thread belongs to one person. **Threads cannot be shared.** There is no shared thread folder. Spin-offs and merging context within one person's conversations are independent of collaboration.

1. Anna asks Max to check a calculation. Athena records the delegated task. If the person is unspecified, use judgment informed by relevant responsibilities, prior work, capacity and availability. Keep one responsible individual. An unclear assignment goes to the role lead, or the administrator if no lead is known.
2. Anna chooses what context to pass. Hestia checks for information potentially confidential to the sender. Anna can omit it or deliberately include it for Max. Only the approved content arrives in Max's own inbox thread. No access to Anna's conversation or source files follows.
3. Max's Hestia prepares the calculation. If Max asks for clarification, responsibility returns to Anna until she answers. The same task returns to Max. Both people continue in their own threads.
4. The result reaches Anna's original conversation after the applicable approval. Keep task identity and history across retries. A stale delivery cannot undo a later assignment.

For a simple “let Max know the customer confirmed Tuesday”, direct informational delivery into Max's inbox is a useful optional extension. A specified workflow item always goes through Athena. See [the handoff checks](interactions.md#a-handoff-that-needs-clarification).

## What the brain carries forward

One company review can maintain company and role knowledge across authorized sources. Let a role publish useful guidance in a separately accessible folder where appropriate. For example, Sales can receive approved pricing guidance without getting the Finance calculations. A broader audience for derived content deserves its own check. If the intended disclosure is unclear, hold it and ask.

**Ongoing threads.** Treat an update as a checkpoint through the reviewed material. When a thread continues, review the new information with enough earlier context to understand it. A clear change of mind revises the current knowledge. A previous update never closes a conversation to future review. Keep scheduled review and **Update Brain** consistent.

**Exclusions.** Sensitive personal exchanges usually have no place in shared company knowledge. An employee can tell Hestia “don't use this for company knowledge” in conversation. Honor that request during subsequent reviews and rebuilds. Keep the original conversation subject to its own retention and access rules. Exclusion from knowledge cannot erase a delivered message or a historical backup.

**Proposed implementation.** Record the intended scope of an exclusion, such as a passage or the rest of the discussion. Track which source revisions supported a note. If someone later excludes a filed passage, identify affected notes and review the correction without destroying unrelated facts. Exact markers, handling of edited messages and the correction mechanism remain open. The [current extractor](../../apps/hestia/server/extract.js) already separates earlier context from fresh messages using a count. A count alone cannot identify edits to earlier material or support selective withdrawal.

## Deferred collaboration decisions

These questions were raised after the multiuser Hestia discussion. Keep them open during implementation. Earlier examples illustrate possibilities.

| Area | Agreed boundary | Still to decide |
| --- | --- | --- |
| Athena ownership | One company tree. Each task has one responsible person. A personal reminder can live in the same tree with its calendar entry assigned to that person. | Ownership of areas, projects and waits. Access when the assignee cannot see the parent. Whether assignment itself grants any rights. |
| Delegation | Use Athena for specified work and preserve the task through clarification. | Whether the requester sees the same action as a wait or gets a separate linked record. |
| Shared mailbox | Connection access controls who can read and use it. | Who handles a request, how long responsibility lasts and what happens if someone else answers first. |
| Chronos | Show assigned commitments to the appropriate people. | Visibility of availability and details, direct booking, invitation rules and personal calendars in a company deployment. |
| Conflicting knowledge | Investigate sources and ask through Hestia where needed. | Who has the final say across conflicting accounts. |
| Privacy | One administrator with company-wide authority. Employees work in separate environments. | Routine administrator visibility into sensitive personal material and safeguards when working as someone else. |
| Departure | Stop access and preserve records unless explicitly purged. | How to reassign work and whether a successor receives any working files, threads or preferences. |
| Joint editing | Maintain file authority and respect approved sharing. | Independent drafts, a common document or simultaneous editing. No shared editor or version store is implied. |
