# Categorized inbox changes

Readers fetch `GET /api/mail/changes?since=0` for the first read. Use the existing `x-hermes-key` header when configured. The response has a `changes` array and a numeric `fetchedAt`. After processing the entire response, save that value locally and pass it as `since` on the next request. Each app keeps its own time. Reading leaves the feed available to every reader.

`since` is an exclusive Unix millisecond timestamp. Hermes assigns the publication time when it saves an inbox change, including a late-arriving message. Changes from a single save share a time and are returned together. `fetchedAt` marks the latest included publication and stays at the same value on an empty poll. Use this returned time so differences between device clocks cannot skip changes. After an interrupted batch, retry with the previous time and apply each item version idempotently.

`added` and `updated` carry the full published item version, including its stable ID, source, conversation ID, individual message IDs and available classification fields. `removed` carries the item ID. Each entry has a `changedAt`. Gmail items represent individual messages. A WhatsApp item represents a burst in a chat and lists the constituent messages. Inbox state includes acknowledgements and answers. The private Hestia handoff receipt belongs to the separate handoff endpoint.

On upgrade Hermes publishes its existing inbox items as a starting snapshot. History begins there. Later updates and removals remain replayable after ordinary inbox cleanup. The scope is what Hermes records in its categorized inbox.

To read the original for a published version, use the same key on `GET /api/mail/evidence?provider=…&conversationId=…&messageId=…`. Send one request per published message ID, including each member of a WhatsApp burst. URL-encode each query value. An earlier snapshot retrieves only the messages it represented.

Use the snapshot's `provider` when present. Legacy `source: "mail"` maps to `gmail`, and `source: "whatsapp"` maps to `whatsapp`. For `outlook`, also send `mailbox` from the snapshot for both primary and delegated mailboxes. A reader must restrict access to configured mailboxes. The response includes `provider`, `conversationId`, `messageId`, the original text, sender, available attachment metadata and the Outlook mailbox when applicable. An identity mismatch returns 404. An unavailable reader returns 503.

Hestia polls every three minutes while Hermes mail is enabled on the device running background work. It saves the returned time together with pending replies, then opens up to eight reply threads per round. During its first read it checks the old handoff receipts and existing threads. Later reads use message identity, so a new request in an existing Gmail conversation can surface again. Each poll also reconciles pending work with newer classifications and removals before opening threads.

## Reply eligibility

The [classifier](../lib/ai.mjs) shares a retry delay across mail and chat. Hermes shows the error and earliest retry time in its inbox and `GET /api/state` under `classification`. A configured AI connection can still lack credits. Insufficient balance and rejected credentials pause classification for 30 minutes. Other provider errors pause it for two minutes. Restarting Hermes clears the timer.

During a provider failure, newly collected mail stays available with rule-based labels. [Gmail and WhatsApp recovery](../test/sync.test.mjs) preserves pending bursts and outgoing requests. A failed sent-mail assessment leaves its message unseen by the classifier for retry. A later successful assessment can publish an updated version for an unread inbox item, including when [Outlook returns an empty delta](../test/outlook.test.mjs). Acknowledged items stay closed. Older rules-only items without a recorded failure are not automatically reclassified.

Hermes classifies the purpose of the latest exchange as `professional`, `personal` or `uncertain` in `replyContext`. Only a clearly professional request can cause a new automatic draft. A personal category overrides any conflicting classification. Urgency, a known contact or an existing project alone do not qualify. Classification can be wrong, so the inspector retains the conversation for manual review.

A WhatsApp burst without this field, including pending work from before the upgrade, stays available as context only. Personal and uncertain messages remain available to Mnemo and can supply evidence for an existing wait. They cannot request a draft or create an outgoing wait. Existing Hestia threads remain intact.

Before opening a WhatsApp reply, Hestia requests `GET /api/text/:id?reply=1`. Hermes returns the current professional burst text with `replyNeeded`, `replyContext`, `conversationId` and `messageIds`, or `{"replyNeeded":false}` if the item no longer qualifies. Hestia compares those identities to the queued version. New arrivals require fresh classification and a phone answer closes the request. The ordinary text view retains full conversation access.

Professional outgoing WhatsApp requests appear on `GET /api/mail/waiting` with `replyContext` and `echoIds`. These IDs identify the individual messages in Mnemo's Echo so Athena can recognise the same wait through either route.

## Personal Gmail authorization

Hestia sends `Authorization: Bearer <hestia.key>` and `X-Atlas-Account: <id>` to local Hermes, plus `x-hermes-key` when configured. On each Gmail call Hermes supplies its own Atlas credential and delegates Hestia's read. Athena uses its own device-local `athena.key` from the same Atlas key directory on feed and exact-evidence routes. Its header is `X-Atlas-Athena`. Athena's Gmail evidence request also supplies the published `account` query parameter. These calls use the Hermes sync grant. Callers with missing or rejected credentials can still receive WhatsApp and Outlook changes. Keep each credential out of browser and agent requests.

`changes` reports `gmailRead: { allowed, account }`; the account is null when withheld. Handoff and waiting retain their arrays and report `X-Atlas-Gmail-Read: allowed` or `denied`. Pure Gmail routes fail closed. Gmail items and removals carry `provider: "gmail"` and the opaque account. Use the published `messageIds` for evidence. The inbox item ID for acknowledgements and handoff receipts includes the account.

For independent progress, send both `since` (other providers) and `gmailSince`. Persist `fetchedAt` and `gmailFetchedAt` respectively after consuming the batch. When Gmail is withheld the Gmail cursor stays fixed. A single-cursor caller receives a fixed `fetchedAt` if the batch withheld scoped Gmail changes and must tolerate replay of other providers. Reset the Gmail cursor on account change and bind pending Gmail work to the account that published it.

Athena also uses its credential to list open outgoing requests at `GET /api/mail/waiting`.
It passes the account from the authorized feed as the `account` query parameter for Gmail.
After saving a request it posts a JSON `result` to `/api/mail/waiting/:id/done` with the
same account. Hermes checks authorization again before acknowledging a Gmail event.

## Professional digest

Personal Hestia requests `digest=1` on `GET /api/mail/changes` with high cursors to avoid downloading historical changes. Hermes returns at most 30 current, positively classified professional items, newest first. The Gmail account grant is checked on this request. The Athena credential cannot obtain this digest. Hestia checks its own grant again before displaying Gmail items.

The [feed](../lib/feed.mjs) supplies the same hash of provider, account, mailbox, conversation and original message that Athena uses for a new mail task or a matched delivery. Hestia can show both without passing a service credential between owners. See [grant tests](../test/gmail-access.test.mjs).

## Personal Gmail delivery

Hestia owns the Send button, local OAuth connection and attachment lookup. The [delivery module](../lib/gmail-delivery.mjs) records a pending attempt before dispatch. If Gmail’s response is lost, the module searches Sent for the generated Message-ID. An unconfirmed attempt requires a new user confirmation before another send. Rechecking an earlier attempt is safe. A pending send blocks changes to that draft. Keep its saved receipt when recovering a thread.
