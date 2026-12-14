# Independent Atlas workspaces

These instructions isolate running installations. For employee access use the [standalone company pilot](company-pilot.md). Installing Agora with the command below still leaves Hestia with one shared thread list.

## Install on the laptop

Use Node 22.13 or later, Git, npm and the GitHub CLI. Sign in with `gh auth login` and configure Git with `gh auth setup-git`. Create dedicated private data and Echo repositories on main. Give the data repository a first commit, such as a README. Leave Echo empty. Atlas will replace its published files with the generated snapshot.

Clone the app repository and run one command from its root. Substitute your own repositories and name.

```sh
npm run instance -- install studio --data my-org/studio-data --echo my-org/studio-echo --run hestia,chronos,mnemo,athena,agora --port 14000
```

With GitHub data on Windows or Linux, the installer registers automatic startup, starts Atlas and verifies the printed dashboard URL. Use `--manual` to install without starting or changing startup settings. Choose that option to restore a matching private key before first launch.

In **Devices**, use the local card to enable or disable startup for an existing workspace. Windows uses a per-user shortcut at sign-in. Linux uses a systemd user service with restart on failure and login lingering so it can also run before sign-in. Turning off startup leaves the current session running and preserves other services. From the CLI, use `npm run instance -- autostart studio` or append `--disable`.

## Install on a Linux Hub

1. Open the instance's local dashboard and select **Devices**. Check the workspace name and the device's Tailscale DNS name.
2. Select **Install Atlas**. Specify the SSH username or leave it blank to use your SSH configuration. Confirm **Install and pair** only for a trusted account. It receives a private copy of the workspace data and the workspace's encrypted handover key material.
3. Wait for verification. The Hub gets its own port range, checkout, profile, credentials folder and `atlas-instance-studio.service`. Initial setup starts only Atlas. The laptop remains responsible for shared checkpoints and Echo.
4. In **Apps**, use **Hand over** to move an eligible worker. The usual laptop address relays traffic over the private connection. **Bring here** moves ownership back. The laptop still has to be reachable for shared publication and some context reads.
5. After an interrupted setup, repeat **Install Atlas** or **Repair Atlas** with the same account. Atlas checks the workspace, repositories and transfer identity before reusing a standby. Keep the existing instance folder and its journals.

Both machines need Tailscale with DNS, private HTTPS Serve and permission to publish a free route. Install `age` and `age-keygen` on both. The laptop must already trust the Hub's SSH host key and have noninteractive SSH access. The Hub's SSH account needs Node 22.13+, npm and Git on its PATH, a systemd user session with permission to enable lingering, read access to the app repo and push access to the data repo. It can use its existing GitHub CLI login. Atlas can use an existing passwordless sudo grant for lingering or Serve. It cannot grant itself access or complete account sign-in. Address the reported prerequisite and retry from Devices.

The Hub checks the laptop's app revision against the selected app branch. The SSH session verifies the two Tailscale identities before receiving the dedicated transfer key. Each device keeps its own `age.key`, provider logins and local files. Back up the private instance folders separately. Only authenticated peer routes and identity checks are available over the named instance's Serve endpoint. Open the administrative dashboard on localhost. This flow supports Linux destinations and the standard runner handovers. Separate Lyra library migration and moving the data Director are outside this flow.

## Local development

Use `--local` for two disposable bare repositories per workspace. Local installs default to manual startup. Use separate terminals for the foreground launchers or opt in with `--autostart`.


```sh
npm run instance -- install personal --local
npm run instance -- install work --local --run all
npm run instance -- list
npm run instance -- start personal
npm run instance -- start work
```

Open the printed loopback URLs. Ctrl+C stops the workspace in that terminal and asks Atlas to checkpoint its data. Each installation also has a standalone launcher. For example, run `node ~/.atlas-instances/work/start.mjs` on Linux or macOS. In Windows PowerShell use `node "$HOME\.atlas-instances\work\start.mjs"`.

## Choosing repositories

* With GitHub data, omitting `--app` uses the clone's GitHub origin when available. Specify `--app my-org/atlas` to choose another compatible repo or an explicit local path to include tracked local edits. The app branch defaults to `main`. Pass `--branch dev` at install time to track an existing test branch. Atlas records `appBranch`, verifies it when pairing and fast-forwards only the selected remote branch. Data and Echo continue on main. Hub setup requires GitHub repositories for all three roles.
* Data and Echo also accept absolute paths to separate bare repositories. Never point them at a running single-instance deployment, another machine's writable home or a paired Director group. The installer checks for reuse among installations in the same instance directory. It cannot detect other computers writing to those repositories.
* Installations live under `~/.atlas-instances/NAME`. Set `ATLAS_INSTANCES_DIR` consistently to use a different parent outside Git. Keep the instance folder private. It contains credentials, private files and settings that Git alone cannot restore.
* The installer allocates a free range starting at 12000, skipping installed ranges even while stopped. `--port 14000` requests a specific starting port. The mapping in `config.json` includes the dashboard, all local services, Hestia's optional kits and a launcher lock. Startup rejects an occupied range without terminating other processes.
* By default Atlas runs Chronos and Mnemo. `--run all` requests all supported server apps, including Hestia. A comma-separated list selects specific apps. Additional apps can be prepared from the dashboard, then started separately. Select Hestia during installation to configure its private working folder and checkpoint mirror. Existing Hestia history needs a running Hestia for complete Echo exports. Code Kit and Video Kit are opt-in through Hestia's own config.
* Install age and age-keygen for credential storage. The installer generates `age.key` when possible. For an existing encrypted data repository, supply its matching identity before starting. Keep that key backed up separately. Sign in to integrations separately and register the displayed callback port with OAuth providers.
* Workspaces only pair through explicit setup. They isolate Atlas state and endpoints within one OS account. Git, GitHub CLI, AI provider tools and external accounts can still use that account's permissions. Use separate accounts where a security boundary is required.

## Adopt an existing paired personal workspace

Use the [migration command](../../scripts/atlas-migration.mjs) from the laptop's updated Project Atlas checkout. It targets the existing personal and Oater installations. Use an SSH account that owns the Hub's Atlas services. The SSH host key must already be trusted. Finish pending handovers first. The first command previews the changes. The second applies them with the current GitHub CLI login.

```sh
npm run instance -- migrate --hub USER@HOST --github
npm run instance -- migrate --hub USER@HOST --github --apply
npm run instance -- list
```

The GitHub step needs administrative access to the five repositories and permission to transfer the code to the destination organization. The command checks immutable repository IDs, the main branch and data privacy. An accepted transfer can take time. If GitHub still reports the old owner, wait for the transfer and repeat the command. If the GitHub operations have already been completed, omit `--github` to verify the destinations and apply only the device changes. Omit `--hub` to work on just the current device.

The command registers `personal` under `~/.atlas-instances` with a pointer to the existing profile. The original Windows sign-in launcher or Linux user service continues to run that profile. Use the same `list`, `start` and `autostart` commands as for `oater`. The two devices retain their existing Director journals, device IDs, ports, credentials and app ownership. Oater is updated wherever already installed. An absent installation is reported and left absent. Install a new standby from **Devices** on the existing Oater instance.

Config replacements leave a private sibling backup ending in `.bak`. The migration updates Git origins in place, including explicit push URLs. Local folder names stay unchanged. No checkout is reset, pulled or deleted. Operations across GitHub and two devices are sequential. Rerun after an interruption to finish remaining changes. Restart each installed Atlas service with the updated code. Check **Devices**, **Repos** and the Director's next successful checkpoint and Echo publication.

### Which copy to use

The active [Director](director.md) publishes shared checkpoints and Echo. A non-publishing copy can lag behind, contain old layouts or support local work. **Inactive for publication** describes its role even when its revision happens to match. App ownership is separate. A worker can use a private profile or local files and supply app-specific state through handover, sync or Echo. This does not continuously replicate the full data home. Keep the standby checkout intact. Inspect the publisher's data for shared state and the owning app for its current working state.
