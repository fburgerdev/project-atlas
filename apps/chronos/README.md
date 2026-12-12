# Chronos

Chronos owns the calendar and its Google bindings. Start with the [vision](VISION.md) and [calendar interactions](../../docs/architecture/interactions.md#keeping-the-calendar-current) for decisions, current behavior and gaps.

## Entry points and state

The [HTTP server](server.mjs) serves the read-only day and week calendar at `/` and `/calendar`. The [inspector](public/inspector.html) at `/inspector` shows service calls, entries and sync state. Feed subscribers can read `/calendar.ics`. The [Hestia client](../hestia/server/chronos.js) reads entries and events, submits mutations, resolves conflicts and starts refreshes. Writes and conflict access require a trusted service credential.

By default the [calendar service](lib/service.mjs) seeds `CHRONOS_DATA/calendar.json` once from `Core/Calendar.md` if available, then writes locally. It can migrate legacy `entries.json` rows. It keeps pending operations, Google bindings, reconciliation bases, completed request IDs and conflicts in `calendar-sync.json`. The injected `writeCalendar` option exercises the older vault-backed path.

[Source lookups](lib/sources.mjs) discover Athena for projects and optional follow-up dates. People come from Hermes when available, otherwise Agora. Both use the existing `agora` assignment key. The [Google provider](lib/google.mjs) currently supports two-way synchronization, including imports and conditional writes.

The [inspector catalog and data adapter](inspector.mjs) describe incoming and outgoing operations. Peer labels describe expected consumers. The [shared inspector](../../packages/lib-ui/README.md#relationship-inspector) restricts reads to local requests and retains the latest 100 exchanges in `CHRONOS_DATA/inspector-exchanges.json`. Its histories contain operation IDs, status, timestamps, duration and allowlisted shape metadata. Calendar text and sign-in material stay outside the journal.

## Run

Run `npm start` in this directory (default port 4720). Run the Node tests with `npm test` and the headless inspector test with `python -B -m unittest discover -s test -p test_inspector.py`. The browser test requires Python Playwright and Chromium or a browser specified by `CHROME_BIN`.
