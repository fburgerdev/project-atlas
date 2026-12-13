# Athena data

Athena owns what the user intends to accomplish and the state of that work. Hestia chooses what to bring to the user's attention. The [vision](VISION.md) describes the desired behavior and the [interaction map](../../docs/architecture/interactions.md#maintaining-a-workflow-through-hestia) distinguishes the working paths from open gaps.

## Where to look

Read the data directory of the current Athena owner. A Git checkpoint represents the state at publication. The device may have moved on. A standby copy, an old Markdown list or a rendered Echo page may disagree with the owner.

| Record | Purpose |
| --- | --- |
| `workflows/<name>.json` | Active type definitions, permitted parents, transitions and instructions. The [bundled definitions](workflows/) are defaults. Local customizations can differ. |
| `trees/<name>.json` | One ordered tree and its revision. In GTD, the same atomic snapshot stores Echo evidence, questions, receipts and the Hermes observation boundary. |
| `consumer.json` | Latest scheduling attempt and saved revision. Check the actual owner’s progress before concluding the review succeeded. |
| `dashboard-history.json` | Previous display snapshot, recent changes and successful check times. Only a comparison between observations. |
| `inspector-exchanges.json` | Bounded local journal of service exchanges. |
| `waiting.json` | Legacy waiting service state. The GTD owner reads waits from the workflow tree. Retain the old file for recovery. |

No independent copy of the displayed graph should be edited. The [tree API](lib/http.mjs) returns the definition, revision and nodes. Service receipts, messages and account data must stay out of public fixtures and reports.

## Personal GTD

Each node has a stable ID, type, title, state and parent ID or null. Sibling order follows array order. A title can change and two separate commitments may have the same title. Full paths can appear in older IDs. Never derive new IDs by renaming old ones.

| Type | Meaning and placement |
| --- | --- |
| Horizons | Life, vision and goals provide long-term context. |
| Area | Continuing responsibility. Areas can be independent or under the goals horizon. |
| Project | Outcome, either standalone or under an area. Completing the last action alone does not establish that the outcome was achieved. |
| Next action | Concrete work that can be standalone, in an area or under a project. |
| Waiting for a person | A person and expected delivery. A follow-up date helps schedule a review. A past date alone does not prove delivery, cancellation or permission to send. |
| Waiting for an event | An item and the condition that makes it relevant. It has no implied recipient or chase date. |
| Someday | Possible work. A separate node type and also a permitted state of some other types. Preserve the difference when reactivating work. |

Personal [maintenance rules](lib/gtd-projects.mjs) pause a project without an active next action. Only a pause marked `pausedForAction` lifts automatically when an action appears. Retain explicit conditions. The Oater workflow has separate transition and succession rules.

## Source and history

- [Mnemo import](lib/gtd-graph.mjs) preserves original paths, note text, headings and table fields in `details`. The [cleanup](lib/gtd-storage.mjs) verifies original note bodies against Mnemo before keeping just the source path, goal order and repository reference. Long imported list labels become short titles. Exact action instructions remain available to Hestia. Legacy row text still identifies evidence for Hermes and earlier Hestia clicks. Athena verifies a private local `gtd-before-compaction.json` before replacing the tree. Unmatched notes stay intact. A reference in a paragraph may indicate context rather than ownership.
- [Hermes evidence](lib/hermes-waiting.mjs) checks the identity of a wait and when it was first observed. A changed row or inferred section can affect eligibility for earlier messages. Preserve observation times when restructuring unchanged work.
- [Hestia instructions and Echo review](lib/gtd-owner.mjs) use source identities for replay. Old coding questions may remain in history even though the waiting-work endpoint excludes them. Never use raw request counts as the inbox count.
- Athena stores productivity events separately in `calendar.json`. Chronos coordinates changes using the calendar version, stores private events and publishes both lists to Google. The Work dates view reads Athena directly. Dashboard calendar nodes are temporary. Follow-up dates may contain Markdown markers or parenthesized notes. Keep the original label even when a day can be extracted.

## Reviewing the tree

Open **Review the tree** in the [dashboard](public/index.html). The [checks](lib/gtd-review.mjs) run on the same revision as the graph, before adding calendar entries. They identify duplicate IDs, missing or invalid parents, cycles, missing pause conditions, project/action inconsistencies, incomplete waits and unrecognized follow-up dates. The review also lists explicit project links in outstanding waits outside those projects. Multiple matches require special care.

The status filters retain ancestors to explain placement. The counts measure matching items, excluding archived items. The past follow-up view uses dates strictly before today in Europe/Berlin. It overlaps with the person waits. A reference, a long description or an independent root is not inherently an error.

For a correction, verify the current source, make the smallest approved revision-checked change through the owner and reread it. A conflict calls for a fresh review. Before a bulk migration, verify a recoverable private backup and compare IDs, sibling order, outstanding waits, source records and user decisions before and after. Replay the same evidence and verify it cannot recreate or undo the change.

See [review tests](test/gtd-review.test.mjs), [browser checks](test/dashboard-ui.test.mjs) and [workflow tests](test/workflow.test.mjs).
