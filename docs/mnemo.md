# Mnemo: pitch

**Abstract.** Mnemo becomes an Atlas app, `apps/mnemo` in `project-atlas`, and it runs no model (Florian, 07-12-2026: agentic work is only Hestia's, so nothing is duplicated). It is the brain's service layer: the only writer of the vault, the one place that reads it for other apps, and the keeper of its rules, checked by code. Hestia's agent does the thinking, for the brain update and the improvement loop alike. It works in a working copy Mnemo hands out, and Mnemo checks the result and commits it. First step: the vault service (clone, lock, commit, read and search). The brain update's agent run moves nowhere. Three decisions are open (end of file).

## Where things stand (07-12-2026)

- `apps/mnemo/` in `data-project-atlas` already holds the brain with its full history, as a mirror of `fburgerdev/brain`, kept up to date by `scripts/mnemo-sync.mjs` (`docs/data.md`). There is no Mnemo app yet.
- The brain update lives in Hestia: `extract.js` (the run), `brain.js` (clone, lock, commit, push, reading), `threadexport.js`, `workfiles.js`, `notelimits.js`. Mixed together there are the agent part, which stays in Hestia, and the vault part, which is Mnemo's.

## What Mnemo does

1. **Owns the vault.** The one clone, the one writer lock, commit and push, one commit per brain update (history stays commit by commit, as the brain's rules need). Today's `brain.js`, minus the reading helpers.
2. **Writes what needs no model.** The `Threads/` and `Work/` exports from Hestia's data (scripts, as today), secrets (age encryption, placeholders, redaction before every commit), `Files/`.
3. **Checks a change before it goes in.** The agent proposes edits in a scratch working copy; Mnemo then runs the vault's rules as code, commits if they hold, and sends back the reasons if not:
   - word limits per note (`notelimits.js`)
   - DD-MM-YYYY dates
   - wikilinks that resolve
   - indexes that match the files
   - no secret value in plain text
   - nothing written into `Threads/` or `Archive/` by hand
4. **Reads for everyone.**
   - Context for a thread: Core, the project's `Left off:` line, the last thread on it.
   - Full-text search over `Core/`, `Threads/` and `Archive/`.
   - Wikilinks, backlinks, a note graph.
   - History and diffs: what each update changed, restore one note to an earlier version.
   - Hestia's inbox, Odysseus, Chronos and Hermes ask Mnemo instead of each reading files.
5. **Answers questions that need no model.** Which records look stale (`Last contacted:` older than a month, passed deadlines), which notes are over their limit, how many new captures wait per format.

## How it fits with Hestia

```
Hestia (agent) ──ask: context, search──────────> Mnemo ──> vault (brain)
      │                                            ^
      └─ update / improve: asks for a working copy ┘  checks + commits
         edits it, then asks Mnemo to check and commit
```

| Call | What |
| --- | --- |
| `GET /api/context?thread=…`, `GET /api/search?q=…`, `GET /api/note/…` | Reading |
| `POST /api/session` | A working copy for one run, and the writer lock |
| `POST /api/session/:id/commit` | Mnemo checks it and commits, or returns what failed |
| `DELETE /api/session/:id` | Drop it without committing |

Hestia keeps the button, the update's thread, the Gmail read (until Hermes), the water levels and the model run.

## The improvement loop

- Hestia runs it as its own thread per format (mails, presentations, documents, stories, icons, opportunities, thinking), started by a button. Nothing runs on a schedule.
- Mnemo supplies the input (new captures since the last run, the pool, the rule file) and the count beside the button, and checks and commits the result.
- So the loop is not "inside Mnemo" as an agent job, as I pitched first. It lives where the agent lives, and Mnemo is its storage and its checker.

## Steps

1. Mnemo skeleton: the app, its clone of `brain`, the lock, commit and push. Hestia's `brain.js` calls it.
2. Reading: context, search, wikilinks and history through Mnemo. Hestia's threads use it.
3. The checks (point 3) as code, between the agent's edit and the commit.
4. The page: runs, the lock, the history of one note, the capture counts.
5. Later: Mnemo writes `data-project-atlas/apps/mnemo` instead of `brain`; Hermes delivers mail.

## Open decisions

1. **Where Mnemo runs while Hestia is on the Pi.** It follows Hestia to the Pi in the same handover (recommended until the mini PC arrives), or the update waits for the laptop.
2. **How strict the checks are.** Rejecting a commit that breaks a rule (recommended for word limits, dates, links and secrets), or only warning.
3. **Build order.** Steps 1 to 3 in one stack, the page after (recommended), or reading and search first, since other apps benefit from it at once.
