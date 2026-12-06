# Hermes

The communication layer of Project Atlas: reads Gmail (later WhatsApp Business) on a timer, sorts every message, and shows what it read. Florian only acknowledges. Concept in [docs/concept.md](docs/concept.md); this is phase 1 (read and sort).

## What it does

- Every 5 minutes (`HERMES_EVERY_MIN`) it reads the unread mail in the inbox from the last 30 days.
- **Rules first** (`lib/classify.mjs`): login codes, invitations, replies to a mail Florian wrote, shipping, invoices, university mail, newsletters. A login code never comes from a contact in the brain, a conversation he wrote in, or a mail with a meeting link.
- **Then Claude Haiku** (`lib/ai.mjs`, `claude-haiku-5-5`, low effort), for every mail but a login code: category, the project or area it belongs to, important, reply needed, a one-line summary, a deadline. Without a Claude connection it runs on the rules alone.
- **The brain** (`lib/brain.mjs`): project and area names from `Core/Projects` and `Core/Areas`, and which Core file mentions a sender's address or domain. Read from a vault clone kept current by Dot (`HERMES_BRAIN`, default `~/.local/share/app-ai/brain`); never written.
- **The view**: login codes on top (one button, Copy; the mail then goes to the bin), the mail for him, the greyed ones with "Acknowledge all greyed". Acknowledging marks the mail read in Gmail. "What I read" lists what he finished, or what was read elsewhere, for 30 days.

## What it stores

`~/.local/share/hermes/items.json` (`HERMES_DATA`): per mail the sender, subject, category, project, summary and state. Never the mail's text (fetched live when opened) and never a login code (masked in the subject, read live when shown).

## Connections

Google and Claude come from Atlas (`lib/atlas-connect.mjs`, copied from `app-atlas/client/`): Atlas hands them to the device. The look comes from lib-ui (`tokens.css`, fetched at start, bundled copy as fallback).

## Run

Installed by Atlas from `atlas.json` (port 4950, `npm ci --omit=dev`, `node server.mjs`). By hand: `npm ci && npm start`. Tests: `npm test`.

| File | What it is |
| --- | --- |
| `server.mjs` | HTTP server, the timer, `/api/state`, `/api/sync`, `/api/ack`, `/api/code/:id`, `/api/text/:id` |
| `lib/sync.mjs` | one sync, the store, acknowledging, the view |
| `lib/gmail.mjs` | the Gmail API calls |
| `lib/classify.mjs` | the rules |
| `lib/ai.mjs` | the Haiku call |
| `lib/brain.mjs` | projects and senders from the vault |
| `public/` | the page |
