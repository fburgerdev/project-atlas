# Running a private company pilot

This is an opt-in trial for a dedicated Linux server with synthetic data. A normal Atlas update leaves personal Hestia and existing Oater installations unchanged. The employee interface is a separate Hestia entry point served by Agora. Keep the existing personal UI, app ports, Atlas dashboard, source repositories, shell and server logins restricted to the operator.

Read [company direction](company-workspace.md) for the intended product and [pilot checks](integration-review.md#company-pilot) before moving beyond a trial. Live employee access requires a review of the real tailnet, data, provider and operator permissions.

## Selecting the company tree

Choose one Athena workflow when provisioning this instance. The default is `oater`. For another tree, install its definition in Athena and set `workflow` to its lowercase slug. Scope the corresponding Agora roles to `Productivity/<slug>`. The employee view and delegation operations use that tree. Personal `gtd` is excluded. Changing this setting does not migrate work, grants or assignments. Test with two employees before enabling real data.

## Set up a fresh server

1. Use a dedicated OS account on a Linux host with Node 22.13 or newer, Git, npm and authenticated GitHub CLI access. Enable Tailscale. Limit employee traffic to one TCP port on the server. Keep this port free of Serve, Funnel and reverse proxies. Configure a matching TLS certificate and arrange renewal with a service restart. Choose a different port for every instance.
2. Give the service user permission to query local Tailscale WhoIs. Check the employee's exact login and stable node ID on each device. The [entry point](../../apps/agora/company.mjs) verifies both on every request. It uses the TLS socket address and the local tailscaled Unix socket. A forwarded identity header has no authority. A phone and laptop can map to one employee. Shared devices and tagged service nodes are unsuitable.
3. Create two dedicated private repositories on main. Give the data repository one initial README commit. Leave Echo empty. **Never run two publishers against the same repositories.** Use disposable repositories for this trial. Existing paired installations need a separate migration.
4. In a clone of the app repo, install without launching. Substitute the actual GitHub repositories.

```sh
npm run instance -- install trial --manual --app my-org/project-atlas --branch main \
  --data my-org/trial-data --echo my-org/trial-echo \
  --run agora,athena,mnemo,chronos --port 24000
```

Include Hermes and Ktesios in the run list when testing those integrations. The pilot uses its own Hestia browser client and does not require the personal Hestia worker. An isolated local test can use `--local` in place of both repository flags.

5. Put a setup file in a private location outside every repository, readable only by the operator. Replace all examples including the Tailscale IP, DNS name, certificate paths, logins and device IDs.

```json
{
  "address": "100.77.1.1",
  "hostname": "trial.example.ts.net",
  "port": 9443,
  "workflow": "oater",
  "cert": "/home/operator/tls/trial.crt",
  "key": "/home/operator/tls/trial.key",
  "admin": {
    "id": "anna", "name": "Anna", "login": "anna@example.org",
    "devices": ["nAdminLaptop"]
  },
  "changes": [
    {"kind":"role","id":"sales","parent":"company","name":"Sales"},
    {"kind":"employee","id":"max","name":"Max","login":"max@example.org","roles":["sales"],"devices":["nFirstLaptop","nSecondPhone"]},
    {"kind":"rule","role":"company","path":"Knowledge/Workspace.md","level":1},
    {"kind":"rule","role":"sales","path":"Productivity/oater","level":2}
  ]
}
```

6. Run setup once. Enable startup and start the systemd user unit. Verify that lingering is enabled so the service survives logout. For a foreground test, run `npm run instance -- start trial` instead of the two service commands.

```sh
npm run instance -- company trial --setup /home/operator/private/trial.json
npm run instance -- autostart trial
systemctl --user start atlas-instance-trial.service
```

7. Open the configured HTTPS address, for example `https://trial.example.ts.net:9443/`. Check the workspace and employee in the header. Check two different users and an unregistered device. On the admin page, review an employee's roles and access, then remove a grant while that employee has an open page. Every new request checks policy. An open page polls every 15 seconds and on return to the tab. Conversations already delivered to a person remain in their history.

### Optional connections

The [setup command](../../apps/agora/setup.mjs) stores server settings in the instance's private `company.local.json`. Back up this file separately, along with TLS and provider credentials. Keep the setup file just as private. Restart after local configuration changes.

- **AI** — Supply a `provider` object with `url` pointing to the complete chat completions endpoint, `model` and optional `token`. Use HTTPS or loopback HTTP. Choose an approved provider with function calling. It will receive the authorized context, including excerpts from work and personal instructions. Without a provider, threads, handoffs, reminders and manual administration work. AI preparation and knowledge review are unavailable.
- **Offline calculations** — Set `python` to true only on an isolated Linux test host with bubblewrap, prlimit and Python 3. The [calculation runner](../../apps/hestia/company/assistant.mjs) mounts that employee's Markdown working files read-only, isolates the network, clears the environment and limits resources. Verify the host runtime and installed files before allowing untrusted scripts.
- **Mail** — Configure Hermes independently. Assign exact `Gmail:account` or `Outlook:account` strings in the relevant employee or role's `channels` array. Use the account recorded in the imported mail. To test sending, supply an `outlook` or `gmail` array of objects with `mailbox` and absolute `tokenFile` for a dedicated, externally renewed Microsoft Graph or Gmail sending credential restricted to that mailbox. Only test mailboxes should be connected during the trial. A Send click authorizes one message. [Delivery receipts](../../apps/hermes/lib/company-delivery.mjs) distinguish provider acceptance from an unknown outcome and block identical repeats. Hermes checks Gmail Sent by the attempt’s Message-ID or the latest 50 Outlook Sent items for an exact delivery header. A matching receipt stops another send. Limited access or no match leaves the outcome unknown. Check Sent manually first. Only **Send again anyway** on a fresh review for that same device, account and message permits one retry. Hermes checks Sent again before that attempt. These checks use existing permissions and never request broader access.
- **WhatsApp** — Use `WhatsApp:49123456789` with the actual international digits of the company's linked number. Only newly collected messages with verified receiving-account metadata can appear. Earlier unscoped messages remain outside the employee projection. The existing listener is receive-only. Check provider terms before linking any account.

## A first walkthrough

Anna creates a Sales process, then a case and a card in conversation. Each proposal names the operation. [Athena](../../apps/athena/lib/http.mjs) checks the workflow revision on submission. A card completion that would activate a successor requires access to both. Opening **Company** shows visible work, the employee's assignments and their dated work. A private reminder goes on its owner's calendar.

Anna selects **Pass along** and supplies only the information Max needs. She can send a note or create a task. A task lives in Athena and appears in separate inbox threads. Clarifying it transfers ownership back to Anna until she answers. Max can return a result without revealing his conversation. Review the exact text before sending. Model advice about confidentiality is advisory. Direct manual sharing presents a warning and relies on the sender's judgment.

With AI configured, the [employee workspace](../../apps/hestia/company/workspace.mjs) checks assignments every two minutes. It can prepare work, propose changes and maintain a limited personal summary. Update Brain can also run on demand. Employees can override company instructions, enable Focus and pause background preparation. An explicit checkbox allows subsequent revisions of a particular working file in the same thread. A change to that file elsewhere interrupts automatic saves. Stop the permission in the thread. Filing in Ktesios, sending and policy changes require separate decisions.

## Storage and recovery

The private data repository stores the pilot under `apps/agora/Company/`. The initial layout keeps employee state together for recovery.

- `organization.json` holds the administrator, employees, devices, roles, rules and expiring grants. `AGENT.md` holds company Hestia instructions. [Access levels](../../apps/agora/access.mjs) use 0 for hidden, 1 for Read and 2 for ReadWrite. Grant only the leaf role. Each effective role uses its nearest path rule, then the strongest applicable grant wins. Updating an employee or role replaces its full definition. Include all retained roles, devices and channels.
- `Employees/<id>/` contains personal `AGENT.md`, preferences, `Threads/YYYY/MM/DD/`, `Working Files/`, revisions in `Versions/` and derived summaries in `Knowledge/`. `Audit/` records decisions and administrator actions. `Delivery/` records mail attempts. The Athena tree stores assignments and history.
- Resource paths use `Knowledge/…` for published notes, `Productivity/oater/<process-id>/<case-id>/<card-id>` for workflows and `Files/…` for Ktesios destinations. The administrator sees workflow paths in the overview. Employees receive a filtered view. The complete [server Echo](../../apps/mnemo/lib/company-echo.mjs) includes attributed transcripts under `Threads/Employees/<id>/`. Exclusion suppresses a passage in future exports and invalidates its derived summary. It cannot retract old backups or copies.

To pause the pilot, stop the service and restrict the tailnet port. Preserve both repositories and the private profile. Check the last successful data commit, restore with the same instance name and verify policy before exposing the service. When setting up a replacement profile against existing policy, omit `admin` and `changes`. Never rebootstrap a missing policy over live data. A missing policy or unavailable identity service pauses employee access. Pairing and handover are blocked in this pilot.

## Limits before wider use

This is a subset of personal Hestia. The role filter covers selected published Markdown, workflow operations, individual assignment records and imported mail. It does not audit the contents of every note for facts copied from other sources. Keep raw repositories private. The model uses in-process scoped tools. Full MCP coverage, a mounted searchable Echo filesystem, shared knowledge promotion, arbitrary document formats, automated role assignment, general approval exceptions, full calendar integration, employee migration and combining inboxes when disabling Agora remain outstanding. Run [the integration checks](integration-review.md#company-pilot) on the real deployment before onboarding people.
