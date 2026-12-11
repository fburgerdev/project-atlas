# Athena

## Relationship map

The opening page maps inbound callers and outbound dependencies. Select Athena to expand local workflow trees and waiting rows with their evidence decisions. Select a peer or a directed edge to inspect its operations and recent status history. The loopback-only inspector reads committed state without polling or applying changes. Its bounded redacted journal is stored in `inspector-exchanges.json` in Athena's data directory.

## Dashboard

Open **GTD dashboard** from the map, or visit `/dashboard`. The dashboard loads the current graph from Mnemo. **Refresh** also joins the scheduled Hermes and Hestia checks. The settings link opens the Connections view in Atlas.

`GET /api/dashboard` and `POST /api/dashboard/refresh` return the graph, instructions, recent changes, connection statuses, settings URL and panel errors. A failed graph read returns empty nodes and an error. Athena keeps the last successful comparison snapshot and the latest 40 graph changes and manual refresh outcomes in `dashboard-history.json` in its data directory.

The instructions are read-only here. To edit app-wide guidance, have Hestia open the Project Atlas repo and edit `apps/athena/AGENTS.md`. To edit workflow guidance, update the `instructions` field in the active Athena data home's `workflows/gtd.json` through the Atlas data checkout on the service host. The same file defines the types and transitions used by the local tree API. Both readers pick up file edits on their next request.

## Ordered workflow trees

Local clients read `GET /api/trees/gtd` or `/api/trees/oater`. The response contains the workflow definition, current revision and nodes in sibling order. POST JSON to the same URL with the revision from that read. A successful edit returns the affected ID and new revision. On HTTP 409, reread before retrying.

Commands are `add` (type, title, optional parent and zero-based sibling index), `rename` (id, title), `move` (id, optional parent and index), `remove` (leaf id), and `transition` (id, state, optional condition). Omitting parent on move keeps the current parent. Explicit null moves to the root. Omitting index appends to the siblings.

Startup copies missing bundled definitions into `workflows/` under Athena's data directory and preserves existing definitions. Set `ATHENA_WORKFLOWS` to use an existing directory of definitions instead. Keep type and state keys compatible with saved nodes. Each workflow has its own revisioned tree under `trees/`. Existing trees remain in place. The dashboard reads its GTD graph from canonical Mnemo Markdown independently of these trees.

Athena assesses incoming Hermes messages against the person tables in Mnemo's `Core/Waiting For.md`. Hestia presents open questions and applies exact-row resolutions to the canonical markdown. Hestia continues to add rows for outgoing requests.

## Start on the active Hestia background host

1. Run Hermes with its mail or chat provider connected. Run Mnemo against the canonical vault that Hestia writes. The Atlas local runner supplies `MNEMO_VAULT` and `HERMES_BRAIN` from its brain setting. Set these explicitly for standalone or Linux unit installations if their defaults point elsewhere.
2. Provide a Codex CLI signed in **with ChatGPT as the account running Athena**. Athena checks `ATHENA_CODEX_BIN`, then `APP_AI_CODEX_BIN`, then the CLI installed with Hestia's dependencies, then `codex` on PATH. An override names an executable. Check its `login status` in the service user's environment, including the same `CODEX_HOME` if set. The model defaults to `gpt-6.2-sol` and can be set with `ATHENA_MODEL`. The Atlas seed registry lists no required connection for Athena. Neither its Linux install step nor its local manifest provisions Codex or a login. Hermes's classification credential does not sign Athena in.
3. Include `athena`, `hermes` and `mnemo` in the Atlas local runner's configured `run` list (or `ATLAS_RUN`) if Atlas starts these apps. Both Athena manifests start `node server.mjs` in `apps/athena`. For standalone use, run that command from the same directory in the monorepo. The local runner sets `ATHENA_DATA` and `ATLAS_APP_DATA`. Without either, Athena uses `~/.local/share/athena`. Give the service user write access to this persistent directory.

| Caller and destination | Default and overrides |
| --- | --- |
| Hestia → Athena | Loopback port **4760** (`PORT` on Athena). Hestia uses `config.athena.url`, then `ATHENA_URL`, then Atlas discovery and finally the default loopback URL. Use a direct loopback URL on the writer host. Athena rejects work/receipt requests carrying an Origin, Forwarded or X-Forwarded-For header, or a non-local Host. |
| Athena → Hermes | `HERMES_URL`, default `http://127.0.0.1:4950`. Set the same `HERMES_KEY` in Athena when Hermes requires it. Feed and exact evidence calls send it as `x-hermes-key`. Hestia's Hermes client also accepts `config.hermes.key`. |
| Athena → Mnemo | `MNEMO_URL`, default `http://127.0.0.1:4730`. Athena needs read access to the Waiting For note, linked notes and Core search. |
| Athena → Hestia | `HESTIA_URL`, default `http://127.0.0.1:4317`. Match Hestia's configured port (`APP_AI_PORT` overrides it). Hestia checks the Host and serves persisted answers at `GET /api/clarifications/answers?source=athena`. |

Set explicit Hermes and Mnemo URLs for non-default ports. The feed and Waiting For note readers use the environment or their fixed defaults. The original-message and context readers additionally try Atlas discovery. Explicit URLs keep both reads on the same instance.

The first successful poll establishes a baseline. Each later poll uses Hermes's saved publication cursor. An eligible message must postdate Athena's first observation of that exact row. Consequently a row and reply first seen together may require manual handling. Trigger tables and duplicate identical rows are excluded. Decisions, questions, receipts and the cursor share one atomically replaced `waiting.json`. Failed evidence calls retry on a subsequent poll.

## Writer cutover

Deploy the matching Hestia runtime on the active host. Its manifest has no local start command. Its background writer runs outside fake mode, first after one minute and then every three minutes. Keep Hestia's `mail` setting at `hermes` for outgoing requests. Hestia needs its normal vault writer lock, a ready writable clone, and the configured Git or Atlas publication path.

The first successful Hestia refresh of `GET /api/waiting/work` reconciles clarification cards and writes `athena-waiting-active` under Hestia's data directory. **An empty work list activates the writer.** This marker suppresses legacy Hermes inbound closures on later rounds, including during an Athena outage. It is local to each Hestia data directory. Check startup on each host that may take over. Hestia posts a JSON receipt to `/api/waiting/applied` after processing a resolution. It persists receipts locally for retry.

Readiness requires more than `GET /api/health`. Health reports the HTTP listener. Check that the Hermes changes endpoint accepts the service key, Mnemo returns the canonical note, Hestia returns an answers array, and the Codex login and model are available before enabling the writer. The work endpoint can return valid empty arrays even when the feed or model is unavailable. Athena reports failed polls as `Athena feed:` and failed answer pulls as `Athena answers:` in the service log.

