# Hestia reads mail through Hermes: plan

Current authorization and migration are described in [the Atlas Gmail contract](../../atlas/docs/gmail-access.md) and [the Hermes feed contract](inbox-feed.md). The design below predates the broker.

**Abstract.** Hestia stops calling Gmail itself. Hermes becomes the only app that holds the Gmail connection, and Hestia asks Hermes for everything it needs. On Hestia's side the change is small: a new `mailsource.js` with the same functions as today, so the agent's `gmail_*` tools and the brain update stay as they are. Most of the work is in Hermes, which today keeps only a sorted list of *unread inbox* mail. It needs four things it doesn't have: a feed of all mail since a given time, including Sent; thread reads and search; attachments; and a hand-off for mails that need an answer. Sending, drafts and archiving can stay in Hestia for now and move later. Calendar stays direct to Google until Chronos takes it over. Four steps, each can go live on its own.

## Why it makes sense

- **One reader, one record.** Today Hestia reads Gmail in the brain update and Hermes reads it every 5 minutes, and they don't know about each other. Hermes's purpose is that Florian sees what the AI has read, and that only holds if the AI reads through Hermes.
- **One Google connection.** Google wants AI agents on Gmail through MCP from 01-02-2027. Then there is one place to adapt instead of two.
- **"Needs an answer" arrives within minutes.** Hermes already sets `replyNeeded` on every new mail. Today a reply thread in Hestia only appears when "Update brain" is pressed.
- **The cost:** Hermes becomes a dependency. If it is down, Hestia has no mail. Hestia has to say so clearly, as it already does when Atlas is down.

## What exists today

| | Hestia (`apps/hestia/server/google.js`) | Hermes (`apps/hermes`) |
| --- | --- | --- |
| Reads | `gmailSince` (brain update: all mail since `mailLevel`, Sent included, full text) · `gmailSearch` · `gmailReadThread` · `gmailAttachment` · event history · daily report (Sent of the day) | unread inbox, last 30 days, every 5 min |
| Stores | only `mailLevel` (a time) | `items.json`: sender, subject, category, project, `replyNeeded`, 140-character summary; no text, no Sent |
| Writes | draft, send, archive (after a reply), calendar | mark read, bin login codes |
| API | — | `/api/state`, `/api/text/:id` (one message), `/api/ack`, `/api/sync`, no auth, 127.0.0.1:4950 |
| Token | its own `google-token.json`, separate on laptop and Pi | Atlas's connection (`~/.config/atlas/connections/google.json`), same four scopes |

## How it would work

```
Gmail ──(Atlas token)──▶ Hermes ──HTTP──▶ Hestia
                           │                 ├─ brain update:   GET /api/mail/since
                           │                 ├─ agent tools:    /api/search, /api/thread, /api/attachment
                           │                 └─ reply threads:  GET /api/handoff → POST …/taken
                           └─ its own view (categories, codes, read/unread)
```

**Hermes gets a mail API** (new, next to the existing one):

- `GET /api/mail/since?t=<ms>`: the same shape as `gmailSince` today (`threadId, subject, messages[{sent, date, from, to, cc, text}]`), received and Sent, without automated mail. Hermes fetches it from Gmail when asked and gives no answer from its sorting. The brain update gets exactly what it gets today.
- `GET /api/search?q=&max=`, `GET /api/thread/:id`, `GET /api/attachment/:messageId/:part`: Gmail called live, with the same shapes as Hestia's tools.
- `GET /api/handoff`: items with `replyNeeded`, not yet taken, with `threadId`. `POST /api/handoff/:id/taken` sets a new state, `in-hestia`, which Hermes's view shows as "→ Hestia".
- A shared key in a header (`x-atlas-key`, set by Atlas when it starts both apps), so the API isn't open the moment it is reachable through Tailscale.

**Historical correspondence.** Hermes imports received and sent originals from 1 September 2026 using the connected account's read access. The inbox carries receipts and summaries. Separate mail files hold the text. Echo publishes eligible correspondence as context. Provider operations still require the appropriate grant.

**Hestia gets `server/mailsource.js`:**

- The same functions with the same results as today (`mailSince`, `mailSearch`, `mailReadThread`, `mailAttachment`), backed by Hermes. The URL comes from `config.hermes`, else `http://127.0.0.1:4950`, the pattern of `atlaslease.js`.
- `extract.js`, `runner.js`, `mailhistory.js` and `days.js` call `mailsource` instead of `google`. The MCP tools keep their names, so threads and cards notice nothing.
- `config.mail: "hermes" | "gmail"` as a switch for the transition: `gmail` is today's path, and the switch is removed once Hermes has run reliably.
- If Hermes can't be reached: the brain update holds the mail part, keeps `mailLevel` unchanged and says "Hermes not reachable". The rest of the update runs. There is no silent fallback to Gmail.

**What stays in Hestia for now:** Put in Gmail, Send, archive after a reply (`gmailSaveDraft`, `gmailSend`, `gmailArchiveThread`) and calendar. Hestia keeps its token for these. Later step: `POST /api/draft`, `/api/send` in Hermes ("inbox and outbox"), and then Hestia has no Gmail token at all.

**Laptop and Pi:** today there is one Hermes, run by Atlas on the laptop (data.md step 1). Hestia on the laptop reaches it at 127.0.0.1. With handover to the Pi active, Hestia on the Pi would need Hermes on the laptop through Tailscale, which only works while the laptop is awake. data.md step 3 plans "Hestia only on the laptop, handover off"; once that is done, the question is gone. Until then, Hestia on the Pi keeps `mail: gmail`.

## Steps

1. **Hermes: read API.** *Built 07-12-2026* (`lib/mailread.mjs`, routes `/api/mail/…`; the key only applies if `HERMES_KEY` is set).
2. **Hestia: the switch.** *Built 07-12-2026*: `server/hermes.js`, with `google.js` asking Hermes when `config.mail` is `hermes`, so no separate `mailsource.js` was needed. Default `gmail`.
3. **Switch over on the laptop.** *Done 07-12-2026*: `"mail": "hermes"` is in the laptop's `config.json`, and takes effect once Hestia has picked up the new version. The Pi stays on `gmail`.
4. **Hand-off.** Decided 07-12-2026: Hermes decides, live. *Built 07-12-2026*: `GET /api/mail/handoff`, `POST /api/mail/handoff/:id/taken` in Hermes (chip "→ Hestia"); `server/handoff.js` in Hestia asks every 3 minutes, at most 8 per round, on the computer that does the background work; when it first runs it leaves mail older than a day alone, and it never opens a second thread for the same mail thread. With `mail: hermes` the brain update opens no reply threads. Hestia pulls `/api/handoff` every few minutes and opens a `mail-reply` thread for each one it takes. The brain update no longer creates reply threads (`## Mail to answer` is dropped), or creates only those Hermes missed.
5. **WhatsApp and Waiting For.** *Built 07-12-2026* (Florian's "Yes, build", with WhatsApp's full text going into the data repo and Waiting For kept both ways):
   - The brain update reads `GET /api/mail/whatsapp/since` into `WhatsApp.md`, with its own level (`waLevel`), so a failure there holds back neither mail nor messages.
   - Only a [professional WhatsApp burst that still needs a reply](inbox-feed.md#reply-eligibility) comes through the hand-off. Hestia checks the current messages and opens a `mail-reply` thread (`waItem` set) where Claude drafts the reply for him to copy.
   - `server/waitingfor.js` takes `GET /api/mail/waiting` every 3 minutes: it deletes the rows a message answered and adds a row for what he asked in a mail or message. Each change is a `thinking:` commit of `Core/Waiting For.md` alone, and Hermes is then told. The content of an answer is still filed by the brain update, which leaves a row alone that is already gone or there.
6. *(later)* Draft, send and archive into Hermes; Hestia's Gmail token goes. Calendar through Chronos.

The contract "Hermes → Hestia (mails needing an answer)" in `atlas/docs/contracts.md` gets the format from steps 1 and 4.
