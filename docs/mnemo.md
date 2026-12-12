# Mnemo · original pitch

This December 7 proposal records an earlier division of work. The [current vision](../apps/mnemo/VISION.md) gives Mnemo responsibility for autonomous knowledge maintenance. The [interaction map](architecture/interactions.md#keeping-knowledge-useful-beyond-atlas) explains which parts still run in Hestia.

**Abstract.** Mnemo becomes an Atlas app, `apps/mnemo` in `project-atlas`. It runs no model (Florian, 07-12-2026: agentic work is only Hestia's, so nothing is duplicated) and does no git (Atlas manages all the repos, `docs/data.md`). What is left is the brain's knowledge layer: the one place that reads the vault for other apps, and the keeper of its rules, checked by code. Hestia's agent does the thinking, for the brain update and the improvement loop alike, in a working copy from Atlas. Mnemo checks the result and warns; Atlas commits it. Reading and search are built (07-12-2026).

## Where things stand (07-12-2026)

- `apps/mnemo/` in `data-project-atlas` already holds the brain with its full history, as a mirror of `fburgerdev/brain`, kept up to date by `scripts/mnemo-sync.mjs` (`docs/data.md`). There is no Mnemo app yet.
- Atlas already has the repo leases (`apps/atlas/leases.mjs`, the vault takes one lease at a time). Worktrees and the merge queue are its step 4.
- The brain update lives in Hestia: `extract.js` (the run), `brain.js` (clone, lock, commit, reading), `threadexport.js`, `workfiles.js`, `notelimits.js`. The agent run stays in Hestia, the git part goes to Atlas, the reading and the rules to Mnemo.

## What Mnemo does

1. **Leaves the git to Atlas.** The clone, the lease on the vault, worktrees, commits and the one-commit-per-brain-update history (which the brain's rules need) are Atlas's repo service. Hestia's `brain.js` moves there, minus its reading helpers, which come to Mnemo.
2. **Writes what needs no model, as a script on a working copy.** The `Threads/` and `Work/` exports from Hestia's data, secrets (age encryption, placeholders, redaction before every commit), `Files/`.
3. **Checks a change before it goes in.** The agent edits in a working copy from Atlas. Mnemo runs the vault's rules as code over the changed files and reports what breaks, to the agent and on its page; it warns, the commit goes in regardless:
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
   - History and diffs: what each update changed, one note at an earlier version.
   - Hestia's inbox, Odysseus, Chronos and Hermes ask Mnemo instead of each reading files.
5. **Answers questions that need no model.** Which records look stale (`Last contacted:` older than a month, passed deadlines), which notes are over their limit, how many new captures wait per format.

## How it fits with Hestia and Atlas

```
Hestia (agent) ── context, search ──> Mnemo (reads the vault)
      │
      ├─ asks Atlas: lease + working copy of the vault
      ├─ edits it, asks Mnemo: check these changes
      └─ asks Atlas: commit and push (the warnings travel with it)
```

| Call | What |
| --- | --- |
| `GET /api/context?thread=…`, `GET /api/search?q=…`, `GET /api/note/…` | Reading |
| `POST /api/check` | The changed files of a working copy in, a list of broken rules out |

Hestia keeps the button, the update's thread, the Gmail read (until Hermes), the water levels and the model run.

## The improvement loop

- Hestia runs it as its own thread per format (mails, presentations, documents, stories, icons, opportunities, thinking), started by a button. Nothing runs on a schedule.
- Mnemo supplies the input (new captures since the last run, the pool, the rule file) and the count beside the button, and checks the result; Atlas commits it.
- So the loop is not "inside Mnemo" as an agent job, as I pitched first. It lives where the agent lives, and Mnemo is its reader and its checker.

## Steps

1. Mnemo skeleton: the app, read access to the vault through the path Atlas gives it.
2. Reading: context, search, wikilinks and history through Mnemo. Hestia's threads use it.
3. The checks (point 3) as code, as warnings. Needs Atlas's worktrees (step 4 of `docs/data.md`).
4. The page: the checks' last results, the history of one note, the capture counts.
5. Later: the vault lives in `data-project-atlas/apps/mnemo` instead of `brain` (Atlas's move); Hermes delivers mail.

## Decided (Florian, 07-12-2026, his buttons)

1. **Mnemo waits for the laptop.** It runs where Atlas runs it; while Hestia is on the Pi, Mnemo is not there.
2. **The checks only warn.** A broken rule is reported to the agent and shown; Atlas does not refuse the commit.
3. **Reading and search first.** Built 07-12-2026: steps 1 and 2's Mnemo side (`apps/mnemo`, see its README). Hestia's threads do not use it yet.
4. **The brain moves into `data-project-atlas/apps/mnemo`, written only through Atlas, and the brain update then runs only when the laptop is on.** After Atlas's step 4 (worktrees, merge queue); until then `apps/mnemo` stays a copy of `fburgerdev/brain`. `AGENTS.md` and the vault's rules name the new ground truth then, and `fburgerdev/brain` is frozen (Florian archives it).
