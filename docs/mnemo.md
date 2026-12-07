# Mnemo: pitch

**Abstract.** Mnemo becomes an Atlas app, `apps/mnemo` in `project-atlas`, and the only thing that writes the brain. Its first job is taken over from Hestia: the brain update. Hestia keeps the button, the update's thread and the Gmail read, packs what happened since the last update into a bundle, and hands it to Mnemo. Mnemo writes `Threads/` and `Work/`, runs the model, commits, and sends back the sentence, the questions and any problem. Hestia shows them in the update's thread as it does today. The improvement loop ("improve on mails" and the others) becomes Mnemo's second job, run from a button. Reading the brain, the move to `data-project-atlas/apps/mnemo` and mail through Hermes come later, each a step of its own. Three decisions are open (end of file).

## Where things stand (07-12-2026)

- The name Mnemo already exists. The data concept (`docs/data.md`, 07-12-2026) has `apps/mnemo/` in `data-project-atlas` as a mirror of `fburgerdev/brain`, with its full history, and `scripts/mnemo-sync.mjs` keeps that mirror up to date. `brain` stays the live copy until Hestia moves onto it.
- There is no Mnemo app yet. The brain update lives in Hestia:
  - `extract.js`: the water levels, the bundle, the run, the report
  - `brain.js`: the clone, the writer lock, commit and push
  - `threadexport.js`, `workfiles.js`, `notelimits.js`, and the prompts `extract.md`, `shorten.md` and `prune.md`
- Hermes is planned to feed mail to the brain update instead of Gmail (`apps/hermes/docs/concept.md`).

## What Mnemo is

- A server app like Chronos, run by Atlas's runner, with an `atlas.json`, a port and a health check.
- The brain's only writer. It holds its own clone of `brain`. Hestia keeps a clone for reading only.
- A small page in lib-ui:
  - the last runs and their questions
  - the writer lock (who holds it)
  - one "Improve" button per format, with the number of new captures since the last run

## The contract with Hestia

| Call | From → to | What |
| --- | --- | --- |
| `POST /api/update` | Hestia → Mnemo | The bundle: when the button was pressed, the changed threads (messages and notes), the cards, the notes pad, mail since the mail level, threads he woke or deferred. Returns a run id. |
| `GET /api/update/:id` | Hestia → Mnemo | Its steps while it runs (shown in the update's thread), then the report: one sentence, the questions, the problems, the commit. |
| `POST /api/file` | Hestia → Mnemo | His answers in the update's thread, filed straight away (today the thread's next turn writes the vault itself). |
| `POST /api/lock` / `DELETE` | Hestia → Mnemo | The writer lock, for a thread that changes the vault's structure through `open_repo brain`. Replaces `brain.withWriter`. |

The water levels stay in Hestia, since they are about Hestia's threads. They are raised only once Mnemo reports a commit.

## What moves, what stays

- **Moves to Mnemo:**
  - the run in `extract.js`
  - commit, push and the lock from `brain.js`
  - `threadexport.js`, the export part of `workfiles.js`, `notelimits.js`
  - the prompts `extract.md`, `shorten.md` and `prune.md`
- **Stays in Hestia:**
  - the button and the update's thread
  - making the bundle (it reads Hestia's own store)
  - the Gmail read, until Hermes takes it over
  - reading the brain for threads (`readPreload`, wikilinks, `readVaultFile`)
- **Shared:** Mnemo has to run a model too. Hestia's agent runtime (`agent.js` and `providers/`, with Claude and Codex) moves into `packages/lib-agent`, which both apps use. This is the largest part of the work.

## The improvement loop in Mnemo

- One job per format: mails, presentations, documents, stories, icons, opportunities, thinking. It reads the captures and the pool against the `Agent/` file, promotes, cuts, prunes the pool and commits, as `Learning From Feedback.md` describes.
- It runs from a button. The brain changes only when you press something, and nothing runs on a schedule (10-11 and 13-11-2026). That rules out my earlier idea of running it after N captures. The count beside the button shows when a run is worth it.
- Captures still come in through the brain update, as today.

## Steps

1. `packages/lib-agent`: Hestia's agent runtime moved out, Hestia using it, no behaviour change.
2. Mnemo skeleton: the app, its clone of `brain`, the lock, the page. Hestia's lock goes through it.
3. The brain update moves: the contract above, Hestia's button calls Mnemo. There is no local fallback in Hestia, so two writers can never run at once. If Mnemo is down, the button says so.
4. The improvement loop as Mnemo's jobs.
5. Later, each its own step: Mnemo writes `data-project-atlas/apps/mnemo` instead of `brain`, Hestia reads through Mnemo, and Hermes delivers the mail.

## Open decisions

1. **Where Mnemo runs while Hestia hands over to the Pi.** Atlas runs apps on the laptop. When the laptop is off and Hestia is on the Pi, the button finds no Mnemo. Options: Mnemo follows Hestia to the Pi in the same handover (recommended until the mini PC arrives), or the update waits until the laptop is on.
2. **Which brain step 3 writes.** Still `fburgerdev/brain`, with the move to `apps/mnemo` as step 5 (recommended, since threads and `open_repo brain` hang on it), or `apps/mnemo` right away.
3. **Build order.** Steps 1 to 3 as one stack, step 4 after (recommended), or the loop first.
