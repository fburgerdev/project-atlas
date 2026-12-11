# Hestia and the GTD tree

Athena owns the ordered GTD nodes. Hestia reads `GET /api/trees/gtd` for the outline and project context. It reads `GET /api/next-actions` for sleeping actions. A wake or defer click submits the corresponding Athena action with the Hestia thread ID. A pending wake survives a lost response and retries with the same identity. The background host reconciles clarification cards from `GET /api/waiting/work`. The brain update files durable context under `Core/Context/` and uses Chronos for calendar work.

Atlas reads Hestia's loopback `GET /api/echo/export` directly for each publication. The response has version 1 and a records array. Records carry stable IDs, thread IDs, text, source `hestia`, and author `user`, `assistant` or `system`. Clarification answers also name their source and request ID. The exporter selects persisted messages, saved notes, explicit confirmations and user edits to shown text files. It skips copied history, worker threads, automated startup prompts, tool data and unsubmitted input. Saved secret values are redacted before serving. Thread, edit and answer saves notify Atlas through `POST /api/echo/dirty`.

See the [export implementation](../server/echo.js), [Athena client](../server/gtd.js), [action handlers](../server/nextactions.js) and [filing policy](../server/policy.js).
