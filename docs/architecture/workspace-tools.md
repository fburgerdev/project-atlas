# Workspace tools and editable instructions

A run starts with a task, the instructions for that task and access to a set of operations. The person who opens Hestia and the timer that starts Athena can both ask Athena to check incoming work. Athena owns the evidence checks, the tree and the receipt for each change. An extra model call does not create another owner.

## Where to change behavior

Edit `apps/<app>/Agent/AGENT.md` in the **data repository**. The app reads this entry point. Keep supporting Markdown beside it or in subfolders and link to it with relative paths. For example, Hestia can link to `Creating Artifacts/Writing.md`. Mnemo publishes the same relative structure under `Agent/Hestia/` in Echo. Put instructions specific to the GTD tree in `apps/athena/trees/GTD/AGENT.md`, published as `Agent/Athena/Trees/GTD/AGENT.md`. Athena's next review reads the app and tree entry points. Changing a guide does not replay processed messages or reopen a completed task.

[Atlas layout planning](../../apps/atlas/layout-data.mjs) moves a legacy app guide into `Agent/` on the next active Director checkpoint and seeds missing guides for installed apps from their defaults. If both files already exist, the new entry point wins and the old copy is preserved. The [GTD seed](../../apps/athena/gtd-default.md) belongs to Athena. The [mirror](../../apps/atlas/mirror.mjs) preserves the workspace guide folder when it copies a local profile.

The [reader](../../apps/agent-guide.mjs) takes an app ID from a fixed list. Atlas sets `ATLAS_GUIDE_ROOT` to this instance's data checkout under `apps`. With a separate runtime profile the workspace copy takes precedence. Outside Atlas, a caller can supply a local app data directory. Reads fall back to the legacy location until the new entry exists, then use the bundled default only if neither file exists. An existing guide must be a regular, unlinked, nonempty UTF-8 file of at most 64 KiB. Correct an invalid file before retrying. A structured review checks the app guide again after the model returns and rejects a stale answer.

| Run | Instructions it reads |
| --- | --- |
| [Athena](../../apps/athena/server.mjs) | Athena for each assessment, the selected tree for Echo and mail, and Chronos for calendar assignment. The dashboard shows the app and tree guides. |
| [Hestia](../../apps/hestia/server/runner.js) | Hestia for personal threads, action briefings, check-ins and digest work. Use `read_app_guide` for another app's current text, source and SHA-256 revision. The [brain update](../../apps/hestia/server/extract.js) reads Mnemo. |
| [Hermes](../../apps/hermes/lib/ai.mjs) | Hermes for incoming classification, outgoing requests and [contact corrections](../../apps/hermes/lib/contacts.mjs). |
| [Daedalus](../../apps/deadalus/server.mjs) and [Ktesios](../../apps/ktesios/filing.mjs) | Each reads its own guide when assessing closed conversations or deciding whether to file an upload. |
| [Employee Hestia](../../apps/hestia/company/assistant.mjs) | In the company store under `apps/agora/Company`, load `AGENT.md` and `Employees/<id>/AGENT.md`. Personal workflow preferences take precedence within the employee's access. The pilot also supplies permitted activity guidance. |

The guide explains how to judge the evidence. Code still checks identity, permissions, source eligibility, confirmations, valid changes and replay. Changing instructions cannot confer access or approve a send. A request for a decision includes a recommendation and reason.

## Which operations a run can use

The [catalog](../../apps/workspace-tools.mjs) defines names, input schemas and projections. A caller binds the handlers available to that run. It chooses the instance, data source, account and cancellation or access check. The model cannot supply these as additional parameters. The catalog runs the supplied access or cancellation check before invoking a handler and again before returning the result. Losing the response does not undo a change already committed by an owner. Check its receipt before retrying.

| Caller | Available operations from this catalog |
| --- | --- |
| [Personal Hestia](../../apps/hestia/server/apptools.js) | `list_work`, `work_questions`, `read_app_guide`, `review_work_mail` and, with Chronos connected, `find_calendar_entries`. Claude uses the MCP adapter and Codex uses [dynamic tools](../../apps/hestia/docs/providers.md). |
| [Personal review threads](../../apps/hestia/server/review.js) | Bind only `athena_question` for the current question, `hermes_contacts` for the current sender batch or `calendar_assignments` for the remaining dates in this conversation. The calendar review uses `assign_events` and disables ordinary calendar writes. Check the thread on each call. Answers and corrections still require a user decision and current revisions. |
| [Personal calendar filing](../../apps/hestia/server/google.js) | With Chronos enabled and filing available, `calendar_entries` reads canonical rows with IDs and flexible dates. Employee searches stay confined to the employee projection. |
| Athena timer | Calls `review_work_mail` as part of the owner round. Hestia calls the owner over HTTP and reads its own authorized digest. Both reach the same mail review. |
| [Athena Echo assessment](../../apps/athena/lib/echo-client.mjs) | An eligible Hestia user turn or answer can request `list_work`, `work_questions`, `find_calendar_entries` for attached dates, or `search_knowledge` through the configured Mnemo context reader. At most two reads per assessment, followed by a final decision. Mail assessment and correspondent messages receive no such tools. |
| [Employee Hestia](../../apps/hestia/company/assistant.mjs) | `list_work` and `find_calendar_entries` over the employee projection, `echo_find`, `echo_read`, `mail_read`, `working_file`, `propose` and optionally `calculate`. Only an administrator can propose a policy change. A proposal requires a separate authenticated decision. |

Work and calendar searches return up to 100 matching rows and a total. A blank query lists visible rows. An unavailable source must be investigated separately from an empty search. The employee pilot omits work search when Athena is unavailable and omits calendar search when assignments are unavailable. The scheduled model requests a read as structured JSON. The owner invokes the operation and passes the result back as evidence. Provider shell tools stay disabled during this review.

## Verification and remaining work

- [Review a delivery and a new request](../../apps/athena/test/work-mail.test.mjs) concurrently by timer and manual call. Check one resolution and one task. Change the guide, revoke the grant and replay the message.
- [Compare tool results](../../apps/athena/test/workspace-tools.test.mjs) and reject extra parameters, unbound operations and excess calls. [Cancel a provider call](../../apps/hestia/test/providers.test.mjs) and [revoke employee access](../../apps/agora/test/company.test.mjs).
- [Edit a workspace guide](../../apps/atlas/test/workspace-model.test.mjs), [mirror a stale profile](../../apps/atlas/test/mirror.test.mjs) and [check paired tree precedence](../../apps/athena/test/tree.test.mjs).

Specialized thread, calendar and delivery tools still have separate adapters. Some judgment remains in app prompts. The revision is available at read time. Recording all relevant revisions with each recommendation and offering improvements to existing guides in Hestia's inbox remain open. Cross-device tests with live mailbox grants are still needed.
