# Utility inspectors

The six utility servers serve a read-only inspector at their opening route. Each app owns its operation descriptions, peer relationships, access checks and data adapter. The browser uses that catalog to render the local Mermaid map and navigate to an operation and its recent exchanges. Configured peers remain visible with an empty journal.

| Catalog and adapter | Data available through the tree |
| --- | --- |
| [Agora](../../apps/agora/inspector.mjs) | Vault-backed groups and people |
| [Athena](../../apps/athena/lib/inspector.mjs) | Workflow trees and records |
| [Chronos](../../apps/chronos/inspector.mjs) | Dates, calendar rows and sync state |
| [Hermes](../../apps/hermes/inspector.mjs) | Sources and conversations, with current account and grant checks on Gmail reads |
| [Mnemo](../../apps/mnemo/inspector.mjs) | Vault folders and notes |
| [Talos](../../apps/talos/inspector.mjs) | Repositories, build plans and executor exchanges |

The [shared HTTP adapter](../../packages/lib-ui/inspector-server.mjs) serves local-only GET endpoints under `/api/inspector/`. The [browser](../../packages/lib-ui/inspector.js) reads the catalog, requests children as branches expand and filters exchanges by the selected operation. The original service handlers continue to own writes.

Each app records completed calls in a bounded device-local journal. Request and response previews use per-operation field policies before persistence. The journal writer serializes concurrent updates and replaces its file atomically. [Atlas handover](../../apps/atlas/transfer-data.mjs) excludes Athena’s journal and its temporary replacement from the transferred workflow state. See the [integration contract](../../packages/lib-ui/README.md#relationship-inspector) for operation definitions and safe preview policies.
