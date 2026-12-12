# Mnemo

The [Mnemo vision](VISION.md) describes the intended knowledge service and the purpose of Echo.
The current query service indexes the Markdown vault and answers questions about notes, links,
history and where a project left off. This service is read-only. Hestia still hosts the
[scheduled knowledge update](lib/knowledge.mjs) and Atlas publishes Echo using Mnemo’s renderer.
See the [interaction map](../../docs/architecture/interactions.md#keeping-knowledge-useful-beyond-atlas)
for the current division of work and the gaps.

- Port 4730, run by Atlas on the laptop (Florian, 07-12-2026: while Hestia is on the Pi, Mnemo
  waits for the laptop). The vault is the path Atlas passes as `{brain}` (`MNEMO_VAULT`): `apps/mnemo` in
  the data home once Atlas has `brain: "mnemo"` (history then comes from data-project-atlas's git).
- Zero dependencies, Node 20+. The whole vault (about 1,300 notes) is held in memory and
  indexed in about a second; a search takes a few milliseconds.
- Freshness without git: the files are stat-ed again when a request comes more than three
  seconds after the last scan, and only changed files are read again.
- History reads git with `--no-optional-locks`, so not even the vault's index is touched.

## Knowledge review

Hestia’s **Update Brain** button and the scheduled review use the same filing process.
The active Hestia checks hourly by default. Set `MNEMO_INTERVAL_MINUTES` to change the
interval or use `0` for manual review only.

The [Echo reader](lib/knowledge-echo.mjs) starts at the first published revision it sees.
Later reviews can run solely because an Athena node, a Chronos entry or a Hestia
clarification answer changed. The reader takes titles, status, timing and explicit
answers as context. It skips calendar guests, event notes, generated knowledge and
deletions. Ordinary threads and connected inboxes keep their own progress markers.

Each update checks up to 32 changes. Hestia shows when more remain. A failed filing
keeps its input for retry, and the next page uses the same revision even when a newer
publication arrives. If Atlas is unavailable, local work can still file. The next
review checks Echo from the last successful point. The
[integration test](../hestia/test/mnemo-echo.test.mjs) exercises both paths with
temporary Git repositories and a simulated provider.

## API (GET only)

| Route | What |
| --- | --- |
| `/api/health` | notes per layer |
| `/api/search?q=…&in=Core,Threads&limit=30` | every term must occur; `"a phrase"`; accents and ß folded; Core ranked first |
| `/api/note?path=…` or `?link=…` | the note, its field lines, its links resolved like Obsidian (Core wins, `Threads/<id>` by id) |
| `/api/backlinks?path=…` | the notes linking to it, with the line |
| `/api/context?project=…&except=<thread id>` | the project's note, `Left off:`, `Status:`, its area from the Projects Index, the last thread on it |
| `/api/list?prefix=Core/Projects` | the notes under a folder |
| `/api/history?path=…`, `/api/version?path=…&sha=…` | the commits that changed a note, the note at one of them |

## Relationship inspector

The [HTTP entry point](server.mjs) opens the shared inspector at `/`. Select Mnemo for vault folders, note text and revision history. Search vault returns up to 50 matching notes. The [operation catalog and tree adapter](inspector.mjs) describe incoming vault reads and both sides of Echo forwarding. Select a map edge for one direction, or a peer for both. Athena reads notes and searches Core. The Echo viewer calls Mnemo, which forwards to Atlas. Atlas owns scheduled publication.

The shared adapter restricts inspector data and exchanges to local clients. Its bounded, redacted journal lives outside the vault in `MNEMO_DATA` (default `~/.local/share/mnemo`). The existing Echo viewer, update button and refresh interval settings remain at `/index.html`. Existing root links with a file fragment open that viewer.

## Tests

`npm test` (`node --test`): the index, link resolution, search, backlinks, context and
freshness on a made-up vault, and the HTTP routes with history on a throwaway git repo.
