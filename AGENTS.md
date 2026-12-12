# Working on Project Atlas

Start with the [workspace vision](docs/vision.md), the [interaction map](docs/architecture/interactions.md) and the [architecture index](docs/architecture/README.md). Follow the links for the apps involved in the change.

- Run `node scripts/impact.mjs <app-or-app-path> --json` to locate owners, declared calls, Echo settings, journeys and tests. Check the [integration review](docs/architecture/integration-review.md) for known gaps. Verify results against real callers and handlers.
- For cross-app changes, check the [workspace contract](docs/architecture/workspace-contract.md). Verify what happens when a response is lost, the same instruction returns through Echo or the user changes their mind. Keep approval scope explicit and results inspectable.
- For parallel changes, follow the [development guide](docs/architecture/development.md#working-in-parallel). Start from current main and recheck shared assumptions before merging. Talos execution stays retired.
- Identify the intended user experience, who owns the affected data, and who produces and consumes it. Check callers as well as handlers, including background jobs and retries.
- Compare that intent with the code and tests. Distinguish implemented behavior, gaps and open questions. An example in a discussion is a proposal until the user decides.
- Record explicit product decisions on main even when implementation follows later. When changing a shared interaction, update the affected links, behavior and verification alongside the change. Keep private conversations and credentials out of the repo.
