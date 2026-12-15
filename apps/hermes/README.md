# Hermes

Hermes collects Gmail, Outlook and WhatsApp messages. Hestia opens reply threads and Athena evaluates evidence for waits. See the [vision](VISION.md), [interaction map](../../docs/architecture/interactions.md#communication-through-hestia) and [inbox feed contract](docs/inbox-feed.md).

Connect a primary Outlook Inbox and delegated shared mailboxes from **Outlook settings**. [Microsoft registration and setup](docs/outlook.md).

## What it does

- Hermes syncs Gmail and Outlook every five minutes by default (`HERMES_EVERY_MIN`). Gmail sync reads unread inbox mail from the last 30 days and mail Florian sent since the last check.
- Hermes checks Hestia’s Echo records for contact corrections every five minutes by default (`HERMES_INTERVAL_MINUTES`).
- **Rules** (`lib/classify.mjs`) catch login codes, and give the AI a first guess. A login code never comes from a contact in the brain, a conversation he wrote in, or a mail with a meeting link.
- **The Atlas model selection** controls mail and WhatsApp sorting in `lib/ai.mjs`. ChatGPT uses Codex and Claude uses Claude Code. Hermes checks each CLI result against the classification schema. A failed request stays pending for the selected provider. Switching providers clears the previous cooldown. With no selection, Hermes uses the legacy Anthropic key if available or sorts by rules alone. Login codes always use local rules.
- **Classification context** includes sender notes, project goals, open Waiting For rows and recent conversation history. The inspector records which provider ran. The inbox shows the assigned project, importance, reason, summary and deadline. Only clearly professional requests qualify for reply suggestions.
- **Waiting For**. Athena checks incoming evidence against its waits. It also reads outgoing requests from `/api/mail/waiting` and acknowledges them after saving. See the [Athena reader](../athena/lib/hermes-waiting.mjs). Hermes never writes the brain.
- **The brain** (`lib/brain.mjs`): projects and areas with their `goal:` lines, which Core file mentions a sender's address or domain (or a WhatsApp name), those files' field lines, and the rows of `Waiting For.md`. Read from the path Atlas passes as `{brain}` (`HERMES_BRAIN`). Never written.
- **The view**: login codes on top (one button, Copy; the mail then goes to the bin), the mail and chats for him with the reason the model gave, the greyed ones with "Acknowledge all greyed". Acknowledging marks the mail read in Gmail. "What I read" lists the Waiting For changes and what he finished, or what was read elsewhere, for 30 days.

## WhatsApp (receive only)

- Press "Link WhatsApp" in the rail, scan the QR code on the phone (Settings, Linked devices). Hermes then listens as a linked device (`lib/whatsapp.mjs`, Baileys) and starts again by itself at every launch. It never sends, never marks chats read and never shows him online.
- Every message is kept in full (`lib/chats.mjs`, `messages.json`), his own too, also those that arrived while the laptop slept (the last three days).
- An item is a burst of one chat. New messages join it while it is open. Hermes checks for bursts to sort every five minutes. A chat is eligible once it has been quiet for 30 seconds, or three minutes for a group that did not mention him. The selected model sorts the burst with the chat around it. A group is greyed unless it matters. When he answers on the phone, the chat's item is done.
- Personal, uncertain and older unclassified chats stay available as context. Only an explicitly professional exchange can request a Hestia reply or create a new outgoing wait. See [reply eligibility](docs/inbox-feed.md#reply-eligibility) and the [handoff replay test](../hestia/test/whatsapp-privacy.test.mjs).
- Acknowledging touches nothing on WhatsApp. The link is kept in `<data>/whatsapp-auth` (`whatsapp.on` is the switch; Atlas's guard keeps it out of the data repo). Unlinking is done on the phone. It is the unofficial route and against WhatsApp's terms; a ban is possible but unlikely while it only listens.

## What it stores

History sync reads a page of metadata and up to 16 missing originals per mailbox per pass. The inclusive cutoff is midnight on 1 September 2026 in Berlin. Login codes and suspected secrets are withheld. Missing originals and pending counts are visible separately. History never marks mail read or sends it to reply triage. The private Echo snapshot reads eligible original text by verified receipt.

In `HERMES_DATA` (Atlas: the data home, `apps/hermes`):

- `items.json`: per mail or chat burst the sender, subject, category, project, summary, reason and state; the Waiting For events. Never a mail's text (fetched live when opened) and never a login code (masked in the subject, read live when shown).
- `messages.json` holds WhatsApp messages in the data repo. The server does not currently call the 30-day cleanup helper in [chats.mjs](lib/chats.mjs).

## API for Hestia

All under `/api/mail/`, with `x-hermes-key` when `HERMES_KEY` is set: `since`, `search`, `thread/:id`, `attachment/:id/:part` (Gmail, live), `handoff` and `handoff/:id/taken` (mail and WhatsApp that need an answer; a WhatsApp item carries the current professional burst as text), `whatsapp/since?t=` (for the brain update: one-to-one chats in full, a group only where he wrote or it mattered), `waiting` and `waiting/:id/done`.

## Connections

Open **Personal Gmail settings** for the Atlas grants. Start the updated local Atlas before Hermes, Athena and Hestia. Atlas adopts the existing Google handover on first startup. Hermes syncs and reclassifies unread mail under the opaque account ID. Old summaries, waiting events and feed entries without verified account identity stay hidden. Legacy Anthropic API access uses the Atlas handover in `lib/atlas-connect.mjs`. [Broker setup and credentials](../atlas/docs/gmail-access.md). The look comes from lib-ui (`tokens.css`, fetched at start, bundled copy as fallback).

## Run

Installed by Atlas from `atlas.json` (port 4950, `npm ci --omit=dev`, `node server.mjs`). By hand: `npm ci && npm start`. Tests: `npm test`.

| File | What it is |
| --- | --- |
| `server.mjs` | HTTP server, the timers, the page's API and the API for Hestia |
| `lib/sync.mjs` | one sync (inbox and sent mail), sorting the WhatsApp bursts, the store, the view, hand-off and Waiting For events |
| `lib/chats.mjs` | the WhatsApp messages and their bursts |
| `lib/whatsapp.mjs` | the linked device |
| `lib/gmail.mjs`, `lib/mailread.mjs` | the Gmail API calls; mail for Hestia |
| `lib/classify.mjs` | the rules |
| `lib/ai.mjs` | model selection, sorting and outgoing request detection |
| `lib/brain.mjs` | projects, senders and Waiting For from the vault |
| `public/` | the page |

## Relationship inspector

Open Hermes on its loopback address to browse sources, expand conversations or select a peer to inspect its API operations. Gmail branches verify the current account and its sync grant on every expansion. Outlook shows stored inbox items. WhatsApp shows retained messages grouped by chat. The inbox and source settings remain available at `/index.html`.

The [catalog and tree adapter](inspector.mjs) connect the [HTTP server](server.mjs) to lib-ui. Hestia reads mail and handles replies. Athena reads changes, resolves evidence and acknowledges outgoing requests. For Gmail, Hermes discovers the account, checks the grant, then forwards the provider request through Atlas. Microsoft device authorization establishes a mailbox session, and periodic Graph delta reads identify messages to fetch. Linked WhatsApp delivers messages for local storage and later sorting. Anthropic classifies activity during synchronization. The bounded exchange journal in the Hermes data directory retains status, timing and allowlisted field shapes.
## Approved directory cleanup

The local owner client can POST an approved JSON array to `/api/hierarchy/cleanup` using the loopback URL, JSON content type and `x-hermes-ui: 1`. Each change identifies the selected contacts in `sources` by current ID and title. The first ID survives. Supply the new `title`, or null to remove the selected contacts from the directory. Set `kind` to `organisation` for organisation contacts. A secondary source marked `linkOnly: true` contributes its historical ID without attaching a shared service address to the person.

Hermes checks the whole batch before saving it. Replaying a saved batch returns the current directory. Source records, provider messages and original IDs remain available for history. A merged contact retains its source classifications and uses personal whenever a source is personal. Read `GET /api/hierarchy` to verify the result after refresh.
