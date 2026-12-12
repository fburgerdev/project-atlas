# How the apps work together

The [vision](../vision.md) describes the experience. This first map follows two interactions through their producers, owners and consumers. It covers part of the [app inventory](README.md). Use the [inspector catalogs](utility-inspectors.md) for individual operations.

## An email changes my work

**Intended experience.** Hermes reads a message, Athena updates the productivity tree and Hestia presents a relevant card. The user can act without copying the message between apps.

**Current behavior.** Consider a supplier sending a document that someone is already waiting for.

| Step | What crosses the boundary | Where a change matters |
| --- | --- | --- |
| Hermes publishes a message | Athena reads `GET /api/mail/changes` and uses `GET /api/mail/evidence` to retrieve the exact published messages for an assessment. Scoped Gmail requires the account grant and has its own cursor. | Check the [Hermes feed](../../apps/hermes/docs/inbox-feed.md), [Athena reader](../../apps/athena/lib/hermes-waiting.mjs) and [Hestia mail integration](../../apps/hermes/docs/hestia-via-hermes.md) before changing message identity or authorization. |
| Athena assesses delivery | A clear match can resolve an existing person wait. Uncertain evidence can produce a question tied to the row. Athena owns both the tree mutation and the outstanding question. | Check [evidence selection](../../apps/athena/lib/evidence.mjs) and [tree updates](../../apps/athena/lib/hermes-waiting.mjs). Chronos also uses active waits for follow-up dates in its [calendar service](../../apps/chronos/lib/service.mjs). |
| Hestia presents a question | Hestia reads Athena’s `GET /api/waiting/work` and matches cards by source and question ID. If Athena is unavailable, an existing question survives. | Check the [client](../../apps/hestia/server/athena.js) and [card reconciliation](../../apps/hestia/server/clarifications.js). A reply thread opened from Hermes is a separate interaction. |
| The user answers | Hestia exports the attributed answer with its question ID. Atlas publishes Echo. Athena reads the revision diff and associates the answer with its own pending question. | Check [Hestia export](../../apps/hestia/docs/athena-gtd.md), [Atlas publication](../../apps/atlas/echo-publish.mjs) and [Athena reconciliation](../../apps/athena/lib/gtd-owner.mjs). Scoped Gmail evidence stays on the authorized Hermes path. |

**Gap to examine.** Suppose the same email also asks for a review by Friday. Athena’s incoming mail assessment checks existing person waits. It returns immediately if there are none. A general mechanism for turning an unrelated new request into an Athena action card does not follow from this path. The current question cards address ambiguity about a wait.

**Evidence.** [Hermes replay](../../apps/hermes/test/feed.test.mjs), [Athena evidence](../../apps/athena/test/evidence.test.mjs), [Hestia questions during an outage](../../apps/hestia/test/waitingfor.test.mjs) and [answer attribution](../../apps/hestia/test/gtd-cutover.test.mjs) exercise individual steps. The [Echo ingestion test](../../apps/athena/test/echo-ingestion.test.mjs) uses Hestia and WhatsApp records with simulated assessments. A single email containing both delivery and a new request still needs its own end-to-end example.

## I ask Hestia to use another app

**Intended experience.** I can ask Hestia to take an action in context. The app responsible for that action carries it out.

**Current example.** I ask Hestia to schedule time. The [Hestia calendar client](../../apps/hestia/server/chronos.js) discovers Chronos through Atlas or a configured address, reads `GET /api/entries` and submits calendar changes through authenticated `POST /api/mutate`. [Chronos](../../apps/chronos/lib/service.mjs) owns calendar entries and Google synchronization. Hestia can queue a filing request for retry. Queuing a request gives no guarantee that Google has accepted the change.

**Impact and evidence.** A change to request identity, authorization or retry behavior affects both apps. A discovery change also touches Atlas. The [calendar integration tests](../../apps/hestia/test/chronos.test.mjs) exercise Hestia’s tools, filing and route recovery. This example establishes a working pattern. Other tools need their own checks.
