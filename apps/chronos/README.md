# Chronos

Chronos owns canonical calendar rows and their Google bindings. Its local [opening page](public/inspector.html) shows the services that call Chronos and the requests Chronos makes on their behalf. Select Chronos to browse dates, entries and sync state. Expanding a branch reads its current children. Select a peer to inspect individual operations and their recent outcomes.

## Entry points and state

The [HTTP server](server.mjs) serves the inspector at `/` and the day and week calendar at `/calendar`. The latter retains navigation, date and hierarchy filters, settings and its origin-checked refresh. Feed subscribers can read `/calendar.ics`. The [Hestia client](../hestia/server/chronos.js) reads entries and events, submits mutations, resolves conflicts and starts refreshes using the established APIs. Writes and conflict access require a trusted service credential.

The [calendar service](lib/service.mjs) reads the vault’s `Core/Calendar.md` and optional chase dates from `Core/Waiting For.md`. It keeps pending operations, Google bindings, reconciliation bases and conflicts in `calendar-sync.json` under `CHRONOS_DATA`. It forwards canonical edits to Hestia’s local calendar writer. [Source lookups](lib/sources.mjs) discover Athena and Agora through Atlas and cache their hierarchies. The [Google provider](lib/google.mjs) reads paginated events and sends conditional changes while reconciling them.

The [inspector catalog and data adapter](inspector.mjs) describe incoming and outgoing operations. Peer labels describe expected consumers. The [shared inspector](../../packages/lib-ui/README.md#relationship-inspector) restricts reads to local requests and retains the latest 100 exchanges in `CHRONOS_DATA/inspector-exchanges.json`. Its histories contain operation IDs, status, timestamps, duration and allowlisted shape metadata. Calendar text and sign-in material stay outside the journal.

## Run

Run `npm start` in this directory (default port 4720). Run the Node tests with `npm test` and the headless inspector test with `python -B -m unittest discover -s test -p test_inspector.py`. The browser test requires Python Playwright and Chromium or a browser specified by `CHROME_BIN`.
