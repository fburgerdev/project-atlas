# Hermes: original concept

This early design predates Outlook, the WhatsApp linked device and Athena’s ownership of waits. Start with the [vision](../VISION.md) and [interaction map](../../../docs/architecture/interactions.md#communication-through-hestia) for current decisions and implementation gaps.

**Abstract.** Hermes is the communication layer of Project Atlas: it reads Florian's inboxes (Gmail first, WhatsApp Business later) on a fixed interval, sorts every message, and shows what it has read. Florian only acknowledges. Hestia takes the mails that need an answer as threads, and the brain update reads Hermes instead of Gmail. He opens Gmail only for settings and setup such as auto-forwarding.

## Purpose

- Never open Gmail again, except for settings and setup.
- See what the AI has read: today Hestia reads Gmail, but it is invisible what it saw, and nothing gets organised.
- Later the one connection between all inboxes and outboxes with people and Project Atlas.

## Vision

He opens Hermes: the latest unread messages, already sorted, the unimportant ones greyed out. He acknowledges, and they are done. WhatsApp Business sits in the same list. Everything he needs to know is on one screen.

## How it fits together

```
Gmail ─┐                       ┌─> Hermes view (Florian acknowledges)
       ├─> Hermes (Pi, timer) ─┼─> Hestia (mails that need an answer → threads)
WhatsApp┘   sorts, extracts    └─> brain update (reads Hermes, files into Core)
```

- Hermes runs on the Pi, later on the new server, since a timer needs a machine that is always on.
- Its Google access comes through Atlas's connection broker, like every connection.
- Hermes sorts; only the brain update writes into Core, when he presses Update brain.

## The categories

| Category | What Hermes does | His part |
| --- | --- | --- |
| Login code | Shows the code large, focused | One button: Copy. Then the mail goes to the bin |
| Newsletter | Greyed out, no project | Acknowledge (or "acknowledge all greyed") |
| Contact with a project (e.g. PBU) | Assigns the project, "reply needed" icon if so | Acknowledge, or it goes to Hestia |
| Needs an answer | Hestia makes the thread automatically; shows "→ in Hestia" | Nothing in Hermes; it drops off when the thread is done |
| Reply to a mail he sent | Matches it to its Waiting For row and marks it answered | Acknowledge |
| New person on a project | Flags "new", with the project | Acknowledge; the brain update files the person |
| Calendar invitation | Shows date and clash | Accept, decline or acknowledge |
| Invoice, receipt | Amount and due date | Acknowledge, or "into Files" |
| Shipping, order | One status line, gone once delivered | Nothing |
| University administration | Deadline extracted, rest greyed | Acknowledge |
| Spam | Hidden, a count only | Nothing |
| Personal | Shown plainly, no project | Acknowledge |

## Build in phases

1. **Read and sort.** Gmail on a timer, the categories, the view, acknowledge (marks read in Gmail too), login codes.
2. **Connect.** Hestia fetches from Hermes instead of Gmail; the brain update reads Hermes; Waiting For rows marked answered.
3. **More channels.** WhatsApp, receive only, as a linked device on the laptop (built 07-12-2026; WhatsApp Business was dropped because its API has no groups and turns the personal account into a business one), then other messengers; groups treated like newsletters, one-to-one chats like mails.

## Defaults set (object if wrong)

- Acknowledging marks the mail read in Gmail.
- Login codes are never stored; after Copy the mail goes to the bin, which Gmail empties after 30 days (deleting for good needs full Gmail access).
- Hermes stores what it extracted (sender, subject, category, project, short summary, state) on the device it runs on, not the full mails; a mail's text is fetched live from Gmail when opened. A data repo comes with phase 2, when Hestia and the brain update read from Hermes.
- Timer every 5 minutes; the selected Atlas model sorts, the rules decide login codes alone.
- Google access: the sign-in Atlas already holds and handed to the Pi (Gmail read and modify), so no new sign-in.
- Google's rule that AI agents reach Gmail through MCP from 01-02-2027 (Google Cloud mail, 24-11-2026) is still to be checked before that date; it is in the Calendar.
