# Independent Atlas workspaces

Use Node 22.13 or later, Git and npm. From the project root, install once and start in separate terminals.

```sh
npm run instance -- install personal --local
npm run instance -- install work --local --run all
npm run instance -- list
npm run instance -- start personal
npm run instance -- start work
```

Open the printed loopback URLs. Ctrl+C stops the workspace in that terminal and asks Atlas to checkpoint its data. Each installation also has a standalone launcher. For example, run `node ~/.atlas-instances/work/start.mjs` on Linux or macOS. In Windows PowerShell use `node "$HOME\.atlas-instances\work\start.mjs"`. No login tasks, shortcuts, system services or machine-wide ports are changed.

## Choosing repositories

`--local` creates two new bare Git repositories inside the instance. For GitHub, sign in with `gh auth login`, configure Git with `gh auth setup-git`, and supply dedicated private repositories on main. Initialize the data repository with a README. Echo replaces the published file tree with a derived snapshot on every update. Give it a dedicated, preferably empty repository. Starting Atlas enables automatic publication.

```sh
npm run instance -- install studio --app my-org/atlas --data my-org/studio-data --echo my-org/studio-echo --run hestia,chronos,mnemo,hermes
```

* Omit `--app` to use this checkout. A GitHub owner/repo or local Git path can supply a different compatible Atlas version. Each instance clones the source independently. Local checkout installs include tracked edits, excluding untracked files. Atlas's normal deployment checks follow the clone's origin on main.
* Data and Echo also accept absolute paths to separate bare repositories. Never point them at a running single-instance deployment, another machine's writable home or a paired Director group. The installer checks for reuse among installations in the same instance directory. It cannot detect other computers writing to those repositories.
* Installations live under `~/.atlas-instances/NAME`. Set `ATLAS_INSTANCES_DIR` consistently to use a different parent outside Git. Keep the instance folder private. It contains credentials, private files and settings that Git alone cannot restore.
* The installer allocates a free range starting at 12000, skipping installed ranges even while stopped. `--port 14000` requests a specific starting port. The mapping in `config.json` includes the dashboard, all local services, Hestia's optional kits and a launcher lock. Startup rejects an occupied range without terminating other processes.
* By default Atlas runs Chronos and Mnemo. `--run all` requests all supported server apps, including Hestia. A comma-separated list selects specific apps. Additional apps can be prepared from the dashboard, then started separately. Select Hestia during installation to configure its private working folder and checkpoint mirror. Existing Hestia history needs a running Hestia for complete Echo exports. Code Kit and Video Kit are opt-in through Hestia's own config.
* Install age and age-keygen for credential storage. The installer generates `age.key` when possible. For an existing encrypted data repository, supply its matching identity before starting. Keep that key backed up separately. Sign in to integrations separately and register the displayed callback port with OAuth providers.
* These workspaces are single-device deployments. They do not automatically pair with other Atlas hubs or manage the system Odysseus installation. They isolate Atlas state and endpoints within one OS account. Git, GitHub CLI, AI provider tools and external accounts can still use that account's permissions. Use separate accounts where a security boundary is required.
