# Chronos

Florian's own calendar, part of the Atlas family: the single source of truth for his time, replacing Google Calendar.

Nothing is built yet. Decided so far (06-12-2026):

- Chronos owns every entry; Hestia and the other apps read and write through it. Google Calendar is no longer the source.
- Entries carry more than Google's do, for a start a project.
- Incoming invites arrive through Hermes, the Gmail fetching app, which hands them to Chronos.
- On the phone: a web app on the Pi, later on the server.
- Inviting others still goes via Google: Chronos makes a Google Calendar entry only so the guest receives an invite.
- The vault's `Calendar.md` is generated from Chronos.
- A layer pushing to Google Calendar can be added later if wanted.

Look: `fburgerdev/lib-ui`. The icon (`public/icon.svg`) is three weeks of stars, Amber today in the middle, one Deep Sea entry.
