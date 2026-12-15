# Hestia and the GTD tree

Opening the Athena drawer tab or switching outline slides fetches the current outline and next actions again, including keyboard and swipe navigation.

Ranked areas follow their current sibling order in Athena. The horizon summary supplies goal descriptions and identifies which areas carry a rank.

Athena owns the ordered GTD nodes. Hestia reads `GET /api/trees/gtd` for the outline and project context. It reads `GET /api/next-actions` for active actions. A wake or defer click submits the corresponding Athena action with the Hestia thread ID. A pending wake survives a lost response and retries with the same identity. Wake opens or resumes the associated thread. Defer on a linked action preserves its identity and deadline. Neither click completes the action.

Ask Hestia to check work mail. The [review tool](../server/apptools.js) calls the same owner check as scheduled maintenance, then retrieves a digest under Hestia’s own access. It can show a resolved wait and the resulting action together. An instruction to correct the due date reaches Athena through Echo.

The background host reconciles clarification conversations from `GET /api/waiting/work`. Hestia opens with a recommendation and uses [review tools](../server/review.js) to check the latest question and save the answer. Echo receives the final attributed answer once. The first completed advice after reading a question is recorded separately as system context bound to that revision. Daedalus can compare advice, the answer and Athena’s eventual outcome. Discussion and tentative replies in that thread stay out of the GTD instruction feed. The brain update files durable context under `Core/Context/` and uses Chronos for calendar work.

When I delete an unanswered question, Hestia keeps a [dismissal receipt](../server/dismissals.js) in the portable inbox data while the same question remains outstanding. Echo carries the user’s dismissal with the request and thread identifiers, a fingerprint of the question, and the time. It contains no question text, chat history or answer. Athena checks the fingerprint against its current question on the next Echo review. Deleting a conversation does not grant permission to edit the tree. Closing it with Done keeps the conversation and sends no answer.

A standalone instruction such as “Create project Pilot” uses `POST /api/instructions`. Hestia saves the original turn first. The same endpoint accepts the answer to an Athena first-action question. A response confirms the project ID, state and revision. If confirmation is lost Hestia reports uncertainty. A later Echo review can recover the instruction by its saved ID. See the [two-device journey](../test/project-journey.test.mjs) and [Athena owner](../../athena/lib/gtd-owner.mjs).

Atlas reads Hestia's loopback `GET /api/echo/export` directly for each publication. The response has version 1 and a records array. Records carry stable IDs, thread IDs, text, source `hestia`, and author `user`, `assistant` or `system`. Clarification answers also name their source and request ID. The exporter selects persisted messages, saved notes, explicit confirmations and user edits to shown text files. It skips copied history, worker threads, automated startup prompts, tool data and unsubmitted input. Saved secret values are redacted before serving. Thread, edit and answer saves notify Atlas through `POST /api/echo/dirty`.

See the [export implementation](../server/echo.js), [Athena client](../server/gtd.js), [action handlers](../server/nextactions.js) and [filing policy](../server/policy.js).

### Replaying older conversations

A migrated Talos builder can carry a deferral flag from retirement. Hestia excludes
that flag from Athena click replay, Next Actions and brain transcripts. New user
messages or notes on the conversation still count as filing input.

For an already filed **Send and done** conversation with a one-line overcount,
Update Brain checks the complete message log, timestamps and final saved prompt.
It backs up the original thread metadata in the device-private
**thread-count-backups** folder before correcting the message counts. The filing
checkpoint stays unchanged. Ambiguous histories stay pending. See the
[handover recovery test](../test/brain-recovery.test.mjs) and
[replay checks](../test/gtd-cutover.test.mjs).
