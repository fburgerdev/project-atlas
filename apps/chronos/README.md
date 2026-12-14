# Chronos

Chronos owns private events and Google publishing. Athena owns productivity events. Start with the [vision](VISION.md) and [calendar interactions](../../docs/architecture/interactions.md#keeping-the-calendar-current) for decisions, current behavior and gaps.

## Entry points and state

The [HTTP server](server.mjs) serves the day and week calendar at `/` and `/calendar`. The [inspector](public/inspector.html) at `/inspector` shows service calls, entries and sync state. Feed subscribers can read `/calendar.ics`. The [Hestia client](../hestia/server/chronos.js) reads entries and events, submits mutations, resolves conflicts and starts refreshes. Writes and conflict access require a trusted service credential.

The [calendar store](lib/owned-store.mjs) seeds a new workspace from `Core/Calendar.md` once. The first upgrade verifies a local `calendar-before-outbound.json` before retiring recognized Google imports. It retains local events, receipts and unresolved conflicts. Chronos stores private and pending-review events in `calendar.json`, with Google bindings, retries and receipts in `calendar-sync.json`. The [Athena owner](../athena/lib/calendar.mjs) stores linked entries in its own `calendar.json`. A temporary `calendar-transfer.json` lets Chronos finish interrupted changes against the expected Athena revision. Recover both owners from a consistent checkpoint.

[Assignment](lib/owners.mjs) links exact area and project labels and asks Athena’s model about other events in batches of up to 20. Use the review panel above the calendar to select a group or subset and choose a destination. Private events and unresolved matches remain in Chronos. The owner decision is independent of Google publishing.

[Source lookups](lib/sources.mjs) discover Athena for projects and optional follow-ups. People come from Hermes when available, otherwise Agora. Both use the existing `agora` assignment key. The [outbound publisher](lib/outbound.mjs) runs on changes, scheduled refreshes and Update info. It skips past and imprecise dates and never sends follow-ups. Tentative events leave the slot free. Invitations require a separate request. A delivery conflict requires review. The server and integration tests use the same one-way publisher. Calendar Markdown serves only as a migration source.

The [inspector catalog and data adapter](inspector.mjs) describe incoming and outgoing operations. Peer labels describe expected consumers. The [shared inspector](../../packages/lib-ui/README.md#relationship-inspector) restricts reads to local requests and retains the latest 100 exchanges in `CHRONOS_DATA/inspector-exchanges.json`. Its histories contain operation IDs, status, timestamps, duration and allowlisted shape metadata. Calendar text and sign-in material stay outside the journal.

## Run

Run `npm start` in this directory (default port 4720). Run the Node tests with `npm test` and the headless inspector test with `python -B -m unittest discover -s test -p test_inspector.py`. The browser test requires Python Playwright and Chromium or a browser specified by `CHROME_BIN`.
