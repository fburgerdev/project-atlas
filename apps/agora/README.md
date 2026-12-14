# Agora

The local app lists people by name. Select a group or search within it to see
memberships. A person in several groups appears once in All people. The local
operator route `GET /api/directory` also accepts an authenticated same-owner Atlas relay,
reads only the index and filenames, and returns names, IDs, types and group
relationships. Contact fields remain in the inspector and service hierarchy.

The [vision](VISION.md) and [interaction map](../../docs/architecture/interactions.md#working-together-through-agora) describe the intended team workspace. By default this app is a read-only people directory. The opt-in [company pilot](../../docs/architecture/company-pilot.md) adds an employee HTTPS service with separate Hestia inboxes, role permissions, mailbox assignments and delegation.

[The server](server.mjs) serves the app on loopback. Atlas checks `GET /api/health`. [Chronos](../chronos/lib/sources.mjs) calls `GET /api/hierarchy` here to match participants when Atlas discovery lists Agora without Hermes. When both are available, Chronos reads the Hermes hierarchy using the existing `agora` assignment key. The hierarchy route checks Host, Origin and forwarding headers before reading the vault. The directory makes no outgoing service requests. The [employee service](company.mjs) checks the connecting device through local Tailscale WhoIs and uses [scoped app operations](../hestia/company/sources.mjs).

[The catalog and tree adapter](inspector.mjs) describe both incoming operations. Selecting Agora opens groups from `Core/People/People Index.md`. A person appears in every indexed group they belong to. Opening a person reads their labelled contact fields and shows aliases and emails. The tree and hierarchy share the index parser, stable IDs and contact-field rules. The existing hierarchy response remains `{nodes}`. Paths come from indexed filenames, and client-supplied tree IDs only select existing records.

The [inspector](../../packages/lib-ui/README.md#relationship-inspector) captures successful requests, source errors and denied requests in the server process, including when the page is closed. Select Atlas or Chronos to inspect the corresponding method, route and redacted exchange history. Atlas supplies the local data directory through `AGORA_DATA`. The standalone default is `~/.local/share/agora`. The directory writes only journal data there. See the [company storage map](../../docs/architecture/company-pilot.md#storage-and-recovery) for the pilot. The vault is read-only.

Run `npm test` from this directory. The [integration test](test/inspector.test.mjs) exercises both documented service routes, local access restrictions, lazy data and traffic redaction using a temporary vault.
