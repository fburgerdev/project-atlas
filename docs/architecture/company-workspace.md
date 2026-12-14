# One company workspace

**Design decisions through 14 December 2026.** This is the target for a company adopting Project Atlas. The first intended deployment is Oater. The [standalone company pilot](company-pilot.md) implements a restricted employee interface. Installing Agora, pairing a Hub or putting Hestia behind private HTTPS cannot by itself make a workspace safe to open to employees. See [current code](interactions.md#current-code-and-implementation-gaps) and the [proposed rollout checks](integration-review.md#company-pilot).

Use this page for deployment, identity and access. Follow [Hestia for each employee](employee-hestia.md) for what a person experiences, [data layout](data-layout.md#company-data) for where things live and [the interaction map](interactions.md#working-together-through-agora) for worked examples. Examples and proposed implementation techniques leave room for engineering choices. [Collaboration questions](employee-hestia.md#deferred-collaboration-decisions) remain open.

## A day at work

A Sales employee opens Hestia on a laptop. On the way to a customer they resume the same thread on their phone. They can ask about a case, inspect their team's part of the company overview, prepare a document and use the Sales mailbox. They cannot see Finance correspondence about that same customer. Their assistant has exactly the same boundary, including when preparing something in the background.

**One company runs one Atlas instance.** It has one data home, one published Echo, one shared Mnemo brain and one logical company Athena tree. Each person gets an independent Hestia environment with their own inbox, instructions, working files and isolated execution. Agora determines which records and connections each person can use. The apps keep the authoritative records. Two employees can work on the same order without synchronizing two copies of it.

The company overview shows those same records under the viewer's permissions. Knowledge can move from an individual's notes into role or company guidance within the shared brain. Preserve any distinct context and check the audience before making a finding more widely available. A separately owned personal Atlas remains independent. [Peer Echos](interactions.md#peer-echos) are deferred to possible collaboration between independent workspaces.

## Deployment and updates

| Concern | Direction |
| --- | --- |
| First deployment | Keep the personal and Oater instances independent even while testing on the same Hub. Give each its own repositories for data and Echo, state, credentials, services, ports and publication authority. They may follow the same app repo. |
| Company production | Move Oater to a company-operated server. It must keep workers, backups, scheduled reviews and Echo publication running with the original laptop offline, including after a reboot. Maintain a single writer for each owned resource during the move. |
| Employee entry | One private HTTPS address in the tailnet for Hestia. Employees need only a browser and an authorized connection. Keep the Atlas dashboard, peer endpoints, app APIs, shell, repositories and host accounts outside employee access. |
| Maintenance | A company operator maintains the installation and provider connections. One Agora administrator manages people and company access. The same person can perform both jobs. Holding one title grants no credentials for the other. Defer a larger support and administration model. |
| Distribution | Maintain a common upstream product that companies can adopt independently. A company can deploy from its own mirror and follow upstream changes. Keep company data and configuration out of the product. Mirror automation and commercial arrangements remain separate work. |
| Updates | Keep automatic updates. Select the app repository and tracked branch per instance. A test installation could follow `dev` while production follows `main`. Keep data and Echo publication independent of the app branch. No new branch or release process is assumed. |

**Today.** The [installer and Hub setup](instances.md) prepare named instances and standbys. A standby leaves shared publication on the original device. The [runner](../../apps/atlas/runner.mjs) checks and fast-forwards the configured app branch, defaulting to `origin/main`. The standalone company pilot blocks pairing. A missing branch or divergent clone should surface a repair in Atlas. Never silently change what a company runs. Separate port ranges under one OS account still share some host privileges.

**AI capacity is a deployment choice.** The current [Workspace AI setting](director.md) selects providers whose logins live on the device running the app. For a company, prefer centrally operated inference with usage and cost visible by workload. Keep employee identity and data authorization intact across provider changes. The provider, commercial terms, subscription eligibility, budget and routing remain open. Measure representative usage before committing. Do not assume one personal login or a pool of interchangeable seats covers company use.

## Identity from a device to an employee

```text
Employee laptop or phone
        │ private HTTPS
        ▼
Trusted Tailscale entry ── verified caller and device context
        │
        ▼
Hestia session ── workspace + active Agora employee
        ├── personal inbox and isolated work environment
        ├── authorized read-only Echo view
        └── app operations checked by the owner at execution
```

1. The administrator associates the employee with a verified Tailscale identity and approved connections. Multiple devices can resolve to the same employee. Adding a phone preserves the person's roles, inbox and preferences. Removing it must end access from that device.
2. Hestia derives the person on the server. An employee supplies neither a trusted employee ID nor a role list. GitHub remains useful for repositories. Employees need no GitHub account or separate public website for this plan.
3. Enforce an active membership in this instance. An unknown, suspended or ambiguous identity gets no company session. A contact, display name, mailbox address or calendar participant never establishes membership.
4. Bind background work and long-lived connections to the same person. Recheck authority when work resumes and before releasing data or applying changes. Preserve records on departure unless explicitly purged.

**Implementation constraint.** Tailscale user identity alone cannot tell which person is holding a shared device. If using Serve identity headers, only trust an authenticated ingress path that prevents direct access and caller-supplied identity headers. Verify how to bind and revoke individual devices separately from user identity. Shared computers and service devices need a separate design before supporting them. Preserve [workspace transitions](interactions.md#workspace-transitions). Close employee access before intentionally switching to a combined personal inbox.

## What decides whether an action can happen

| Question | Authority | Example |
| --- | --- | --- |
| Who is acting? | Verified session and Agora membership | Max on his phone |
| May this person use this resource? | Agora role rules, explicit exceptions and connection assignments, enforced by the owning app | Read a customer file, use the Sales mailbox |
| Whose job is this? | Responsibilities in Mnemo and assignments on the actual work | Anna usually handles the customer |
| Should Hestia ask first? | The employee's approvals for this precise kind of work | Prepare a draft automatically, show it before sending |
| Is the operation valid now? | The owning app and its current state | A card cannot advance twice |
| Who can change the server? | The installation operator | Change a service account or update source |

Keep the distinction visible in Hestia. It can say “Anna normally handles this account” and still help Max if he is authorized. A responsibility description, a learned instruction, an approval or a model's confidence cannot grant authority.

## Roles and resources

There are two independent hierarchies. Roles describe who inherits grants. The resource tree describes which objects a grant covers.

```text
Company                        Knowledge/
├── Engineering                ├── Handbook/
│   └── Software               ├── Engineering/
├── Sales                      │   └── Releases/
│   └── Account Management     └── Customers/
└── Operations                     └── Example/
                                       └── Margin.md
```

- **Role ancestry.** Store only explicit memberships. Software includes Engineering and Company grants. Company alone receives no Engineering grants. A person can also hold Sales or Operations. Deeper roles add access. A role lead gets no automatic right to other employees' conversations.
- **Resource ancestry.** Start without access. A folder rule cascades. A nearer folder or file exception can narrow or expand it within that role. A readable document can sit inside a hidden folder. Resolve applicable grants per role, then take the strongest across effective roles. See the [two-role example](interactions.md#a-document-inside-a-restricted-folder).
- **Levels.** Read permits inspection. ReadWrite includes creation, editing and deletion. An explicit restriction can remove inherited access on that branch. Keep unauthorized names, excerpts, counts and paths out of discovery by default. A collision can say that the requested name is unavailable without identifying the hidden record.
- **Structural edits.** Evaluate source, destination and affected descendants. A writable parent cannot be used to delete a protected child. Preserve explicit exceptions across renames. Explain consequential changes. A move exposing records to a wider audience needs administrator approval by default, relaxable for a precisely approved case.
- **Knowledge about roles.** The company describes responsibilities in ordinary Mnemo notes. Agora's `AGENT.md` explains where to consult them. Keep the folder name configurable in those instructions. Changing a description can influence assignment. Only a permission change alters access.

**Example.** A Software employee can read the Company handbook and Engineering notes, and edit Software release notes. Assigning only Company grants no access to the Engineering notes. If the employee also takes a Sales role, they gain its customer access without losing Software. Removing Sales later leaves both Engineering and Software intact.

### Three different ways to help a colleague

| Intent | Result | Limit |
| --- | --- | --- |
| “Tell Max this figure” | Hestia checks the selected content, warns about confidentiality and lets the sender omit it or deliberately include it. Max receives the approved information in his own thread. | This is a snapshot. Max cannot open the source or follow future changes through it. |
| “Let Max read this project until Friday” | A reader can explicitly grant temporary Read without involving the administrator. Record issuer, recipient, exact scope and expiry. | No onward delegation from borrowed access. Respect hidden descendants. End the grant on expiry, withdrawal or loss of the issuer's underlying access. Preserve Max's independent grants. |
| “Give Max the Sales role” | The administrator changes membership. Show what access would change through inheritance. | Permanent grants, ReadWrite exceptions and role changes require administrative authority. Individual exceptions must be explicit and time limited. Never infer them from collaboration. |

Losing access stops fresh retrieval of that material, including via old links, indexes and historical versions. People retain their own prior conversations and information deliberately delivered there. A past conversation cannot authorize a fresh source read. Explain this distinction before sharing.

### Administration through Hestia

Use an authenticated administrator thread. Resolve ambiguity first. Present the proposed change and its effective consequences, then ask **Change? Yes / No** by default. The administrator may explicitly relax this prompt for a precise action and context under the [ordinary autonomy rules](workspace-contract.md#permission-to-do-more). A relaxation cannot give another person administrator authority. Record the actor, affected person, decision and outcome.

The administrator can work in an employee's Hestia, including taking action. Proposed safeguards are a persistent indication of whose environment is open, the employee's effective scope while working there, and separate attribution of the actual administrator and represented employee. Keep this distinct from the administrator's company-wide view. The policy for sensitive employee material is [still open](employee-hestia.md#deferred-collaboration-decisions).

## Connections and MCP tools

Keep the administrative model small. Define access on resources, connections and administration. Avoid making a company configure a second permissions table for every tool. Tool authors must identify the resources, connection and effects of each operation. The server and owning app enforce the required authority on every invocation, even if a tool was previously offered to the model.

| Example request | Check at execution |
| --- | --- |
| Find a proposal | Filter the source, search index, snippets, attachments and links before returning them. |
| Move a case | Check affected records, change in audience, current revision and workflow rules. |
| Reply from a mailbox | Verify the actual sending connection, displayed recipients, content, attachments and applicable delivery approval. |
| Assign a role | Require the administrator and the applicable approval. Ordinary ReadWrite on a file cannot edit access policy. |
| Run a calculation | Use only the isolated employee workspace. Host maintenance and provider secrets stay outside it. |

**Hermes example.** In the initial design the administrator provisions an email account externally, connects it in Hermes and links the connection to the employee or role in Agora. Apply the same model to a WhatsApp number. Automating provisioning through MCP can come later. A connection gives access to its inbound and outbound history and permits use of that channel. There is no separate recipient allowlist. Someone who knows an address can use it without gaining access to restricted contact notes.

A contact may span multiple accounts. Build each conversation list, attachment view, digest and suggestion from the allowed accounts. Revoking a mailbox must also stop pending sends from it. A provider credential stays with the service handling the connection. An employee receives the authorized capability. [Existing account scope](../../apps/hermes/docs/inbox-feed.md#personal-gmail-authorization) is one building block.

For a new tool, ask what it can disclose, change or deliver and whose authority it exercises. New external powers need an explicit source of authority. Never let a generic shell, arbitrary network request or service credential bypass those checks.
