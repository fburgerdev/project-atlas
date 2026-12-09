# Athena

Athena assesses incoming Hermes messages against the person tables in Mnemo's `Core/Waiting For.md`. Hestia presents open questions and applies exact-row resolutions to the canonical markdown. Hestia continues to add rows for outgoing requests.

Start Athena through Atlas on the machine running Hermes, Mnemo and Hestia. The local and Linux manifests run `node server.mjs` on loopback, port 4760 by default. Atlas supplies the data folder via `ATHENA_DATA` or `ATLAS_APP_DATA`. The standalone fallback is `~/.local/share/athena`. The service reads `HERMES_URL`, `MNEMO_URL`, `HESTIA_URL` and optional `HERMES_KEY`.

The first successful poll establishes a baseline. Each later poll uses Hermes's saved publication cursor. An eligible message must postdate Athena's first observation of that exact row. Consequently a row and reply first seen together may require manual handling. Trigger tables and duplicate identical rows are excluded. Decisions, questions, receipts and the cursor share one atomically replaced `waiting.json`. Failed evidence calls retry on a subsequent poll.

Hestia consumes `GET /api/waiting/work`, reports exact-row outcomes to `POST /api/waiting/applied`, and publishes answers at `GET /api/clarifications/answers?source=athena`. Install the matching Hestia writer when activating Athena and disable the legacy Hermes inbound closure path there. Startup alone does not change Hestia configuration.

