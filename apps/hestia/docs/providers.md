# AI providers

Personal Hestia uses `runAgent` in `server/agent.js` to select Claude or Codex. Both adapters receive the same app tools. The [workspace catalog](../../../docs/architecture/workspace-tools.md) supplies shared operations through `catalogTools`. Its handlers validate inputs on both paths and check cancellation before returning results. Employee Hestia binds its own authorized handlers to the same catalog.

Codex stores tool definitions with the provider session. Hestia saves a hash of the registered definitions. If a conversation predates the hash or its tools have changed, the next turn starts a fresh provider session with the existing conversation recap in the same Hestia thread. For transcripts over 300,000 characters, that recap keeps the first 40,000 and last 260,000 characters. The saved thread stays intact. Unchanged tools allow a normal resume. The hash never grants permissions.

## Where things live

| File | What it holds | Provider-specific? |
|---|---|---|
| `server/agent.js` | `runAgent`: picks the provider, records usage, notes limits; the stand-in (`APP_AI_FAKE=1`) | no |
| `server/providers/index.js` | the registry: `getProvider(name)`, `providerNames()`, `DEFAULT_PROVIDER` | no |
| `server/providers/claude.js` | one turn through the Claude Agent SDK (Claude Code) | yes |
| `server/providers/codex.js`, `codexthread.js` | ChatGPT through Codex: the small jobs (`codex exec`), threads (`codex app-server`) | yes |
| `server/policy.js` | what a turn may do (folders, commands), written against Claude Code's tool names | the rules no, the tool names yes |
| `server/apptools.js`, `server/google.js` | the app's own tools, described without an SDK | no |
| `server/mcptools.js` | `defineTool`, `defineServer`, `ok`, `fail` | no |
| `server/activity.js` | the one-line description of a tool call in the interface (Claude Code's tool names) | names yes |
| `server/plan.js`, `server/limits.js`, `server/usage.js` | Claude's plan meter, Claude's five-hour and weekly limits, Claude's prices | yes, still Claude-only |
| `scripts/login.mjs` | signs in the Claude Code inside the SDK | yes |

## An adapter

A module in `server/providers/` exporting:

- `name`, `label`: `'claude'`, `'Claude'`.
- `models`, `modelFor(name)`: the app names its models by Claude's families (`haiku`, `sonnet`, `opus`, `fable` in `state.js`); `modelFor` maps such a name onto the provider's own model. Claude takes them as they are.
- `run(params)`: one turn (below).
- `friendlyError(text)`: an error as Florian should read it (sign-in, limit).
- `afterRun()`: optional, called after every real run (Claude: the plan meter asks again).
- `limitFromError(message)`: the usage limit a run that threw ran into, `{ until, type }` or null.

### `run(params)`

The parameters `runAgent` passes on, the same for every provider:

- `prompt`, `systemAppend` (the app's instructions, added to the agent's own), `cwd`, `model`, `effort`, `title`, `signal` (abort), `resume` (the session to carry on).
- `mode`: `thread`, `extract` (the brain update), `plain` (no tools), `lookup` (web only). What each may do is in `policy.js`.
- The folders: `artifactsDir`, `workDir`, `readDirs`, `protectedPaths`, `repoDir()`, `reposDir`, `repoRoots`, `repoShared()`; flags `shell`, `artifactsShell`, `vaultWrite`, `secretsKey`.
- `mcpServers`: tool servers by key (`google`), as `defineServer` objects (or a server in the provider's own form, passed through). In a thread the adapter adds the app's own server, `buildAppServer({ spinOff, stackTools, repoTools, showFile, piShell, moveEvent, useDocument, continueLater, markPressing, rerunBrain })`, under the key `app`; the agent sees its tools as `mcp__app__<name>`.
- `steer`: the adapter sets `steer.push(text)` to put a message from Florian into the running turn, returning false when it cannot.
- `onEvent(event)`: what happens, as it happens (below).

It resolves to `{ sessionId, text, finalText, error, aborted, usage, cost, limit, context }`: the whole text, the last reply, an error for Florian (empty when it worked), the tokens (`input_tokens`, `output_tokens`, …) and price, the limit hit (`{ until, type }` or null), and how many tokens the conversation holds now.

### Events

| Event | When |
|---|---|
| `{ type: 'session', sessionId }` | the session is known (and again if it changes) |
| `{ type: 'text-start' }`, `{ type: 'text', delta }` | a reply block begins; its text streams |
| `{ type: 'activity', text }` | the model is thinking |
| `{ type: 'tool-input', name, input }`, `{ type: 'tool', name, summary, helper }` | a tool call, with its one-line summary (`activity.js`) |
| `{ type: 'tool-result' }` | tool results came back |
| `{ type: 'background', tasks: [{ id, description, type, outputFile }] }` | the jobs running in the background changed |

### What carries over between providers

A thread's session belongs to the provider that made it. A thread whose session is gone, or that changes provider, starts again from its own text (`recap` in `server/runner.js`), so nothing a thread said is lost.

## ChatGPT: the Codex adapter

When Hestia runs under Atlas, [Connections](../../atlas/docs/chatgpt-connections.md) can assign a ChatGPT account to every Codex run. Each assigned account has a separate local profile. Settings directs you to Atlas for managed accounts.

`server/providers/codex.js` runs a turn through `@openai/codex-sdk`, which starts the Codex CLI that ships with it (`@openai/codex`), signed in with the ChatGPT subscription.

- **Sign in** once per computer: `npm run login -- codex` prints a link and a code to enter in the browser. `npm run login -- codex status` checks the sign-in, `npm run login -- codex logout` signs out, and `npm run login -- codex relogin` signs out and starts device sign-in for another account. Run these as the same user and with the same `CODEX_HOME` as Hestia; other Codex processes sharing that profile use the same sign-in.
- **AI for new chats and automatic tasks** in Settings → General selects the provider for new conversations, card runs, repair chats and small jobs. Follow chat uses the last chat Florian messaged, or the open chat for a brain update.
- **Models** map by workload. `haiku` → `gpt-6-luna`, `sonnet` → `gpt-6.1-terra`, `opus` → `gpt-6.2-sol`, and `fable` → `gpt-6.3-astra`. The built-in ChatGPT Extra tier uses `xhigh` effort.
- **How it runs**: read-only sandbox, no approvals, an empty working folder of its own (`codex-plain/` in the data folder), no AGENTS.md, web search only in `lookup`. The app's instructions go in as `developer_instructions`, or into the input when longer than 6,000 characters (the Windows command line is short). The session file of a job is removed afterwards. Usage lines carry `provider: "codex"` and cost 0 (subscription).
- **Text** arrives a reply at a time, not word by word.

### Threads on ChatGPT

The [brain update runner](../server/extract.js) starts Codex in the vault folder (in Atlas mode, `apps/mnemo` inside the data checkout). The [app-server adapter](../server/providers/codexthread.js) requests `workspace-write` with `untrusted` approvals on extraction start and resume. The [filing policy](../server/policy.js) checks patch targets and protected paths. Follow-up answers use thread mode with vault writes enabled while the runner holds the vault writer.

On fresh and resumed Codex extractions, the [file tools](../server/providers/extractfiles.js) run in Hestia without shell approval. Each turn binds `vault` to `cwd` and `transcripts` to the selected batch in `readDirs[0]`. Ordinary threads have no handlers for these tools.

- `extract.list_directory({"root":"transcripts","path":"."})` returns JSON with an `entries` array of readable names and types (`file` or `directory`).
- `extract.read_file({"root":"vault","path":"Agent/Thinking With Me.md"})` returns JSON with `text` and `nextOffset`. For a listed batch file use, for example, `{"root":"transcripts","path":"Notes for Claude.md"}`. Each call reads up to 8192 UTF-8 bytes starting at byte `offset` (default zero). Append the text verbatim and repeat with the returned offset until `nextOffset` is null.
- Paths are relative to one root. Absolute paths, drive prefixes, parent traversal and links or junctions outside that root are denied. The app checks resolved targets and listing entries with the existing `Read` policy. A failed call returns the logical path and reason. If a required input cannot be read, report `STATUS: blocked` with that error under `## Failure`.

The extraction prompt reports `updated`, `nothing` or `blocked`, with questions in a separate section. The runner verifies the staged paths before committing. App exports under `Threads/`, `Work/` and `Archive/Work/` contribute zero to the filing count. A failed required read or edit leaves the input checkpoints in place. The update thread points to a batch manifest next to the saved transcripts on the collecting machine. Retry uses those inputs and the original cutoff, including the original Chronos filing source. New input waits for the following update. Changing the thread’s provider with per-provider quick select enabled lets the retry use another provider.

On handover, Atlas carries the notes pad, thread records and checkpoints. Raw extraction transcripts stay on the collecting device. If a batch is missing on the new owner, Hestia recollects the still-unfiled sources there, keeps the original Chronos filing identity and reports the new collection. A malformed local batch stops the update for inspection.

Hestia records a random batch marker in the vault commit and saves the matching checkpoint metadata on the update thread before committing. After an interruption it checks the pulled vault history first. A matching commit lets Hestia finish advancing the saved checkpoints without repeating the model turn. It removes an already filed pad prefix only when its digest still matches, preserving later typing. If the saved update had questions, the recovery message asks for a review of the commit.

During card filing, Hestia appends the recorded outcomes to `Artifacts/Opportunities/Log.md` itself. Codex still declines model edits there. A declined attempt to add those rows can be covered by Hestia’s own verified filing. An interrupted turn, a blocked report or a failed edit elsewhere leaves the batch pending.

Quick select names the provider for a turn. Auto retains the session’s provider. Stack tasks use the lead’s tier on the automatic provider. A Codex brain update uses the extract policy, disables web search and keeps its provider when it resumes to shorten notes or answer filing questions.

`server/providers/codexthread.js` runs such a turn through Codex's app server (`codex app-server`, JSON lines over stdio, its experimental API on), one process per turn:

- **The app's rules** (`policy.js`): the thread starts with approval policy `untrusted` and no sandbox, so Codex asks before every command and every file change, and the app answers with the same rules Claude is held to. A command that only reads (Codex parses it: read, list, search) is let through when every path it names is one Claude's Read may read. A declined call is followed by a message in the turn with the reason. Codex runs a saved Python or Node script through `app.run_workbench_script`. Only its child process gets the requested secret environment variables. The app redacts output before returning it to Codex.
- **The app's tools** are Codex's "dynamic tools", one namespace per server (`app`, `google`): Codex calls back into the app over the same connection (`item/tool/call`). They are given when the thread starts and stay with it when it is resumed in a new process.
- **Messages added mid-turn** go in with `turn/steer`.
- **Text** streams word by word (`item/agentMessage/delta`).
- **Sessions**: Codex's thread id. A thread records which AI its session belongs to (`sessionProvider`); a turn on the other AI starts from the thread's text (`recap`). A session Codex no longer has reads as "No conversation found", like Claude's.
- **What the agent is told on top** (`THREAD_NOTE` in `codex.js`): the tool namespaces, files read with shell commands and written with apply_patch, no background jobs that wake it (start detached, `continue_later`), no sub-agents, web pages by search or curl from the workbench.
- **Checked** against codex-cli 0.172.0 with a real turn on the Pi, 01-12-2026: the vault stayed unchanged, a file went into the artifacts folder, Calendar and show_file were called, the next turn resumed the session. `node scripts/try-codex-thread.mjs` runs the same check where Codex is signed in.

The meter reads each provider’s plan. The shared limit tracker in `limits.js` tracks Claude.
