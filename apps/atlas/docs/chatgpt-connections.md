# ChatGPT connections

Atlas Connections has two views. **By connection** lists accounts, shows which app uses each one, and provides device sign-in, sign-out and removal. **By app** sets the workspace default and lets Hestia inherit it, use a particular account, or have no ChatGPT access.

## Set up Hestia

1. In Atlas open **Connections → By connection**. Add the ChatGPT account's email and a name you will recognize. Sign in on the device running Hestia and approve Codex's device code in your browser. The email reported by Codex must match the one on the connection. Multiple ChatGPT workspaces under one email are outside this first integration.
2. In **By app**, choose the account as the workspace default or assign it directly to Hestia. **Existing device sign-in** preserves the previous behavior until you choose a managed account. Hestia started by the Atlas runner checks the effective assignment before threads, lookups, background jobs and brain updates. An unavailable or denied connection stops those Codex runs.
3. During handover, Atlas checks the same assignment on both devices before stopping Hestia on the source. It reuses a matching destination sign-in. If there is none, select the destination under **Sign-in device**, complete sign-in and retry the handover. This integration does not copy Codex refresh credentials between devices.

**Sign out** affects the selected device. **Remove** signs out on the local and currently paired workspace devices before deleting the account record. If a device cannot confirm, retry removal once it is reachable. When removal succeeds, assignments that pointed to the removed account lose access. The old standalone Hestia service and its legacy link continue to use their existing CLI login; move Hestia under Atlas supervision to use assignments.

## Ownership

The Director keeps account metadata and assignments in `apps/atlas/chatgpt-connections.json` in the workspace data home, or the local Atlas folder for a standalone dashboard. Each Atlas device owns the private Codex profiles under its Atlas runtime folder, outside Git and app handover snapshots. Atlas asks the local Codex app server for the account identity. Hestia receives the selected profile ID over loopback and passes its local `CODEX_HOME` to Codex. The browser receives connection metadata, sign-in state and the short-lived device code. Codex stores the credentials on the device.
