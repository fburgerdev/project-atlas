# The vault on Mnemo

**Abstract.** One switch in Hestia's `config.json` moves the vault from its own repo (`brainRepo`) onto the folder `apps/mnemo` of the data repo `fburgerdev/data-project-atlas`, where Atlas is the only writer (`docs/data.md` in project-atlas). Off by default; off, the app does exactly what it did before. On, the app clones the data repo itself (partial, checked out only in `apps/mnemo`), reads the vault there, and hands every commit to Atlas instead of pushing. The old brain repo is then not used at all, and nothing here ever writes to it.

## What changes when it is on

| | `"mode": "brain"` (default) | `"mode": "atlas"` |
| --- | --- | --- |
| Clone | `brainRepo` into `brainDir` (`<data>\brain`) | `vault.repo` into `vault.dir` (`<data>\mnemo`), `--filter=blob:none`, sparse to `vault.prefix` (minus `hiddenPaths`) |
| The vault folder (`brainDir`) | the clone | `<data>\mnemo\apps\mnemo` |
| Brain update's commit | pushed to `brainRepo` main | committed here, then `POST {atlasUrl}/api/data/merge` with `{ from: <clone>, ref: "main", message }`; Atlas merges into main and pushes; the clone fetches and fast-forwards. One commit per update, as before |
| Atlas not there | – | the commit stays here, counted as unpushed (the brain's status line), and goes over on the next refresh, like a push that failed offline |
| A thread that opens `brain` | clone of `brain` in `repos/`, branch pushed, merged and pushed by the app | a worktree of the same clone (`worktrees/fburgerdev/brain/<thread>`), sparse to the vault; its branch is never pushed, the merge is the same hand-over to Atlas |
| Lock and Atlas lease | `fburgerdev/brain`, one at a time | the same name, so vault work stays one at a time |
| Opening `data-project-atlas` as a repo | allowed | refused: Atlas is its only writer |

Git steps on the vault are limited to its folder (`-- .`, `--relative`), so a discard or a commit never touches another app's folder.

## Taking over

1. Atlas runs on this machine as the data home (Atlas → Data shows it ready).
2. Stop the writer: no brain update running, no thread working in the vault. Best: Hestia stopped.
3. Bring Mnemo up to date with the last state of `brain`, right before the switch (with nothing writing `brain` any more, or a later commit there is lost):

   ```
   node scripts/mnemo-sync.mjs
   ```

4. In Hestia's live `config.json` (`%LOCALAPPDATA%\app-ai\config.json`):

   ```json
   "vault": { "mode": "atlas" }
   ```

   The rest has defaults: `repo` `https://github.com/fburgerdev/data-project-atlas.git`, `branch` `main`, `prefix` `apps/mnemo`, `publish` `atlas`, `atlasUrl` `http://127.0.0.1:4700`, `dir` empty (`<data>\mnemo`). The variables `APP_AI_VAULT=atlas`, `APP_AI_VAULT_REPO`, `APP_AI_VAULT_PREFIX`, `APP_AI_VAULT_PUBLISH`, `APP_AI_VAULT_ATLAS` and `APP_AI_VAULT_DIR` override them.
5. Start Hestia. It clones the data repo into `<data>\mnemo` on its first start (the old `<data>\brain` stays untouched beside it).

The vault's own texts (`AGENTS.md`, `Agent/Instructions.md` "Committing to Git", "Where the vault lives") still name `fburgerdev/brain` as the ground truth; changing them is a vault thread's work after the switch, and goes through Atlas like any other.

## Going back

Set `"vault": { "mode": "brain" }` (or remove the line) and restart Hestia. It reads `<data>\brain` again, as it was at the switch, and from then on pushes to `fburgerdev/brain` again, as before the switch. Anything filed on Mnemo meanwhile is not in `brain` and is not carried back by the app: decide what happens to it before flipping back. `<data>\mnemo` stays on disk for the next try; delete it to start that from a fresh clone.
