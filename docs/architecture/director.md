# Atlas Managing Director

## Lyra peer handover

The [install endpoint](../../apps/atlas/server.mjs) stages singleton apps through the destination's Atlas runner. A prepared registry entry records installation and is excluded from initial owner selection. Atlas itself can run on multiple devices. On a standby, the shared [loopback listener](../../apps/atlas/app-relay.mjs) proxies each managed app on its usual port through the authenticated peer connection. The runner releases that app’s listener before local startup. Service inventory ignores responses marked `X-Atlas-Loopback`.

Either dashboard can prepare the other device over the authenticated peer transport. The [HTTP handlers](../../apps/atlas/server.mjs) bind local preparation, publication and transfer requests to the configured peers. The [transfer coordinator](../../apps/atlas/transfer-coordinator.mjs) journals each phase, fences the source and checks receiver health. The [device-local grant](../../apps/atlas/lyra-peer.mjs) records the verified owner epoch and revision across restarts.

The [publisher](../../apps/atlas/app-publication.mjs) conditionally updates shared main and its checkpoint using a private Git index. A release commits the ownership record and the cleaned SQLite database together. The [Lyra recipe](../../apps/lyra/server/handover.js) reads committed rows from the owner's data checkout and restores portable state on the receiver. Spotify credentials are provisioned locally. See the [dashboard and configuration contract](../../apps/atlas/docs/contracts.md#lyra-peer-handover).

The receiver checks the full Git blob ID and release metadata before restoring.
When comparing the resulting clean SQLite capture, only the SQLite 3 writer
version at header offsets 96?99 may differ across Node runtimes. The
[round-trip test](../../apps/atlas/test/lyra-roundtrip.test.mjs) covers a
restart between restore and activation. Retry the saved transfer from the
source dashboard. Its journal also retries on Atlas startup.

## Director handover

### Peer setup and route discovery

The [Atlas server](../../apps/atlas/server.mjs) handles dashboard setup and authenticated peer operations. Initial identification uses the [SSH helper](../../apps/atlas/transfer-ssh.mjs) and the destination Atlas loopback credential. On subsequent requests the destination proves possession of the [device-local pairing credential](../../apps/atlas/peer-pairing.mjs). The [route resolver](../../apps/atlas/peer-routes.mjs) matches HTTPS Serve handlers to the device DNS identity and loopback service port. It preserves the mount path, rejects public or ambiguous routes, and rereads the configuration after publication.

On a Hub with an unset runner or data home, the [provisioner](../../apps/atlas/peer-provision.mjs) verifies or clones the code and data checkouts in the Hub service account, checks repository access and persists the configuration before a supervised restart. The receiver proves it can decrypt the source's transfer challenge. The source checks the new instance's identity and readiness before completing pairing. A newly provisioned standby keeps general data-home writes fenced.

The [Lyra adoption coordinator](../../apps/atlas/lyra-adoption.mjs) checks both devices before selecting a library. The [integration](../../apps/atlas/lyra-integration.mjs) rechecks local evidence during adoption. The owner starts under its persistent launch grant. The standby proxy follows the healthy owner and is reconciled at startup and refresh.

Setup returns the authenticated device and its routes separately from the Lyra adoption result. Either dashboard can initiate setup. The selected peer and the local device form the pair for inspection, login preflight, library choice, preparation, reconciliation and retry. Each receiver checks the caller against that pair and each response identifies the same pair. The standby checks the selected owner's HTTPS route. The dashboard's **Adopt existing Lyra** action names the peer to retry with.

Both devices audit the Lyra grant, shared owner, initial owner, transfer journal, pending adoption, service routes and registry installs. A third device registered for other apps can stay offline. A conflicting owner, unfinished transfer, configured Lyra service or potentially live legacy install blocks adoption with the device and reason. A prepared standby entry alone grants no launch rights.

The [Lyra device journal](../../apps/atlas/lyra-peer.mjs) records the verified adoption decision before the legacy service stops. After an interruption, setup compares the observed libraries and shared publication with that decision before resuming. Both devices retain the decision through owner health verification and standby bookmark reconciliation. A retry reuses prepared grants and a running owner. Completion records the partner locally. The original library and device-local Spotify login remain available during recovery.

When several local databases differ, the verified standalone service identifies the active directory. Atlas binds its fingerprint to the process during preflight and journals the directory privately before stopping the service. Only the local process verifier and that journal can select a directory. The [Lyra storage recipe](../../apps/lyra/server/handover.js) stages the active library with its own Spotify login, verifies the snapshot and preserves the previous runtime in a private `.lyra-preserved-*` directory outside the shared checkout. Other legacy copies stay in place. Without a verified source, competing local libraries still require reconciliation. Conflicts between devices still require the dashboard library choice.

### Transfer of director authority

For pairing, both Atlas configurations name the same existing data-home owner in `director.initialDirector`. Each sets its own stable `director.device` and lists the other device in `director.peers`. The existing handover peer configuration supplies transport credentials. The receiving service must pass [platform readiness checks](../../apps/atlas/director-readiness.mjs). Windows checks the installed login launcher. Linux checks that the enabled user service runs the current process with a restart policy. The receiver checks the data-home remote with a Git push dry run. The source reports outstanding leases, jobs or Hestia worktrees before transferring authority.

The [director coordinator](../../apps/atlas/director.mjs) records the current owner, ownership epoch and pending transfer on each device. It drains admitted work before fencing the source. The receiver persists its activation receipt before acknowledging the transfer. Replaying a matching activation after a lost reply returns that receipt.

The [peer transport](../../apps/atlas/director-transport.mjs) authenticates director control requests. Each device keeps its own journal outside the replicated data home so restoring application data cannot roll back its fence.

[Hestia's lease client](../../apps/hestia/server/atlaslease.js) reads Atlas's `director-paired` marker and remembers pairing in its own device-local `director-paired.hestia` file. Only Atlas creates the Director marker. A paired Hestia checks live director authority and lease ownership for repository work, including after a disconnected restart.

The [owner ledger](../../apps/atlas/app-ownership.mjs) records the app's device and its last accepted transfer. The [local router](../../apps/atlas/app-routing.mjs) resolves each request through that ledger. Director handover carries the ledger in the verified data-home checkpoint. App handover updates its entry after receiver health is confirmed.

On director-paired devices each [runner app with a snapshot contract](../../apps/atlas/transfer-contracts.mjs) uses a [private runtime](../../apps/atlas/app-runtime.mjs) under `paired-apps/<app>`. Only the original owner seeds it from the checkpoint. A new receiver initializes an empty runtime and verifies the exact encrypted transfer revision. Existing private state remains subject to local change checks. The director can checkpoint independently.

The [shared HTTP lifecycle](../../apps/atlas/client/supervise.mjs) acknowledges startup after binding. On drain it closes admission, waits for outstanding handlers even if clients disconnect, and stops app-specific background workers. The [runner](../../apps/atlas/runner.mjs) requires both the receipt and clean process exit before publishing. Athena and Lyra retain their original IPC implementations. See [app handover](../../apps/atlas/README.md#app-handover) for device-local storage and service-only moves.

## Local app calls after handover

A healthy app bookmark can hide a broken caller. For instance, the browser can display Athena on another device while Hestia cannot read the tree. Atlas keeps normal browser requests marked as forwarded. For a small set of private operations a local app identifies its contract with the `X-Atlas-Client` header. The [relay](../../apps/atlas/app-relay.mjs) validates the method, app and route locally and again on the authenticated peer before invoking the owner on loopback. The header alone grants no remote access. The relay rejects browser context and credentials on this path.

| Caller | Operations across the pair |
| --- | --- |
| [Hestia](../../apps/hestia/server/gtd.js) | Read the GTD tree, questions and available next actions. Wake or defer an action. Pass a standalone project instruction to an owner that supports it. |
| [Chronos](../../apps/chronos/lib/sources.mjs) | Read the list of Athena workflows, their trees and the Hermes and Agora hierarchies. |

Both devices need the updated relay. Test [method and caller boundaries](../../apps/atlas/test/app-service.test.mjs) and [two running Atlas processes](../../apps/atlas/test/handover-http.test.mjs) before changing this contract. The private tree editor, inspector and mail grants stay outside it.

## Workspace AI

Use the **Workspace AI** menu in the local Atlas rail. ChatGPT uses the Codex login and Claude uses Claude Code on the device running the app. Each owner needs its own sign-in. App defaults restores the individual choices. A workspace selection applies to subsequent Hestia turns and background jobs, Hermes classification, Athena and the utilities using its evidence reader, and Lyra suggestions. No account credentials travel with this setting.

The Director owns the selection in its Atlas data folder. The same-origin dashboard posts to `/api/workspace-model`. Standbys forward the change over authenticated Director transport and refresh their local copy every 30 seconds. A disconnected worker keeps its last selection. Managed workers read `ATLAS_MODEL_FILE` at the start of work. A model failure leaves the work with its selected provider. Switching never transfers a conversation session between vendors.

After pairing, Echo projects the live calendar, tree and document publications from `paired-apps`. The original data-home copies can predate the transfer and are unsuitable as evidence of what the running worker has processed.

Director readiness checks the running Hestia profile on the destination at preparation and activation. Historical worktrees in the former profile stay intact. The source distinguishes them from active work only when its worker is stopped and fenced, its transfer and ownership ledger agree, and the receiving Director confirms it is already running Hestia. Leases, jobs, other profiles and worktrees in the shared checkpoint still block a move.

## Backing up paired runtimes

A paired Director can list local app names in `checkpointApps`. The normal data-home checkpoint then copies only files in each app's transfer contract, retaining the existing document exclusions. This covers apps whose active profile lives outside the data home. It requires a completed inbound handover and the matching owner ledger on this device. The owner continues to run against its private runtime. The mirror cannot be used to overwrite that runtime through the generic restore button. Use the reviewed handover and recovery procedures.
