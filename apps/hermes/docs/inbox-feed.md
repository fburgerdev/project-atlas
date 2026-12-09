# Categorized inbox changes

Readers fetch `GET /api/mail/changes?since=0` for the first read. Use the existing `x-hermes-key` header when configured. The response has a `changes` array and a numeric `fetchedAt`. After processing the entire response, save that value locally and pass it as `since` on the next request. Each app keeps its own time. Reading leaves the feed available to every reader.

`since` is an exclusive Unix millisecond timestamp. Hermes assigns the publication time when it saves an inbox change, including a late-arriving message. Changes from a single save share a time and are returned together. `fetchedAt` marks the latest included publication and stays at the same value on an empty poll. Use this returned time so differences between device clocks cannot skip changes. After an interrupted batch, retry with the previous time and apply each item version idempotently.

`added` and `updated` carry the full published item version, including its stable ID, source, conversation ID, individual message IDs and available classification fields. `removed` carries the item ID. Each entry has a `changedAt`. Gmail items represent individual messages. A WhatsApp item represents a burst in a chat and lists the constituent messages. Inbox state includes acknowledgements and answers. The private Hestia handoff receipt belongs to the separate handoff endpoint.

On upgrade Hermes publishes its existing inbox items as a starting snapshot. History begins there. Later updates and removals remain replayable after ordinary inbox cleanup. The scope is what Hermes records in its categorized inbox.

To read the original for a published version, use the same key on `GET /api/mail/evidence?provider=…&conversationId=…&messageId=…`. Send one request per published message ID, including each member of a WhatsApp burst. URL-encode each query value. An earlier snapshot retrieves only the messages it represented.

Use the snapshot's `provider` when present. Legacy `source: "mail"` maps to `gmail`, and `source: "whatsapp"` maps to `whatsapp`. For `outlook`, also send `mailbox` from the snapshot for both primary and delegated mailboxes. A reader must restrict access to configured mailboxes. The response includes `provider`, `conversationId`, `messageId`, the original text, sender, available attachment metadata and the Outlook mailbox when applicable. An identity mismatch returns 404. An unavailable reader returns 503.

Hestia polls every three minutes while Hermes mail is enabled on the device running background work. It saves the returned time together with pending replies, then opens up to eight reply threads per round. During its first read it checks the old handoff receipts and existing threads. Later reads use message identity, so a new request in an existing Gmail conversation can surface again. Each poll also reconciles pending work with newer classifications and removals before opening threads.

## Local dashboard

The local browser sends `X-Hermes-UI: 1`. `GET /api/state` includes `processed`, ordered by message date, newest first. `GET /api/changelog` returns the latest 50 visible journal events and `nextBefore`; pass it verbatim as `?before=…` for the preceding page. A null cursor means the end. Each page rechecks the Gmail account and sync grant and includes Outlook messages only for currently connected mailboxes.

`GET /api/instructions` returns the static system instructions for sorting and Waiting For. `POST /api/sync` checks mail and sorts settled WhatsApp bursts received by the listener. It returns `{ok:true}` on success or `{ok:false,errors:[…]}` after a partial or failed check.

## Personal Gmail authorization

Hestia sends `Authorization: Bearer <hestia.key>` and `X-Atlas-Account: <id>` to local Hermes, plus `x-hermes-key` when configured. On each Gmail call Hermes supplies its own Atlas credential and delegates Hestia's read. Athena uses its own device-local `athena.key` from the same Atlas key directory on feed and exact-evidence routes. Its header is `X-Atlas-Athena`. Athena's Gmail evidence request also supplies the published `account` query parameter. These calls use the Hermes sync grant. Callers with missing or rejected credentials can still receive WhatsApp and Outlook changes. Keep each credential out of browser and agent requests.

`changes` reports `gmailRead: { allowed, account }`; the account is null when withheld. Handoff and waiting retain their arrays and report `X-Atlas-Gmail-Read: allowed` or `denied`. Pure Gmail routes fail closed. Gmail items and removals carry `provider: "gmail"` and the opaque account. Use the published `messageIds` for evidence. The inbox item ID for acknowledgements and handoff receipts includes the account.

For independent progress, send both `since` (other providers) and `gmailSince`. Persist `fetchedAt` and `gmailFetchedAt` respectively after consuming the batch. When Gmail is withheld the Gmail cursor stays fixed. A single-cursor caller receives a fixed `fetchedAt` if the batch withheld scoped Gmail changes and must tolerate replay of other providers. Reset the Gmail cursor on account change and bind pending Gmail work to the account that published it.
