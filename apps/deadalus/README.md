# Daedalus

The [vision](VISION.md) describes the improvement cycle. The [interaction map](../../docs/architecture/interactions.md#learning-from-my-work) distinguishes the current feedback collector from the intended instruction updates. The app name is Daedalus. Its existing [app ID and storage path](atlas.json) use `deadalus`.

## Current service

The [server](server.mjs) listens on loopback at port 4750 by default. The [page](public/index.html) reads `GET /api/artifacts` for names, titles, version numbers and links to Hestia. `GET /api/health` reports service health. The [private request check](../atlas/client/private-request.mjs) uses `DAEDALUS_OWNER_LOGIN` for forwarded owner access.

On first use the server seeds its local `Artifacts/` from the configured brain if available. The [Echo consumer](../echo-consumers.mjs) reads Hestia records every 15 minutes by default. `DEADALUS_INTERVAL_MINUTES` controls polling. This interval is independent of when a person should be offered an improvement round.

| File under `ATLAS_APP_DATA` | Purpose |
| --- | --- |
| `consumer.json` | Last attempt and completed Echo revision |
| `threads.json` | Latest artifact references, selected user turns and extracted feedback by thread |
| `Artifacts/Hestia/<thread hash>.md` | Generated links and comments for a thread |
| `Artifacts/Hestia/Pool.md` | Generated list of reusable observations from closed threads |
| `echo-publication.json` | Markdown for [Mnemo’s Echo renderer](../mnemo/lib/echo-sources.mjs) |

The server passes [workflows.md](workflows.md) to the model as extraction guidance. The file describes a broader workflow than the server implements. Generated pages and the pool can be replaced during processing. They are unsuitable as durable, manually maintained instructions.

Run `npm test` in this directory for the page and [replay tests](echo.test.mjs). Run `npm start` to start the service.
