<p align="center">
  <img src="docs/readme/hero.svg" alt="Introducing Atlas: the Atlas icon in the centre, the other apps around it like a constellation" width="100%">
</p>

---

## The idea

Software used to mean apps: a separate product for every job, each with its own account, its own data and its own look. You adapt to each one, and none of them knows about the others.

Project Atlas centralises it. You stop collecting apps and run one system of software that belongs together, built around AI and shaped to you.

- **Atlas holds up the sky.** In Greek myth Atlas carries the heavens. Here Atlas carries everything else: every device, every connection and every app, and the places where the ground truth lives.
- **One login.** Credentials (Claude or ChatGPT, Google, Spotify, Tailscale, GitHub) go into Atlas once, encrypted. Atlas hands them to the devices that need them. You never connect through a specific app, always through Atlas.
- **One look.** `lib-ui` holds the palette, the components and the icon grid. Change lib-ui, and every app changes with it.
- **One home for data.** Every app's data sits in `data-project-atlas`, one folder per app. Atlas is the only thing that commits to it, about once a day.
- **Software that is yours.** Apps are small and made for one person, and AI agents write most of the code while you steer and give feedback. It is not a product or a business.
- **Not tied to one AI provider.** The apps work with Claude, and with ChatGPT through Codex.

## The family

The apps below are in alphabetical order. Every app is named after a figure from Greek myth. Every icon is a star pattern on the same grid: one Amber star (the brightest), one Deep Sea star, and the rest Moon. Only the figure changes from app to app.

<table>
  <tr>
    <td align="center" width="120"><img src="apps/atlas/public/icon.svg" width="88" alt="Atlas icon"></td>
    <td><b>Atlas</b> · <i>the titan who holds up the heavens</i><br>The workspace and bootstrapper. Atlas registers devices, connections and apps, installs apps onto devices, and brokers credentials. Its contracts are the ground truth that every app must match.<br><sub><code>apps/atlas</code> · installed on the laptop</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="apps/chronos/public/icon.svg" width="88" alt="Chronos icon"></td>
    <td><b>Chronos</b> · <i>time itself</i><br>Your own calendar and the single source of truth for your time. It replaces Google Calendar. Entries carry a project, and every other app reads and writes through Chronos.<br><sub><code>apps/chronos</code> · v1 built</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="apps/hermes/public/icon.svg" width="88" alt="Hermes icon"></td>
    <td><b>Hermes</b> · <i>messenger of the gods</i><br>The communication layer. Hermes reads Gmail (WhatsApp later) on a timer and sorts every message. You only acknowledge.<br><sub><code>apps/hermes</code> · phase 1: read and sort</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="apps/hestia/public/icon.svg" width="88" alt="Hestia icon"></td>
    <td><b>Hestia</b> · <i>goddess of the hearth, the centre of the home</i><br>The inbox for working with AI. Agents work on many threads in parallel, and Hestia shows only the next thing that needs you. Behind it sits the brain, a git vault of notes.<br><sub><code>apps/hestia</code> · in daily use, on the laptop with a handover to the Pi</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="apps/dio/public/icon.svg" width="88" alt="Dio icon"></td>
    <td><b>Dio</b> · <i>Dionysos, patron of theatre</i><br>Films, series and videos.<br><sub><code>apps/dio</code> · placeholder</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="apps/lyra/public/icon.svg" width="88" alt="Lyra icon"></td>
    <td><b>Lyra</b> · <i>the lyre of Orpheus, set among the stars</i><br>Music discovery. Every morning a Spotify playlist gets 30 songs you don't know yet, and Lyra learns from what you save, skip and swipe.<br><sub><code>apps/lyra</code> · runs on the Pi</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="apps/odysseus/assets/icon.svg" width="88" alt="Odysseus icon"></td>
    <td><b>Odysseus</b> · <i>the wanderer</i><br>A fast browser with vertical tabs, a command bar and split view. Its spaces are your areas of life, and each space has its own set of logins.<br><sub><code>apps/odysseus</code> · installed on the laptop</sub></td>
  </tr>
</table>

**Behind the apps**

- **[Mnemo](apps/mnemo/VISION.md)** keeps knowledge in a Markdown vault in the data home. Hestia runs scheduled and manual updates. Atlas publishes Echo to a separate private repository so the knowledge can be used outside Atlas.
- **lib-ui:** the palette, type, components and the icon generator that draws every icon above (`packages/lib-ui`).

## How it fits together

```mermaid
flowchart LR
  subgraph Atlas["Atlas · the control centre"]
    REG["Registry<br/>devices · apps · places"]
    BROKER["Connection broker<br/>encrypted credentials"]
    SYNC["Data sync<br/>one writer for data-project-atlas"]
  end

  CONN(["Claude / ChatGPT · Google · Spotify · Tailscale · GitHub"]) --> BROKER

  BROKER --> HESTIA["Hestia<br/>inbox"]
  BROKER --> HERMES["Hermes<br/>mail"]
  BROKER --> CHRONOS["Chronos<br/>time"]
  BROKER --> LYRA["Lyra<br/>music"]
  BROKER --> ODY["Odysseus<br/>browser"]

  HERMES -->|mails that need an answer| HESTIA
  HERMES -->|invites| CHRONOS
  HESTIA <-->|entries| CHRONOS
  HESTIA -->|Update brain| BRAIN[("The brain<br/>vault")]

  HESTIA & HERMES & CHRONOS & LYRA & ODY -.->|data| SYNC
  SYNC --> DATA[("data-project-atlas")]

  LIBUI["lib-ui<br/>one look"] -.->|palette · components · icons| HESTIA & HERMES & CHRONOS & LYRA & ODY
```

**Devices.** The laptop does the work today, and the Raspberry Pi runs what has to be always on. A small server will take over from the Pi. The phone reaches the apps over Tailscale.

## The look

| Role | Name | Hex |
| --- | --- | --- |
| Background | Night | `#1b1d2a` |
| Primary | Amber | `#f5b75c` |
| Secondary | Deep Sea | `#2fbfb0` |
| Palette | Lilac | `#c3a6ff` |
| Danger, and nothing else | Soft Red | `#ff8f8f` |
| Stars and lines | Moon | `#c9cde0` |

The look is dark only, with rounded corners and hairlines instead of fills. Colours are named for what they are, not for what they mean, and each app decides what each colour means. All the rules are in [`packages/lib-ui`](packages/lib-ui/README.md).

## Scope

**In**

- All your apps, in one repo: one change across several apps is one commit, one merge and one revert.
- One design for all of them, through lib-ui and the star icons.
- One place for credentials: Atlas, encrypted, handed out to devices.
- One data repo, `data-project-atlas`, written only by Atlas on one server, with one folder per app that can be restored on its own ([concept](docs/data.md)).
- An overview of all your ground-truth software and places: devices, repos and connections.
- Freedom to choose the AI provider: Claude, or ChatGPT through Codex.

**Out**

- A product, a business, or an operating system of its own. This is a toolkit for one person.
- Apps that log in by themselves, or that keep credentials only on one laptop.
- App data in this repo. Data lives in `data-project-atlas`, never here.
- An agent on every device from the start. SSH comes first.

## Where it is going

- [x] Hestia, Atlas, Odysseus, Lyra, Hermes, Chronos and lib-ui gathered here, each with its full history
- [x] The palette, the icon grid and a star icon for every app
- [x] The Atlas connection broker, with credentials encrypted in `data-atlas`
- [x] Switch over: this repo is the one that runs and gets changed (the original repos are archived by hand once everything works)
- [x] Atlas as the data home on the laptop, running Chronos, Hermes and Lyra from this repo and deploying what is merged
- [ ] Hestia's data in `data-project-atlas`, Hestia only on the server
- [ ] Atlas manages the repos: leases, worktrees, merges
- [ ] Odysseus syncs through Atlas
- [ ] Hermes phase 2: Hestia and the brain update read from Hermes instead of Gmail
- [ ] Chronos takes over from Google Calendar, and Hestia reads and writes through it
- [ ] Every app on lib-ui
- [ ] Spotify through the broker, and more channels for Hermes

---

## The repo

Start with the [workspace vision](docs/vision.md), trace a workflow through the [interaction map](docs/architecture/interactions.md) and find its code in the [architecture index](docs/architecture/README.md). See [planning in Hestia and implementing in Codex](docs/architecture/development.md) for parallel changes.

| Folder | What it is |
| --- | --- |
| `apps/atlas` | Atlas, devices, connections and apps |
| `apps/chronos` | Chronos, the calendar |
| `apps/hermes` | Hermes, the communication layer |
| `apps/hestia` | Hestia, the inbox app (internal name `app-ai`) |
| `apps/lyra` | Lyra, music discovery on the Pi |
| `apps/odysseus` | Odysseus, the browser |
| `packages/lib-ui` | lib-ui, the shared look (a package, not an app) |

Each folder was imported with its full history (`git subtree add`, 06-12-2026). Data stays in the data repos, never here.

### Status

This repo is the one that runs and gets changed. On the laptop, Hestia runs from its clone, and Atlas runs Chronos, Hermes and Lyra from it and deploys every merge into main ([data and running](docs/data.md)). The original repos are only read now, and nothing writes to them any more. They get archived by hand once everything works.

### Independent workspaces

Run `npm run instance -- install personal --local` and then `npm run instance -- start personal`. Repeat with another name to run a second workspace. The [installer guide](docs/architecture/instances.md) covers one-command GitHub installation, automatic startup, and adding a Linux Hub through **Devices → Install Atlas**.

### Trying it next to the live apps

`npm run dev` starts Hestia, Atlas, Hermes and Chronos from this repo (`npm run dev -- hestia lyra` picks others, `--list` shows all). Each runs on its live port + 1000 (Hestia 5317, Atlas 5700, Hermes 5950, Chronos 5720), with its data in `.dev-data/<app>/`, and nothing goes back to GitHub or to the live apps' data:

- Hestia: stand-in Claude and a throwaway vault, no self-update, no data repo.
- Atlas: a local registry, copied once from the live one; credentials it hands out stay in `.dev-data/atlas/connections`.
- Hermes: no Gmail sync unless `--sync`; it reads the live brain.
- Chronos: its own data; it reads the live brain's Projects Index.
- Lyra: no timers. Odysseus: its own profile, no sync (opens a window).

`--fresh` starts an app's data over. Ctrl+C stops all of them. Logs are in `.dev-data/<app>/dev.log`. Ktesios keeps its private folder outside Git. Run `npm run dev -- --list` for the actual paths.

On the laptop the copy for this is started hidden by `scripts/dev-start.ps1` (log in `.dev-data/dev-run.log`); `scripts/dev-stop.ps1` stops its process tree.

### Tests

Each folder keeps its own `package.json` and tests. `npm test` at the root runs them one folder after another (`npm test -- atlas lyra` runs only those). On GitHub, `.github/workflows/tests.yml` runs every folder in its own job.

### The banner

`docs/readme/hero.svg` is drawn from the apps' own icons by `node docs/readme/make-hero.mjs`. Run it again after an icon changes.
