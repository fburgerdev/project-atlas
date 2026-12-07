# Chronos

Florian's own calendar, part of the Atlas family: the single source of truth for his time, replacing Google Calendar.

Decided (06-12-2026):

- Chronos owns every entry; Hestia and the other apps read and write through it. Google Calendar is no longer the source.
- Entries carry more than Google's do, for a start a project.
- Incoming invites arrive through Hermes, the Gmail fetching app, which hands them to Chronos.
- On the phone: a web app on the Pi, later on the server.
- Inviting others still goes via Google: Chronos makes a Google Calendar entry only so the guest receives an invite.
- The vault's `Calendar.md` is generated from Chronos.
- A layer pushing to Google Calendar can be added later if wanted.

## What is built

- **Entries** with title, time or all-day, project, kind (`action`: he acts on it; `landscape`: it happens anyway), location, notes, guests. Kept in `entries.json` in the data folder (`CHRONOS_DATA`, default `~/.local/share/chronos`).
- **Projects** come from the brain's `Core/Projects/Projects Index.md` (areas and their projects; `CHRONOS_PROJECTS_INDEX`, from Atlas's `{brain}`: `apps/mnemo` in the data home once Atlas has `brain: "mnemo"`; run without Atlas, Hestia's brain clone on the device), plus any name already used on an entry. Filtering by an area shows its projects' entries too.
- **Week and day view**, the day view on phones; click an empty slot or "+ New" to add, an entry to edit. Keys: ← → to move, `t` today, `n` new.
- **Import from Google Calendar** (⋯ menu): reads the primary calendar, 6 months back to 18 months ahead, recurring events as single entries. Importing again refreshes what came from Google and keeps the project and kind set in Chronos. Uses the Google connection Atlas hands to the device (`lib/atlas-connect.mjs`); it never writes to Google.
- **`/calendar.ics`**: every entry as an iCalendar feed.

Not yet: invites to guests via Google, Hermes handing over invites, Hestia reading and writing through Chronos, `Calendar.md` generated, repeating entries made in Chronos, the data in a git data repo.

## API

| | |
| --- | --- |
| `GET /api/health` | `{ ok, app }` |
| `GET /api/entries?from=YYYY-MM-DD&to=YYYY-MM-DD` | entries overlapping the range (no range: all) |
| `POST /api/entries` | add one |
| `GET`, `PATCH`, `DELETE /api/entries/:id` | one entry |
| `GET /api/projects` | `{ name, area, kind: area \| project \| other }` |
| `POST /api/import/google` | `{ from?, to? }` → `{ fetched, added, updated, skipped }` |
| `GET /calendar.ics` | the feed |

Times are ISO with offset (`2026-12-08T10:00:00+01:00`); all-day entries use dates, the end exclusive.

## Run

`npm start` (port `PORT`, default 4720), `npm test`. No dependencies, Node 20+. Installed on devices by Atlas (`atlas.json`).

Look: lib-ui (`packages/lib-ui`) (`public/tokens.css` is a copy). The icon (`public/icon.svg`) is three weeks of stars, Amber today in the middle, one Deep Sea entry. On the page Amber marks now, Deep Sea an entry with a project, an Amber dot an action.
