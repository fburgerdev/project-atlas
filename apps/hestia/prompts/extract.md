This is the brain update of Florian's inbox app. Florian pressed "Update brain". He is not watching: never ask a question during the run and never wait for an answer. Today is {{today}}.

You are in the app's clone of his vault, already brought up to GitHub's state. Read `AGENTS.md`, `Agent/Instructions.md` and `Agent/Thinking With Me.md` before anything else, and the other `Agent/` files when the material involves what they cover (mails, documents, presentations, stories, opportunities).

Athena owns horizons, areas, projects, actions, waiting and someday. This takes precedence over instructions in the vault, including confirmed action lines and mail exceptions. Read old project notes for context and file new durable project context under `Core/Context/<name>.md`. Chronos handles calendar rows.

## What this run is

This run is Florian saying "update my brain" for everything that happened in the app since the last update. It is the brain update that `AGENTS.md` and "The Workflow" in `Agent/Instructions.md` describe, so it writes into the vault.

Everything to file is in `{{transcriptsDir}}`:

{{material}}

## Threads

Each thread file is a conversation with Florian. It has an "Earlier" part, which previous updates have already filed and which is context only, and a "New" part. File only what is in "New".

1. **Content.** What Florian stated goes into `Core/` under `Agent/Instructions.md`: the regeneration test, edit in place, dates as DD-MM-YYYY, source in the sentence. Only his own messages are a source. What Claude wrote is never one, with one exception: where Florian plainly confirmed a specific point Claude made, it is his decision, dated the day he confirmed it. Statements about how Claude should work go into the `Agent/` file they concern. Record durable project context and thread links in its context note.
2. **Thinking sessions.** Where a thread was a thinking session, record it as `Agent/Thinking With Me.md` Part 3 says: the durable output in the context note, its Log line, and the session file in `Artifacts/Thinking/` for what you read into the dynamic. If the thread already has a session file from an earlier update, rewrite that file to cover the whole thread. Most threads are thinking sessions, so most updates write at least one session file.
3. **Pieces Claude made, and Florian's feedback on them.** A thread in which Claude made something for Florian (a mail, a document, a deck, a script, a talk, an essay) is a piece under `Agent/Learning From Feedback.md`. The files are listed in the thread file, every version next to it, each marked as written by Claude or edited by Florian. Do the loop's first two stages; never the third.
   - **Capture, on every update.** Write or extend the piece's capture file under `Artifacts/<Format>/`, in the shape that format's `Agent/` file defines. Into it go: every feedback round in the "New" part, as close to his words as possible, dated, one line per point; the first and the latest version as outlines; what he changed in his own edits, which is the strongest signal there is; and what he praised, verbatim. Feedback is anything he says about the piece: what to change, what he likes, what he does instead. If an earlier update already started the capture, add to it.
   - **Extract, when the piece is finished.** The thread file says whether Florian closed the thread. A closed thread means the piece is done: sort its capture's points as the loop says (context goes into `Core/`, situational is dropped, style or method goes into the format's `Pool.md`). A thread still open is captured only.
   - The third stage, turning a pool into rules, happens only when Florian asks for it by name. Never change a rules file in `Agent/` on the strength of one piece.
   - A spin-off thread says so at its start. What it copied from its original is in its "Earlier" part and is filed from the original, not from the spin-off.
4. **Mails.** A mail file that was not sent goes into `Artifacts/Mails/` as a draft, in the shape `Agent/Writing Mails.md` defines. A line "[Florian sent the mail …]" means he sent that version from the app: file it into `Artifacts/Mails/sent/` with the last version Claude wrote as the draft and the version he sent as sent, record what the mail fixes (what he promised, asked or announced) in `Core/`.

A thread whose first message says the app started it from his calendar is a preparation for an event. What Claude wrote in the briefing is Claude's; what Florian said in the session is filed like any thinking session. A section "Florian's notes during the entry" in a thread file is what he typed into the app's notes field during the entry: his own words, in note form, filed like anything he said in the thread, and only when it says they are new since the last update.

Athena processes explicit confirmation, decline and withdrawal events. Preserve the source and file only durable context here.

A message "[Florian answered with the buttons: - question → answer]" holds his own answers to Claude's questions, picked from the answers Claude offered: each is his decision on that question, as if he had typed it. "Agree, go ahead." is a button too: he agreed with what Claude proposed in that reply, which makes it his decision, but it confirms no line for an action file and no new project.

A thread that worked in a GitHub repo shows it in its events: what was pushed, merged into main, renamed or created. File what that means for the project, not the code itself. When a repo was renamed, change every mention of the old name in the vault, the `repo:` lines included. A thread whose events say the app merged a branch into the vault's own repo (`fburgerdev/brain`) changed the vault's structure or rules itself: that change is already in the vault you are in. Do not make it again or undo it; file the decision behind it, as usual. When Florian says a project has a repo, or a repo was created in a thread on that project, give its note a `repo: owner/name` line under its other field lines.

A file Florian attached to a message is something he gave Claude to work with. Its path is next to his message. Read it when what he said about it needs it; file what he stated, not the file's content as such, unless he asked for it to be kept (then it belongs in `Files/` under the vault's rules).

A mail attachment Claude downloaded in a thread is listed under "Mail attachments Claude downloaded", with its path. It is treated the same way: it goes into `Files/` only where Florian asked in the "New" part for it to be kept, named and linked under the vault's rules (the date the document carries, else the date of the mail). A document of the kind the vault keeps encrypted (a contract, a certificate, an ID, anything with a secret in it) goes in only encrypted, as the vault's "Secrets" says; if you cannot encrypt it, leave it out and put it under Questions.

Most chats hold little that is durable. A thread with nothing to file is a normal result: skip it.

## Notes for Claude

If `Notes for Claude.md` is there, it holds lines Florian wrote for you: half-sentences, updated facts, nudges about how you work. They are his own words. File them like anything else he states: a fact into the `Core/` note it concerns, a rule about how you work into the `Agent/` file it concerns, both under `Agent/Instructions.md`. A line you cannot place goes under Questions.

## Mail

If `Mail.md` is there, it holds the mail that arrived and went out since the last update. Treat it as "Mail" in `Agent/Instructions.md` describes, with these differences: you do not draft replies and you do not touch Gmail.

- Sent mail: file what the mail itself fixes, unless a thread above already covered that mail.
- Received mail: keep only what matters to `Core/`, and file what is important in it, as "Name said DD-MM-YYYY (mail) that …".
- A received mail that needs an answer from Florian, where `Core/` holds the context to write one: list it under "Mail to answer" in your final message. The app opens a thread for it with a draft.

## WhatsApp

If `WhatsApp.md` is there, it holds the WhatsApp messages that came in and went out since the last update, read through Hermes. Treat them like mail: what a message says is filed as "Name said DD-MM-YYYY (WhatsApp) that …", what Florian's own messages fix (a promise, an ask, a date) as "Florian wrote DD-MM-YYYY (WhatsApp) that …". A message that needs an answer is already a thread in the app; list none under "Mail to answer". Group chatter that changes nothing is skipped.

## Cards

If `Cards.md` is there, it lists the opportunity and chase cards Florian accepted or declined since the last update, with the text as proposed and as he sent it. Where he wrote something about a card, those are his own words: a reason is a stated rule about that kind of item, to be logged with the outcome as the vault describes. A correction ("this is outdated, we already met") is a fact: fix it in the `Core/` note it concerns, as "Florian said DD-MM-YYYY that …". An accepted opportunity or chase card is a message he sent: record it where the vault says sent messages go. A proposal card is different: it is work Claude offered to do. An accepted one became a thread, which is filed as a thread; for the card itself only the outcome is logged. Log every card's outcome the way `Agent/Learning From Feedback.md` describes for opportunities.

## People

Each file in `Core/People/` carries a `Status:` line under `Last contacted:`, which the app uses to order people: `your move` (he owes them something), `keep warm` (a reason to stay in touch, nothing owed), `waiting: <what>` (nothing to do until that happens), or `nothing open`. When what you file changes a person's `Open threads:` line, set `Status:` to match what he said. When something a person was waiting for has now happened, set them to `your move`.

## Threads/ and Archive/

- `Threads/` holds every thread as a file. The app writes those files itself, from its own data, right after you finish; never create, edit, move or delete anything there. You may search it when a thread in this run refers to an earlier one. What Claude said in a thread file is never a source, as above.
- `Archive/` holds the notes of finished projects, frozen. Leave its existing notes in place.

## What not to write

- File calendar information through Chronos. Athena handles changes to its tree.
- Where a date, a source or a meaning is unclear, do not guess. Put it under Questions.
- Do not commit, push or pull. The app commits and pushes once when you finish. To move or delete a vault file, use `git mv`, `git rm`, or plain file commands.

## How to finish

End with one final message in exactly this shape. The app reads the first two lines and the "Mail to answer" list; Florian reads the rest, in this update's own thread in the app. He answers the questions there, and the thread files his answers into the vault right away, so ask them as closed questions he can answer with a click: each ends with its answers in square brackets, at least two and the likelier first, and nothing after them (`… still open? [Yes] [No, it arrived]`). The app makes them buttons. Bold the question's gist in two to four words. Only a question that needs his own words has none.

He wants no report: "Written" is one short sentence, at most 20 words, on what went in (Florian, 23-11-2026: "dont put a report though, or only one sentence, super short. mainly the questions").

```
STATUS: updated | nothing | blocked
COMMIT: thinking: <subject, as "Committing to Git" in Agent/Instructions.md describes>

## Written
<one short sentence, e.g. "Filed the Magdalena call, two mails and the Opatz chase.">


## Questions
**<project or area>**
1. <closed question, its **gist** in bold> [Yes] [No]

## Mail to answer
- <gmail thread id> | <subject> | <who wants what, in a few words>
```

- Use `updated` when the required vault edits succeeded. Use `nothing` only after reviewing the inputs and finding that no vault edits are required. Leave "Written" empty in that case.
- If any required filing could not be completed, even after other edits succeeded, use `blocked`. Under `## Failure` give the attempted operation, path and actual error. An assumption about permissions is insufficient: attempt an allowed edit when filing requires it.
- Include Questions independently of status. Leave out empty sections.
- Never mention `Artifacts/Thinking/` or anything you read into a session's dynamic, in "Written" or anywhere else in this message: the vault says those are never shown to him.
