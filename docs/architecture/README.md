# Architecture index

Start with the [workspace vision](../vision.md) and [interaction map](interactions.md) to compare a user journey with its implementation and trace the apps affected by a change.

The [nine-app consolidation audit](consolidation-audit.md) traces a missed mail request and premature task completion, identifies redundant code and proposes a [build order with release checks](consolidation-audit.md#build-order-and-release-checks). See [implemented changes and remaining checks](consolidation-audit.md#implementation-update) before using its findings.

[Hestia and human feedback](interactions.md#what-atlas-learns-in-hestia) explains what belongs in active knowledge, what counts as evidence for improving a workflow and when to change instructions.

[How an app gets work done](interactions.md#how-an-app-gets-work-done) describes the design. [Workspace tools and editable instructions](workspace-tools.md) lists the operations available to each run and the guides it reads. [Every decision includes a recommendation](workspace-contract.md#every-decision-includes-a-recommendation) sets the rule for asking a person to choose and learning from their response.

## Designing for a company

The [company journey](interactions.md#one-company-workspace) uses one Atlas instance per company and an independent Hestia environment per participant. Start with the [private pilot guide](company-pilot.md) for what works today, its limits and how to run it. The regular Hestia server still uses a shared thread list.

- [Company workspace](company-workspace.md) covers deployment, Tailscale identity, roles, temporary access, connections and MCP.
- [Hestia for each employee](employee-hestia.md) covers personal instructions, sandboxed tools, background work, handoffs, knowledge and [deferred collaboration questions](employee-hestia.md#deferred-collaboration-decisions).
- [Company data](data-layout.md#company-data) separates shared source records from personal state and searchable Echo views.
- [Company pilot](integration-review.md#company-pilot) lists implementation gaps and checks before admitting employees.

## Working in the repository

The [data layout and Echo design](data-layout.md) records the agreed migration target, ownership boundaries and recovery checks.

Use [the impact command](development.md#check-the-impact-of-a-change) to trace callers, consumers and tests. The [integration review](integration-review.md) records verified repairs and the remaining cross-app work.

The [workspace contract](workspace-contract.md) covers direct instructions, background review through Echo, failure recovery, approval scope, inspection and undo.

[Independent workspaces](instances.md) explains how to install multiple local instances with separate repositories and port assignments.

The [utility inspectors](utility-inspectors.md) connect each app’s relationship map, read-only data tree and device-local API history.

See [Atlas Managing Director](director.md) for cross-device authority, fencing and repository leases.

[Peer setup and route discovery](director.md#peer-setup-and-route-discovery) covers dashboard pairing, private HTTPS mappings and standalone Lyra adoption.

[Lyra peer handover](director.md#lyra-peer-handover) describes the device launch grant, shared database publication and restart fencing.

For a change planned in Hestia, see [the Markdown handoff to Codex](development.md). For an app change, start with the entry point responsible for its data.

| Component and entry point | Responsibility, state and boundaries |
| --- | --- |
| [Atlas](../../apps/atlas/server.mjs) · [Vision](../../apps/atlas/VISION.md) | Owns the device and app registry, connection broker, runner and data-home management. App manifests describe launch commands and environment. Follow the [Atlas contracts](../../apps/atlas/docs/contracts.md), [Gmail access contract](../../apps/atlas/docs/gmail-access.md) and [data layout](../data.md). |
| [Hestia](../../apps/hestia/server/index.js) · [Vision](../../apps/hestia/VISION.md) | Owns inbox conversations, agent runs, repo worktrees and versioned Markdown handoffs. Its data directory holds thread metadata, messages, artifacts and the historical Talos ledger. See [repo operations](../../apps/hestia/docs/repos.md) and [provider adapters](../../apps/hestia/docs/providers.md). Each open [client](../../apps/hestia/public/app.js) uses the shared Pomodoro deadline for its screen and [reconciles its local audio clock](../../apps/hestia/public/pomodoro-chime.js) after interruptions. |
| [Talos](../../apps/talos/server.mjs) · [Vision](../../apps/talos/VISION.md) | Serves a read-only dashboard of saved plans and build history from Hestia. [New work](interactions.md#planning-and-implementing-a-change) goes to Codex or a direct Hestia coding thread. [Plan ordering and storage](../../apps/talos/plans.mjs) describe the preserved legacy ledger. |
| [Hermes](../../apps/hermes/server.mjs) · [Vision](../../apps/hermes/VISION.md) | Collects and classifies communications, keeps message evidence, exposes a feed and handles [company mail delivery](../../apps/hermes/lib/company-delivery.mjs). Personal Hestia still sends directly through Gmail. See the [feed contract](../../apps/hermes/docs/inbox-feed.md) and [communication through Hestia](interactions.md#communication-through-hestia). |
| [Chronos](../../apps/chronos/server.mjs) · [Vision](../../apps/chronos/VISION.md) | Owns independent [calendar entries and invitations](interactions.md#keeping-the-calendar-current) and publishes eligible dates from Chronos and Athena to Google one way. Hestia sends calendar operations through its [Chronos client](../../apps/hestia/server/chronos.js). Follow the [installed publisher](../../apps/chronos/lib/outbound.mjs) for persistence and delivery. |
| [Mnemo](../../apps/mnemo/server.mjs) · [Vision](../../apps/mnemo/VISION.md) | Indexes the Markdown vault, [renders Echo](../../apps/mnemo/lib/echo-run.mjs) and selects [knowledge review inputs](../../apps/mnemo/lib/knowledge-echo.mjs). Readers use its [query API](../../apps/mnemo/README.md). Hestia's vault changes use the [Mnemo checkout workflow](../../apps/hestia/docs/vault-on-mnemo.md). |
| [Athena](../../apps/athena/server.mjs) · [Vision](../../apps/athena/VISION.md) | Owns personal GTD identities, placement, sibling order and lifecycle. After importing Mnemo's graph, it consumes attributed Hestia changes from Echo and authorized waiting evidence from Hermes. Hestia presents clarification requests. See [Athena’s data model and review checks](../../apps/athena/DATA.md), [Athena's owner API](../../apps/athena/README.md) and [Hestia's GTD integration](../../apps/hestia/docs/athena-gtd.md). |
| [Agora](../../apps/agora/server.mjs) · [Vision](../../apps/agora/VISION.md) | Provides the local contact directory and hosts the [company pilot](company-pilot.md) with identity, role and channel checks. [Team access and assignments](interactions.md#working-together-through-agora) describe the intended role service and gaps. |
| [Ktesios](../../apps/ktesios/server.mjs) · [Vision](../../apps/ktesios/VISION.md) | Manages one primary folder, [attachment filing](../../apps/ktesios/filing.mjs) and [mirror and archive destinations](../../apps/ktesios/copies.mjs). See [storage and access](../../apps/ktesios/README.md) and [filing, cleanup and sharing](interactions.md#keeping-useful-files). |
| [Lyra](../../apps/lyra/server/index.js) | Builds a Spotify discovery playlist, tracks listening feedback and advertises the host’s device-local playback target. See its [service and data guide](../../apps/lyra/README.md). |
| [Odysseus](../../apps/odysseus/src/main/main.js) · [Vision](../../apps/odysseus/VISION.md) | Electron browser with local tab handoff. See [browsing alongside Hestia](interactions.md#browsing-alongside-hestia) for tab organization, remote work and privacy. See the [browser architecture](../../apps/odysseus/docs/architecture/overview.md). |
| [Dio](../../apps/dio/server.mjs) | Static media-app placeholder serving a page and icon. |
| [Daedalus](../../apps/deadalus/server.mjs) · [Vision](../../apps/deadalus/VISION.md) | [Collects artifact versions and feedback](../../apps/deadalus/README.md) from Hestia via Echo. See [learning from my work](interactions.md#learning-from-my-work) for evidence, improvement rounds and missing instruction delivery. |

Atlas documents how it [migrates the catalogue, reports running instances and supports web installation](../../apps/atlas/docs/contracts.md#catalogue-installation-and-running-apps).

[lib-ui](../../packages/lib-ui/README.md) owns shared design tokens, components and icon conventions. Talos and Chronos use its [admin frame](../../packages/lib-ui/README.md#admin-frame) for responsive navigation and header controls. Each app owns its workspace, settings and refresh operation. The [development launcher](../../scripts/dev.mjs) selects apps and supplies isolated development settings.
