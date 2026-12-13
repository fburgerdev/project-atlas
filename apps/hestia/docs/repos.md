# Threads that work in GitHub repos

Any thread can work in any of your GitHub repos. Nothing needs setting up for that; this page is
about how it behaves, and about the one extra for renaming and creating repos.

## How a thread gets a repo

- **From its project.** A project note can carry a line `repo: fburgerdev/website-pbu-cologne`
  (optional; most projects have none). A thread on that project starts with that repo.
- **By asking.** In any thread, say "work in app-ai" or name the repo. Claude opens it with its
  `open_repo` tool. Just the name works for your own repos (`app-ai` is `fburgerdev/app-ai`).
- **By picking.** The repo button in the thread header opens the repo panel; change the repo
  there. Without a repo the button is not shown: tell Claude in the thread instead.

## What happens on the machine

- The repo is cloned **the moment Claude opens it**, into `repos/<owner>/<name>` in the app's
  data folder, and fetched again every time a thread opens it. Never before.
- **Threads side by side** in every repo but the vault (see below); the vault, and a repo whose
  `.app/repo.json` says `"parallel": false`, take one thread at a time. A thread holds the repo from when Claude opens it until its turn ends. Another thread
  that wants it waits, and says so in the inbox ("Waiting for fburgerdev/app-ai: "Tidy the server
  code" is working in it"). After a few minutes (`repoWaitMs` in `config.json`, default three) its
  turn is parked: it ends, keeps its place in the queue, and the app starts it again by itself the
  moment the repo is free. Nobody has to say "go on".
- **Every thread gets a branch of its own**, `claude/<thread name>-<id>`, from the repo's main
  branch. Claude commits there; what it leaves uncommitted is committed for it when the turn
  ends, and the app then pushes the branch to GitHub by itself, so the work is never on one
  computer only (`"autoPush": false` in `config.json` turns that off). Claude itself cannot
  push, switch branches, reset, delete branches or touch the remote: the app blocks those
  commands.
- Shell commands on code (tests, builds, git commits) are allowed only while a thread holds a
  repo, and file writes only inside it. The app's clone of the vault stays read-only. (A thread
  without a repo can run scripts on its own workbench, for PDF forms and Word files; see
  "Scripts on files" in the [manual](manual.md#scripts-on-files).)
- **The vault is a repo too.** A thread that changes the vault's structure or rules opens
  `brain` and works there like anywhere else. Facts stay with the brain update. The two take
  turns: the brain update holds the vault's repo while it runs, so a thread opening it waits
  (the repo panel says "The brain update is working in this repo"), and the update waits for
  a thread that holds it.
- **Every repo a turn opened is merged by itself**, one after another in the order the turn
  opened them. If one does not go in (failing tests, a clash), the ones after it wait for it.

## Resuming on another device

Hestia compares the saved branch here and on origin before opening or publishing it.
Publication waits for a successful fetch. If the pushed branch is newer, Hestia
fast-forwards the local copy. If both copies
have independent commits, review both before proceeding. A missing pending branch,
unsaved work that cannot be committed or an unregistered worktree also needs inspection.
The repo panel identifies a saved branch unavailable on this device. Check GitHub and
the previous device before deciding whether work remains. For a merge that removes a
pushed thread branch, Hestia publishes the target and removes the expected source tip
together. A concurrent change to that tip keeps the merge pending.

[The recovery test](../test/ship-recovery.test.mjs) uses a real Git remote on disk and
simulates GitHub checks, including a handover to a device with an outdated local branch.

## Threads side by side in one repo

Florian's decisions, 23-11-2026. Every repo lets several threads work in it at the same time,
except the vault, which stays one thread at a time (the brain update and the threads changing it
take turns). A repo can opt out, and name its shared folders, in a file on its main branch,
`.app/repo.json`:

```json
{
  "parallel": true,
  "shared": {
    "writable": ["takes", "renders", "films", "edit/work"],
    "addonly": ["films/final4k"],
    "readonly": ["fonts"]
  }
}
```

- **Worktrees on demand.** The first thread works in the main copy in `repos/`, as before. A
  thread that comes while another works there gets a worktree of its own, in
  `worktrees/<owner>/<name>/<thread>` in the app's data folder, on its own branch, and keeps it until
  its branch is merged (or the thread is deleted). `"parallel": false` makes a repo one thread at a
  time again.
- **The lock has two forms.** A normal turn shares the repo with the others. A turn that needs the
  repo quiet takes it alone: `open_repo` with `exclusive: true`, which Claude does by itself for
  migrations, renames, dependency upgrades, changes to `.app/repo.json` and writing into a
  read-only folder, and says so in the thread. It waits until the turns already working there
  have ended, and no new one starts meanwhile. Waiting longer than a few minutes parks the turn,
  as above.
- **Holding the whole app quiet** (06-12-2026) goes beyond one repo, for work such as renaming
  many repos: `hold_everything`, a tool only threads on the Atlas app get (their repo is
  `fburgerdev/app-atlas`, `atlasRepo` in the config, or their project is Project Atlas), usable
  only while the turn holds the Atlas repo. What runs finishes (turns, merges, the brain update,
  the card run), nothing else starts, and the tool answers once it is quiet. The holder and its
  stack's subthreads keep working. It ends when the holder's work ends (its turn, or the last
  turn of its stack), with `release_everything`, or with a restart; there is no time limit. What
  waited starts by itself, in order. `server/hold.js`, on the lock in `server/gate.js`.
- **Each target has its own merge queue.** Two branches going into main wait their turn.
  Separate stack branches can pass their checks at the same time. An exclusive turn holds
  merges back until it ends. A thread's next turn waits for the merge of its last one.
- **Shared folders** live once, in `shared/<owner>/<name>/`, and are linked into the main copy and
  every worktree. A folder a copy already had is moved in the first time. They are never synced to
  the Pi, and a folder git tracks files in is never shared.
  - **writable**: any thread writes, overwrites and deletes, as in one copy. Without a `shared`
    list in `.app/repo.json`, every top-level folder git ignores is shared this way by itself,
    including ones that appear later ("put any new not git tracked data to shared"), except the
    folders tools make for each copy (`node_modules`, `.venv`, `__pycache__`, `dist`, `build` and
    the like).
  - **add-only**: new files go in, from a thread or from you dropping them in; a file once written
    is never changed, renamed or deleted. Tools that write a temporary file and rename it need a
    writable folder instead.
  - **read-only**: nothing goes in or out, except in a turn that holds the repo alone.
  - An add-only or read-only folder may sit inside a writable one (`films/final4k` inside `films`).
  - On Windows, Windows' own access rules hold add-only and read-only, against Claude's tools,
    scripts and git alike: a plain read-only flag does not, and git following a link would empty
    the folder. The app takes its links out before it deletes a worktree. At the end of every turn
    the app also checks what changed; a turn that broke the rules, or changed `.app/repo.json`
    without the repo to itself, is noted in the thread and not merged until you have written there.

## Atlas holds the editing rights too

Florian, 07-12-2026: Atlas manages the repos, every repo a thread opens. Step 4 of
`docs/data.md` moves that over in parts; this first part moves the **leases**, the editing
rights. Worktrees, shared folders and the merge queue stay here in `server/repos.js` for now.

- **Both locks.** Hestia's own lock (above) stays as it is. Each time it would hand a repo to a
  thread or to the brain update, it first asks Atlas (`http://127.0.0.1:4700`, `ATLAS_URL` to
  point elsewhere) for a lease of the same form (`server/atlaslease.js`). Atlas's rules are the
  same: shared by many, exclusive for one, the vault one at a time.
- **Atlas's answer is binding while Atlas answers.** A queued lease means the thread waits,
  exactly as when another thread holds the repo here: the same waiting line in the inbox, the
  same parking after `repoWaitMs`, the same start by itself once Atlas grants it. Hestia polls a
  waiting lease every 2 s and renews a held one every 30 s; Atlas drops a lease not renewed for
  2 minutes, so a crashed Hestia never blocks a repo for long.
- **Standalone installations** continue under Hestia's local lock during an Atlas outage and register held repos when Atlas returns.
- **Paired installations** require a live director and a current grant. Hestia checks the local Atlas configuration for director peers. Set `atlas.multiDevice: true` in Hestia's config or `ATLAS_MULTI_DEVICE=1` in its service environment when the two services have separate config locations. The local Atlas status endpoint `GET /api/director` identifies the device, owner, active state and epoch. Repository commands, file edits and publication recheck the grant. An inactive director, a changed epoch, an expired lease or a disconnect pauses execution. Queued requests retry while the thread waits.
- Atlas's **Repos** view shows who holds which repo, shared or alone, since when, and who waits.

Pairing must create the empty device-local marker `director-paired` beside Atlas's `config.json` before enabling the group. Hestia also creates it when it reads director peers or sees `paired: true` from `GET /api/director`. Its presence fences repository work across restarts even if Atlas is offline and the pairing config is missing. For separate service data paths, point Hestia's `atlas.atlasConfigFile` at the local Atlas configuration so both services use the same marker.

## Stacks: one thread leading several

Florian's decisions, 29-11-2026. Threads side by side in one repo clashed at merge time
(12 of 19 Cruise Game threads), because nothing coordinated them. A stack does: one lead thread
cuts the work into tasks, and each task is built by a subthread of its own.

- **The lead** is an ordinary thread on the repo, the only one you write to. It starts tasks with
  `stack_task` (a brief that stands alone: the goal, the files the task owns, what counts as
  done), waits with `stack_wait`, and hears of each subthread when it finishes, with its report.
  It answers or corrects one with `stack_message` and gives one up with `stack_drop`. While it
  waits, it returns to your inbox for input. Closing it is available once the current
  tasks finish or are dropped and the final merge has stopped running.
- **Subthreads** are hidden threads (`kind: stack-task`). Each works in a worktree of its own,
  gets only its brief, and never asks you anything. At most three run at once
  (`"stack": { "maxRunning": 3 }` in `config.json`); the rest wait their turn. You can open one
  from the lead's stack line to watch it, but not write in it. What it changed outside the files
  it owns is named to the lead.
- **The stack's branch.** The first task makes `stack/<lead>-<id>` on GitHub from main. Each
  subthread's branch is tested and merged into it, one at a time, exactly as a branch into main;
  a clash is fixed by the subthread that came second, with the usual fix turn.
- **Into main as one.** When every task is in and a turn of the lead ends, the
  stack's branch goes into main by itself (tested on GitHub, main brought in, merged), through a
  hidden merger thread (`kind: stack-merge`) that also fixes a clash with main. The lead gets a
  note. Main never holds half a round. A new task after that starts the next round.
- **Saved nowhere.** Subthreads and the merger are not written to the vault's `Threads/`, not
  filed by the brain update, and not in the daily report; only the lead's conversation counts.
  Once the lead is closed and its stack is through, they are deleted with their worktrees.

## Project Atlas plans

Ask Hestia for a plan to review or copy into Codex. Hestia reads the default branch and revises
one Markdown artifact in the conversation. Planning does not create a working branch or schedule
a merge. The old **Build** queue is retired. See the [development workflow](../../../docs/architecture/development.md).

To implement a change directly in Hestia, explicitly ask it to make the change here. Project Atlas
uses the same thread branches as other repositories. There is no separate builder to dispatch.

## Into main by itself

The following applies to direct repository work inside Hestia. A separate Codex session handles its own tests and publication.

Hestia tries to save and push the thread branch even after a stop or provider error. Automatic
publication waits until a successful coding turn reopens that repo and finishes the work. Asking
a question about the interruption leaves the draft alone.

After a successful coding turn the app works in the background.

1. Hestia checks the branch against the target. Where possible it waits for GitHub Actions
   without locking the repo. Other repositories can fall back to local tests if GitHub is
   unreachable or no run starts within four minutes (see `"ci"` in `config.json`).
2. It takes the repo lock for local checks and merging. It discards files left by local tests.
3. If checks pass or the repo has no tests, it merges the branch, pushes main and deletes the branch.
4. It records the result in the thread, including test failures and conflicts.

For Project Atlas with GitHub CI and parallel work enabled, Hestia brings the latest target into
the thread branch and waits for the `tests.yml` workflow on that commit. It advances the target to the tested
commit and deletes the source branch in one push, conditional on both remote tips. An interrupted
check or a target that moved queues another merge attempt under the existing retry limits.

For the app's own repo, a merged change reaches the running app with its next self-update,
within ten minutes. If the new version does not start, the self-update goes back.

`"autoMerge": false` in `config.json` turns step 3 off, so merging is your button again.

## The buttons

The repo panel shows the branch, its commits, and every changed file with its diff. Its buttons
do by hand what the app otherwise does by itself:

- **Push and open pull request** pushes the branch and opens GitHub's page for a pull request.
- **Only push** pushes the branch, nothing more. Rarely needed now: the branch is pushed by
  itself when a turn ends. It is there for when that did not get through (offline).
- **Merge into main** (click twice) merges the branch into main, pushes main and deletes the
  branch. If main has moved on in a way that conflicts, it refuses and tells you; ask Claude in
  the thread to bring the branch up to date.

Each push and merge is noted in the thread, so the next brain update knows.

## Renaming and creating repos

Claude can rename a repo, create a new one or change its description, from any thread,
including the thread a brain update runs in. Only when you ask for it; it cannot delete
a repo. A rename moves the app's copy, updates every thread on that repo, and is noted in the
thread so the next brain update fixes the `repo:` lines and mentions in the vault.

These go through the GitHub API, which needs a token. The app first uses the one git already
has on the machine (Git Credential Manager on Windows, the credential store on the Pi). If that
does not work, make a token and put it in `config.json`:

1. GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens →
   Generate new token.
2. Repository access: All repositories. Permissions: Administration (read and write), Contents
   (read and write), Metadata (read).
3. In `config.json`: `"github": { "owner": "fburgerdev", "token": "github_pat_…" }`. Restart the
   app. `config.json` is never committed.
