# Utility inspectors

I want to verify what each utility app is doing until I trust Hestia to handle it. Keep the app’s own view useful even when it rarely gets opened. A person checking a result should be able to find the current state, the action or evidence behind it, the reason, any failure or outstanding work and how to correct it. Respect the same access limits as the app. See [inspecting and reversing changes](workspace-contract.md#inspecting-and-reversing-changes).

In Athena, open **Decisions and evidence** and expand an assessment. The reason is the one recorded at assessment time. Item titles and states come from the current tree. A removed item is counted separately. This view cannot reconstruct the old tree. Other apps vary in how much they expose.

## Current coverage

Agora, Athena, Chronos, Hermes, Mnemo and Talos open their original app at `/` and expose the read-only inspector at `/inspector`. The [view switch](../../packages/lib-ui/view-switch.js) remembers the view in origin-local browser storage. A bare root visit restores that choice. Explicit links with a query or fragment and browser history keep their destinations. The App link uses `/?view=app`.

Each app owns its operation descriptions, peer relationships, access checks and data adapter. The browser builds a relationship row per peer with a labelled button for each direction. Grouped operations link to individual routes and recorded exchanges through `#operation=` and `#traffic=` fragments. A selected operation with sequence steps has an ordered transcript on phones and an optional local Mermaid diagram on wider screens. Configured peers remain visible with an empty journal.

| Catalog and adapter | Data available through the tree |
| --- | --- |
| [Agora](../../apps/agora/inspector.mjs) | Vault-backed groups and people |
| [Athena](../../apps/athena/lib/inspector.mjs) | Workflow trees, decision reasons and affected items in their current state |
| [Chronos](../../apps/chronos/inspector.mjs) | Dates, calendar rows and sync state |
| [Hermes](../../apps/hermes/inspector.mjs) | Sources and conversations, with current account and grant checks on Gmail reads |
| [Mnemo](../../apps/mnemo/inspector.mjs) | Vault folders and notes |
| [Talos](../../apps/talos/inspector.mjs) | Repositories, build plans and executor exchanges |

The [shared HTTP adapter](../../packages/lib-ui/inspector-server.mjs) serves local-only GET endpoints under `/api/inspector/`. The [browser](../../packages/lib-ui/inspector.js) reads the catalog, requests children as branches expand and filters exchanges by the selected operation. The original service handlers continue to own writes.

Each app records completed calls in a bounded device-local journal. Request and response previews use per-operation field policies before persistence. The journal writer serializes concurrent updates and replaces its file atomically. [Atlas handover](../../apps/atlas/transfer-data.mjs) excludes each device's journal and its temporary replacement from transferred app state. See the [integration contract](../../packages/lib-ui/README.md#relationship-inspector) for operation definitions and safe preview policies.
