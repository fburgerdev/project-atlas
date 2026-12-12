# Atlas Contracts: structure

## Paired Atlas services

Local clients resolve registered services through discovery. On paired devices, addresses use the local Atlas prefix `/api/apps/<app>/`. Preserve the path prefix when appending an endpoint. The router resolves the recorded owner on each request and streams the response. A service or director outage can return 503. Retrying a write after losing a response requires the application's own idempotency contract.

The dashboard reads `GET /api/director` and submits a destination device to `POST /api/director/move`. Use `POST /api/director/retry` to resume a pending move. Each managed app publishes its new owner after the receiving instance passes its health check. See the [director architecture](../../../docs/architecture/director.md).

**Abstract.** Atlas holds the contracts: the ground truth that every app, device and connection has to match. Atlas checks them and never bends them. When an app breaks a contract, Atlas brings the app back into line. It doesn't write the code itself: it raises the break in one repair thread for all apps, which Hestia shows, or Atlas's own backup chat if Hestia is down. Florian repairs Atlas by hand. The whole thing is a graph, and Atlas shows it as one. The first thing to build is the app manifest, the checker and the graph view.

## Catalogue, installation and running apps

The [registry seed](../seed/registry.json) lists shipped apps under stable IDs, including legacy IDs. On each registry load the [catalogue migration](../catalogue.mjs) restores missing entries and upgrades known default descriptions. The next registry save persists those changes. Each app's atlas.json describes how Atlas runs it. Each web app also links its own browser manifest from its public launch page. The [localhost installation checks](../checks/installable-apps.mjs) start the twelve services and read their launch pages, manifests and icons. Odysseus installs through Electron.

The [server](../server.mjs) exposes live.runningInstances on GET /api/state. It asks authenticated peers for device-local service and process checks. The [inventory collector](../running.mjs) joins those reports to registry installs by app ID and device, probes reachable web URLs and keeps discovered peer installs in memory between checks. An unreachable peer can leave an instance unverified. checkedAt records when Atlas checked. Loopback launch links are available only on the owning device.

The [dashboard](../public/app.js) keeps the selected running instance by install key across refreshes. It embeds the selected web page when the response permits a preview. Atlas and native apps use status cards. Other status checks remain available below the slides.

## Principles (Florian, 06-12-2026)

- Contracts are Project Atlas's ground truth. They are never fixed to suit an app; the app is fixed to suit them.
- Atlas repairs everything else. Florian repairs Atlas by hand, which should never be needed.
- Atlas doesn't write code into itself. A repair goes to a thread, shown in Hestia.
- If Hestia is down, Atlas has a backup chat of its own.
- Atlas owns the repair threads and stores them in `data-atlas`.
- A business or open source later, not now.

## The parts of the graph

| Node | Examples |
| --- | --- |
| App | Atlas, Hestia, Hermes, Lyra, Browser, Chronos |
| Device | Laptop, Pi, the coming server, phone |
| Connection | Claude, ChatGPT, Google, Spotify, Tailscale, GitHub |
| Brain folder | the Hermes folder, `Artifacts/Opportunities/`, `Work/`, `Threads/` |
| Library | lib-ui |

Every edge is a contract.

## Contract types

| # | Type | Between | Example | What is checked |
| --- | --- | --- | --- | --- |
| 1 | Manifest | Atlas ↔ every app | each app carries `atlas.json` | the file exists and matches the schema |
| 2 | Brain folder | app ↔ brain | Hermes owns its message folder; Hestia writes opportunities | the folder exists, the files match their format, only the owner writes there |
| 3 | App to app | app ↔ app | Hermes → Hestia (mails and WhatsApp needing an answer, WhatsApp for the brain update, Waiting For events); Atlas → Hestia (repair threads) | the endpoint or file exists and the format matches |
| 4 | Design | lib-ui ↔ every app | palette, rounded corners, star icon | the app uses lib-ui, at a version that isn't too old, with no stray colours |
| 5 | Connection | app ↔ connection | Lyra ↔ Spotify, Hermes ↔ Google | the credential is valid and has the scopes the app needs |
| 6 | Device | app ↔ device | Hermes on the Pi, always on | the service runs and comes back after a reboot |

The manifest (1) declares the app's side of all the others: which devices it runs on, which connections and brain folders it needs, its lib-ui version and its data repo. Every other check starts from it.

## A contract has two halves

- **Check:** machine-readable and deterministic, no AI. Cheap, so it can run often.
- **Intent:** one or two sentences in plain language ("Hermes writes one file per message here; nothing else writes here"). This is what the repair agent works from, so its fix keeps the meaning and doesn't just make the check pass.

## The loop

1. **Check.** On every commit to an app's repo, only the contracts that touch that app. Plus a sweep for drift nobody commits (an expired token, a service that's down), run from the always-on device.
2. **Match:** the edge stays green.
3. **Break:** Atlas writes the break into the repair thread. The repair agent proposes a fix to the app, never to the contract.
4. **Florian accepts** the proposal in Hestia, or in Atlas's backup chat. The fix is merged and the check runs again.
5. **No fix possible:** the thread stays open and turns red, for a deeper coding session.
6. **The contract itself is wrong:** only Florian changes it, as development on Atlas, never through a repair.

## Repair threads

- One repair thread for all apps (Florian, 06-12-2026), stored in `data-atlas`.
- Hestia shows it, under contract 3 (Atlas → Hestia).
- If Hestia doesn't answer, Atlas opens the same thread in its own backup chat. It's the same thread with the same history, just in another window.
- A break in Hestia goes into the same thread. That's exactly the case the backup chat exists for.

## Graph view in Atlas

- Nodes as above, one secondary colour per type.
- Edges coloured by state: Moon when the contract holds, Amber when a fix is proposed, Soft Red when it's broken.
- Clicking an edge shows the contract (check and intent) and the last check. Clicking a node shows all its contracts.
- Blast radius: select lib-ui or a brain folder and every edge that depends on it lights up.

## Build order

1. The manifest schema, and manifests in Atlas, Hestia, Hermes, Lyra, Odysseus and Chronos. Built 06-12-2026.
2. A deterministic checker for types 1, 2, 5 and 6, and the graph view. This is useful before any repair exists. Built 06-12-2026.
3. The repair thread in `data-atlas`, with Atlas's backup chat.
4. Contract 3: Hestia shows the repair thread.
5. The repair agent: a fix proposal on every break.
6. Design checks (type 4), once Hestia has moved to lib-ui.

## Defaults set (object if wrong)

- The contracts live in `data-atlas`, as Atlas's ground truth. The apps carry only their manifest.
- Contracts are added one by one by hand when an app is built or changed. Atlas doesn't suggest new ones itself.
- The sweep runs on the Pi or the coming server. It only reads and never writes into the brain, so it doesn't touch the rule that the brain is written only at Update brain.

## Lyra peer handover

**Install on device** stages the selected peer through its authenticated Atlas service. Repeating installation leaves the current launch grant in place. **Open** follows the current owner. **Hand over** opens the destination selector. After transfer, the standby serves the same localhost origin through the paired Atlas relay. Browser requests keep their path, query and local app port. Atlas filters local credentials and checks the owner before forwarding to the worker.

The launcher shows the active owner and a single applicable handover action. **Bring here** requests a move from the verified owner or returns a completed transfer. Installation and one-time standalone library adoption live in Details. The dashboard reads per-app capabilities from `GET /api/handovers` and sends moves to `POST /api/handovers/move`. Remote preparation leaves the standby stopped.

Use **Set up** in Devices to establish reciprocal Atlas access through the registered SSH target. Both Hubs inspect their local private Tailscale Serve mappings. The port and mount path belong to the address, including when several apps share one hostname. The Hub checks the paired device identity before sending an authenticated request. Preparing a runner app stages a stopped copy. **Hand over** initiates its ownership transfer.

When setup finds a standalone Lyra, both peers inspect the running service, libraries, local Spotify credentials and published ownership. Competing library snapshots produce a choice in the dashboard. Atlas checks that the evidence still matches before applying the selection. **Adopt existing Lyra** retries this operation. Existing manually configured peers continue to use their configured transport.

In the Apps view, choose **Prepare this device** on the initial owner and then the receiver. Each installation uses its data checkout's `apps/lyra` as `MUSIC_DATA`. Preparation compares this folder with legacy locations under Atlas and the old music service's data directory. Set `lyraPeer.legacy` to an explicit legacy path when needed. Provision the receiver's private Spotify login locally, or configure `lyraPeer.credentialsDir` for a private backup. The Atlas login launcher or Linux service must be ready on both devices. A custom Linux Atlas service name can be set as `lyraPeer.serviceUnit`. Retire independent Lyra services and timers before preparation.

The local dashboard accepts same-origin JSON POST requests at `/api/handovers/prepare-local`, `/api/handovers/move`, `/api/handovers/acquire-lyra` and `/api/handovers/publish-lyra`. Use the latest journal ID for retries. Each device reads its own launch grant and handover journal at startup. The source fences and drains its process before releasing the final revision. The receiver verifies the release, restores its private runtime and verifies service health before acknowledging. Discovery and the local Atlas route resolve the published owner and check its running instance. An unavailable owner has no advertised Lyra service.

The owner checks for a checkpoint every 15 minutes. A failed publication remains pending across restart. The Apps view shows the error and offers a retry. Each checkpoint contains only the Lyra recipe's portable data. Source code and dependencies come from the deployment checkout.
