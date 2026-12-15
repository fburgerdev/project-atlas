# Athena

At 40,000 ft, each cause holds its three-to-four-year vision. At 50,000 ft, keep life purpose, principles, ranked causes and explicitly unranked causes. Events may belong directly to a cause. Area priorities and goals remain at 30,000 ft.

See the [Athena vision](VISION.md) for the intended automation rules and the [interaction map](../../docs/architecture/interactions.md#maintaining-a-workflow-through-hestia) for current coverage.

Athena owns the ordered GTD and Oater workflow trees. Athena also stores productivity events. Chronos manages private events and publishes both lists.
The [server](server.mjs) listens on loopback port 4760 by default. The [dashboard](lib/dashboard.mjs)
at `/` and `/dashboard` displays the canonical Athena GTD tree and rereads it every
minute while visible. Refresh joins the scheduled Echo check. Paired owners can view
and refresh it with their verified Tailscale identity (`ATHENA_OWNER_LOGIN` for a
manually configured login). Tree command APIs stay local.

The default view shows current work. Switch to paused projects to see them
with their parents or to Everything to include calendar and completed items.
Echo and Hermes show separate checks and the previous success after a failure.
The latest tree change compares observed snapshots. For an individual decision
and its affected items see the inspector.

A paired bootstrap Hub can import the local Mnemo seed without a running
Mnemo server. For later context lookups it asks the original Director through
a private, handover-bound search. The Director returns up to five Core
snippets. An unavailable Director leaves the review pending.

Use **Review the tree** to inspect structural issues and waits referencing projects outside their current branch.
Filter by action, pause, person, event or follow-up date. These views preserve the saved order and make no corrections.
The [data guide](DATA.md) explains ownership, storage, fields and recovery.

## From a Hestia instruction to the tree

A standalone user instruction such as “Create project Pilot” can go directly
to `POST /api/instructions` as a [saved Hestia turn](../hestia/server/echo.js).
The [parser](lib/project-request.mjs) deliberately handles a small subset of
instructions. Questions, quoted examples and complex requests require review.
A project created without an action starts paused. Athena publishes a question
with `firstActionFor` through `GET /api/waiting/work`. A Hestia answer of
`text` adds that exact action to the project. Choosing `keep` leaves it paused.

The same endpoint accepts these answers using their saved Hestia identity.
Both paths share the [owner](lib/gtd-owner.mjs) with Echo review. Replaying a
turn returns the current project ID, title, state and revision with
`replayed: true`. A reused ID with different input or a withdrawn question
returns HTTP 409. Two distinct instructions can deliberately use the same title.
The [journey test](../hestia/test/project-journey.test.mjs) goes through Hestia
and Athena and publishes Echo to a local repository.

[GTD project maintenance](lib/gtd-projects.mjs) runs on owner startup and tree
writes. When a project has no active next action, Athena marks it paused for
that reason and continues tracking waits. Adding an active action reactivates
only projects paused by this rule. Imported and manual conditions survive.
Existing projects do not generate a backlog of first-action questions.
The rule is confined to the personal GTD tree.

## Import and evidence

Athena pins the first available Echo boundary before it attempts to
[import the Mnemo graph](lib/gtd-graph.mjs). A failed import keeps this boundary
so later messages are still reviewed once Mnemo recovers. A blank workspace
with a responding Mnemo service and no legacy GTD files starts with an empty
graph. Incomplete legacy imports require repair. Existing nodes keep their IDs. Once imported, the dashboard and
workflow clients read the local tree even while peers are offline.

The [owner](lib/gtd-owner.mjs) checks on startup, every five minutes by default and on
dashboard refresh. Set `ATHENA_INTERVAL_MINUTES` on the owner to
change the interval or use zero for manual checks. Dashboard Settings shows the interval,
last check time and result. Concurrent callers share one reconciliation.
Atlas supplies the current opaque revision at `GET /api/echo/revision`. Athena pins
the target while consuming `GET /api/echo/diff?from=…&to=…` and persists the page
continuation alongside the processed records. A restart resumes that revision pair.
During an Atlas restart, Athena finishes the active record in each source
and stops before the next one. After 30 seconds it cancels outstanding
provider work. Uncommitted records retry from the previous cursor.
The [Echo client](lib/echo-client.mjs) supplies attributed conversation evidence to the
selected [model provider](../model-provider.mjs) on the machine running Athena. A paired standby reads the active
publisher through Atlas. It can read the local Mnemo checkout for clarification context.
The [workspace catalog](../../docs/architecture/workspace-tools.md) supplies bounded reads for eligible Hestia user instructions. The owner validates the decision. Mail reviews from Hestia and the timer read the same Athena and tree guides. Edits apply on the next assessment.
User turns marked as coding threads get a no-change receipt without a model
call. Previous clarification requests for these turns stay in Athena's history
and no longer appear in Hestia's waiting work.
The Athena diff includes Hestia user turns and answers, plus incoming and sent WhatsApp
messages from Hermes, in event order. The first indexed publication honors the previous
Echo boundary. Thread renames and delivery receipts do not replay old instructions.
Incoming Echo messages can resolve a matching wait. Other changes from a correspondent
still require a decision. Professional mail has a separate, narrower rule on the original.
A clarification requests targeted context before creating a card.
Hestia displays the pending requests from `GET /api/waiting/work`. Athena consumes replies
to its questions through Echo and applies waiting changes to its own tree.

Hestia's `review_work_mail` tool calls `POST /api/mail/review` with an empty JSON object.
It joins the scheduled round. The response reports each source's check status.
Hestia reads its own [digest](../hermes/docs/inbox-feed.md#professional-digest) separately.

After the first baseline, [mail request review](lib/mail-request.mjs) reads a new professional
Gmail or Outlook original even with no open waits. The current GTD guide informs both
the delivery check and the independent follow-up check. A clear request with an exact
quote becomes one short next action with an optional due date. Prefer an unambiguous
matching project or area. Without a project label, use the common parent of the waits
this delivery resolved, if there is one. Otherwise leave the action standalone.
A questionable request opens an inbox question. The mailbox, conversation and original
message identify the request across later edits. Recheck the original before committing.
See [mail replay and corrections](test/work-mail.test.mjs) and [live wait checks](test/waiting.test.mjs).

The same round checks [Hermes Waiting For evidence](lib/hermes-waiting.mjs) directly
at `HERMES_URL` (default loopback port 4950). Athena tracks the categorized inbox
cursor and each authorized Gmail account's cursor separately. For incoming deliveries
it reads the exact published messages and checks active person waits that predate
the message. A WhatsApp conversation already open on first sync can receive new
messages under the same item ID. Each wait sees only originals that arrived
after Athena observed it. Missing originals leave the cursor available for retry.
For incoming private WhatsApp messages, Echo can reuse a completed Hermes
review when the message and chat identities, sender, timestamp, exact text
and eligible wait rows match. Athena stores hashes for this check and writes
a separate Echo receipt. Earlier Echo processing never suppresses a review
of the original by Hermes. Both paths respect when each person wait was observed.
The dashboard reports source-specific failures and identifies polls where
Hermes withheld Gmail while other providers were readable.
Athena assigns short, temporary keys to the waits in each Codex call.
The response schema requires one decision per key. Athena restores the tree
identities locally and rejects incomplete responses before writing a receipt.
For Gmail and Outlook replies, Athena removes recognized quoted history and
discards summaries that could repeat it. Before closing a wait on such a reply,
Athena checks that wait alone against the current sender's words, without
the conversation subject, notes or first assessment.
For outgoing requests it consumes Hermes's open `asked` events and
acknowledges each event after its tree receipt is durable. Trigger waits stay separate.
Authentication codes are excluded from assessment. Scoped Gmail never passes through Echo.

Tree edits, evidence, outstanding questions and idempotent action receipts share the
atomically replaced `trees/gtd.json`. A failed model or context read leaves the revision
available for retry. Records already applied in that revision keep their receipts.
A manual tree edit during assessment makes Athena reassess against the new state.
Invalid model tree commands roll back together and leave a question for the
user instead of blocking subsequent records. Personal and unclassified WhatsApp
messages may supply evidence of delivery for a wait. They cannot create
new waits or prompt clarification cards. For professional WhatsApp requests,
Hermes supplies matching Echo IDs to avoid creating a second wait when the
other source catches up. See the [two arrival orders](test/chat-review.test.mjs).

## Local API

- `GET /api/trees` lists workflows. `GET /api/trees/:workflow` returns the definition,
  revision and nodes in sibling order. POST to the same URL with the current revision
  and a command. A stale revision yields HTTP 409. Commands are add, move, rename,
  remove and transition. State rules are defined in the workflow JSON.
  To correct an incorrect resolution, use a local transition command with
  the wait's ID, current revision and state "waiting". Only manual tree
  commands can reopen a resolved GTD wait. The original evidence stays
  visible and the correction time prevents older evidence closing it again.
- `GET /api/next-actions` returns available actions with id, text, show and project.
  A linked action also has a threadId. Opening work keeps it active.
  `POST /api/next-actions/wake` accepts id and threadId. `POST /api/next-actions/defer`
  accepts threadId, text, project and optional operationId. A retry of the same operation
  returns the existing action identity. A linked defer also sends the action id.
- Correct a deadline via an explicit instruction in Hestia or a revision-checked tree
  command with `op` set to `due`, the action `id` and `day` as YYYY-MM-DD or null to clear.
- `GET /api/dashboard` and `POST /api/dashboard/refresh` return graph, instructions,
  recent changes, connection status, settings URL and panel errors.

## Configuration

Start with `node server.mjs`. Set `ATHENA_DATA` or `ATLAS_APP_DATA` for service state.
The default is `~/.local/share/athena`. Startup supplies missing bundled definitions
in `workflows/` and adds missing GTD types to older definitions. `ATHENA_WORKFLOWS`
selects an external definition directory. Service endpoints use `ATLAS_URL` (default
port 4700) and `MNEMO_URL` (default port 4730).

An unmodified first-release GTD workflow permits actions and waits only at the
root or under projects. Startup verifies a device-local copy in
`gtd-before-area-parents.json` before enabling the current area parent for
both types. This upgrade skips customized and external workflow definitions.
An exact copy of the subsequent bundled workflow receives the manual wait
correction rule after verification of a local backup in
`gtd-before-wait-correction.json`.

Run the service as the user signed in to the selected provider. For Codex, Athena checks `ATHENA_CODEX_BIN`,
`APP_AI_CODEX_BIN`, Hestia's installed Codex CLI and then `codex` on PATH.
`ATHENA_MODEL` selects the model. The [tree store](lib/tree.mjs) and
[HTTP handlers](lib/http.mjs) implement optimistic revisions and loopback access checks.
