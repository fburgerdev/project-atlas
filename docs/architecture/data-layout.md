# Workspace data and Echo

Product decisions through 14 December 2026. This is the target for migration. The [interaction map](interactions.md) and [data service notes](../data.md) describe existing behavior. Check the owning app before relying on any target path. Names in the examples illustrate the layout.

## Where to make a change

Each instance has its own data and private Echo repositories. Instances can share the application checkout. Use the owning app to change its data. The [Managing Director](director.md) coordinates shared writes. A generated Echo is read-only and can be rebuilt. Keep architecture and developer guidance in the application repo.

Each app has an `AGENT.md` explaining how to work with its data. Keep durable processing state separate from user content under `System/` where needed. Keep temporary files, logs, local installation paths, ports, private keys and machine-bound sessions on the appropriate device, isolated by instance. Preserve stable identities across renames and moves. A readable filename can change without creating a second task or losing a link.

## Productivity and knowledge

Example paths under the data repository's `apps/` directory, with app-level instructions omitted for brevity.

```text
athena/Trees/GTD/
  AGENT.md
  Purpose.md
  Vision.md
  0. Research/
    area.json
    Field study/
      project.json
      Review results.action
      Signed form.wait
      Review meeting.calendar
  1. Operations/area.json
  Unordered/Health/area.json
  Waiting For/Receipt.wait
  Someday/Learn pottery.idea
chronos/Calendars/
  Personal/YYYY/MM/DD Appointment.calendar
  Work/YYYY/MM/DD Conference.calendar
mnemo/
  Self/
  Trees/GTD/0. Research/
    Area.md
    Field study.md
  People/
  Organizations/
  Learnings/
```

- **Athena** discovers named trees under `Trees/`. The tree's instructions explain its rules. Area prefixes encode priority. Items have short names and structured contents. Encourage projects while allowing direct area items and standalone projects. Each item lives in one place. A linked wait belongs to its project. Completed work leaves the live tree, with Git for recovery. Keep tracking open waits even when the project pauses for lack of an action. Resume when that condition alone clears.
- **Chronos** uses one app guide and the same event format as Athena. Events attached to productivity live with their work. Chronos owns independent personal and work calendars. Route clear matches and ask about ambiguous ones in batches through Hestia. Retain dated history. On project closure preserve historical events in Chronos with references and resolve future dates before removal. Store a recurrence rule and exceptions. On change or cancellation close the old rule at its last actual occurrence, preserve it there and date any successor under the same series identity.
- Publish upcoming and new events from both owners to Google, including visibly tentative events that leave the slot available. Exclude waits and chases. Remove old Google imports locally only. Avoid republishing existing events. Never infer a Google deletion from the disappearance of a local import.
- **Mnemo** mirrors areas and projects only, with one Markdown file per project. Create and move notes with the tree. Create notes for approved contacts. On retirement extract enduring knowledge into relevant active notes before removing the obsolete note. Replace superseded decisions in context. Keep exploration distinct, ask before promoting inferred personal lessons and prune manually. Extended background belongs here. Daedalus owns evidence for improving AI instructions.

## Communication and conversations

```text
hermes/
  Contacts/People/*.contact
  Contacts/Organizations/*.org
  Contacts/Unconfirmed/
  Conversations/Gmail/<account>/YYYY/YYYY-MM-DD HH-MM Subject.mail
  Conversations/Outlook/<account>/YYYY/YYYY-MM-DD HH-MM Subject.mail
  Conversations/WhatsApp/<number>/YYYY/YYYY-MM-DD.jsonl
  Junk/YYYY-MM/
hestia/
  Threads/YYYY/MM/DD Title/
    thread.json
    messages.jsonl
    events.jsonl
    tools.jsonl
    usage.jsonl
    draft.md
    references.json
    Artifacts/Versions/
  Cards/
```

- **Hermes** stores each inbound or outbound message once. Dated indexes connect people and organizations across channels. Groups share the organization format. An organization can refer to an exclusive contact's index. Classify individual messages where relationships overlap. Generate the inbox from records. Start an unconfirmed index at first contact, propose promotions in Hestia batches and allow later suggestions. Promotion preserves the backlog. Expire unpromoted indexes and exclusively associated records after three months of inactivity. Clean junk older than three months monthly.
- Ignore archived WhatsApp chats in both directions without backfill. Keep earlier records. Personal messages provide silent context. Exclude them from professional digests, reply suggestions, attachment downloads and voice transcription. A clear work exception applies to that message alone. Transcribe work voice notes. Link retained attachments to Ktesios. Sending still requires the user's explicit action in Hestia.
- **Hestia** retains conversations, cards including rejected ones, and artifact revisions. Preserve both histories when folding one thread into another. Retire reports. Keep uploads that Ktesios declines outside Git on the hosting device, with availability visible elsewhere. Protect credentials throughout. A recurring task such as queue ordering can move from general instructions to a Daedalus artifact on approval.

## Learning, files and browsing

- **Daedalus** uses an app and capability hierarchy such as `Hestia/Writing Mails/Instructions.md` and `Evidence/YYYY/MM/DD Title/` within its data root (currently keyed as `deadalus`). Collect independent evidence including context, original, final, feedback and intermediate revisions. Interpret feedback at collection. Weight original and final most heavily. Keep useful excerpts or feedback for large media. Preserve manual edits as strong evidence. Offer periodic counts, run improvements on approval and show the changes in Hestia. Proposal runs and pruning remain manual. For a future company instance, personal instructions override company defaults. The admin selects whose evidence can contribute directly to company rounds.
- **Ktesios** manages one readable tree of actual files outside Git. Mirror its paths under `Catalogue/` with a `name.ext.json` per file containing location, summary, source links and destinations. Keep destination settings in `destinations.json`. No version library. Copies flow outward. Bring back edits from a separate collaboration copy on request. Wait for a cleanup answer, then verify the configured archive before removal or use recoverable trash when none exists. An offline archive blocks removal.
- **Odysseus** starts with device-specific sessions under `devices/<device>/odysseus/`, separate profiles, daily browsing records and short undo with original placement. Keep credentials separate. Incognito and locally detected sensitive visits leave no history, Echo record or learning sample. Moving a tab to incognito forgets the retained visit. Filter before persistence and publication. Removing a previously published record from the current snapshot cannot erase earlier Git commits.

## Workspace administration

Proposed physical paths for administrative and device records. The device directory here contains portable records specific to that device. Runtime state stays on the machine.

```text
apps/atlas/
  AGENT.md
  Workspace.json
  Devices/*.device
  Apps/*.app
  Connections/*.connection
  Secrets/*.age
  System/
devices/<device>/odysseus/
  session.json
  History/YYYY/MM/DD.jsonl
```

- **Atlas** retains registered devices until explicitly removed. Track current ownership and investigate discrepancies. Placement changes by explicit handover. Keep operational history limited. Eliminate runtime contract management from Atlas. Maintain design guidance here in the code repository.
- Keep transferable credentials encrypted per instance. The proposed split gives Atlas the connection overview and credential availability checks. Each consuming app handles its provider protocol and live sessions. Check authentication on the destination before completing a transfer and surface necessary reauthentication. Keep private keys local.
- **Agora** is optional in personal mode. See [company data](#company-data) for roles and access. Creating an employee never requires creating an external contact.

- Leave Lyra and Dio outside this redesign. Talos stays retired. Preserve outstanding useful work in Hestia before clearing obsolete plans and inspector records from active data.

## Company data

See the [current pilot storage map](company-pilot.md#storage-and-recovery) for the implemented paths. The following **proposed paths** describe the longer-term [company design](company-workspace.md). Personal installations keep the simple layout above. Preserve stable employee and record IDs across display-name changes, moves and handovers. Folder names below illustrate the structure. They do not specify a migration or a required on-disk schema.

```text
apps/
  agora/
    AGENT.md
    Roles/Company/role.json
    Roles/Company/Engineering/role.json
    Roles/Company/Engineering/Software/role.json
    Employees/<employee>/
    Permissions/
  hestia/
    AGENT.md
    Employees/<employee>/
      AGENT.md
      Threads/YYYY/MM/DD Title/
        thread.json
        messages.jsonl
        Artifacts/Versions/
      Inbox/
      Working Files/
    System/
  mnemo/
    Knowledge/
      <company-defined role guidance>/
      Employees/<employee>/
  deadalus/
    Company/<app>/<activity>/
    Employees/<employee>/<app>/<activity>/
```

- **Agora** stores the role hierarchy, explicit memberships, active employee identities, device associations, connection assignments and central resource rules. Keep expiry and issuer for delegated Read. Compute inherited access. Never copy every ancestor role into the employee record. Put role descriptions in Mnemo. Agora's `AGENT.md` explains how to find them. Avoid a fixed knowledge path on each role.
- **Hestia** partitions by employee before date. Retain the same per-thread history and supporting files described above. Keep personal drafts, queue state, approvals and background jobs scoped to the same person. Cross-person delivery carries approved information into a recipient-owned thread. Correlate by source and task IDs. Never mount another person's thread.
- **Mnemo and Daedalus** separate facts from instructions and examples. Create employee knowledge only when useful. Preserve original evidence ownership when a company round draws on selected employees. Include only authorized guidance and evidence in a person's view.
- **Athena and Chronos** keep one logical productivity tree. Associate commitments with the appropriate person. A personal reminder can live in that tree. Physical assignment fields, visibility of calendars and delegated work representation remain [open](employee-hestia.md#deferred-collaboration-decisions).
- **Hermes and Ktesios** keep their canonical hierarchies. Resolve access to correspondence through the specific account or number, including when a contact index combines accounts. An attachment filed in Ktesios needs a source reference and an appropriate audience.

**Echo is derived.** The server can organize the complete export by employee and date under `Threads/`. The [employee projection](employee-hestia.md#what-the-agent-can-reach) includes that person's own conversations, permitted resources, applicable instructions and permitted correspondence. Generate its map, links, search data and any machine records from the same authorized set. Never expose the company Git history. Do not copy the operational inbox or raw credentials into a projection. Test both a full rebuild and a permissions change between publications.

## Echo

```text
README.md
AGENT.md
Knowledge/        Self, Trees, People, Organizations, Learnings
Productivity/     GTD, other trees and combined Calendar
Communication/    People, Organizations, Gmail, Outlook, WhatsApp
Threads/
Artifacts/
Browsing/
Files/
Workspace/
System/           Sources, Records, Manifest.json
```

**Peer views for separate instances.** Echo automatically presents authorized peers alongside the local folders above. For example, Anna might see `Peers/Upwards/Oater/` and Oater might see `Peers/Downwards/Anna/`. Each view is read-only. Publish only the instance’s own records. Exclude imported peer folders from publication so snapshots never contain nested copies of one another. Apply the same permissions to indexes, search and diffs. Track the last successfully reviewed revision separately for each peer. See [how Mnemo uses direction](interactions.md#peer-echos).

**Generation is code only.** Mnemo builds the snapshot and Atlas publishes it. Batch changes about every two minutes. Reconcile missed changes independently of app review schedules. Time passing alone must remove finished events, even when no app wrote a file. Preserve ongoing events and future occurrences of an older series. The calendar contains no past events, waits or chases. Historical conversations can still mention past dates.

Use a folder map, reading instructions, ordinary Markdown and portable relative links. Include the apps' and trees' applicable `AGENT.md` files. Keep architecture documents in the application repo. Describe workspace configuration without secrets. Include complete retained correspondence, including personal messages for context under the same usage limits. Prioritize attributed conversations in Threads and leave raw tool traces and execution logs in Hestia. Include **all retained Daedalus evidence**, including intermediate versions. Describe Ktesios locations and summaries. Mark unavailable material and source freshness. Apply access and privacy rules to every projection, including indexes, links and machine records.

Generate links from stable IDs, explicit references and unambiguous structured relationships. A shared name alone cannot establish identity. If semantic interpretation is needed, Mnemo's scheduled or on-demand AI review can record a supported relationship in knowledge. The next code pass can link it. Never treat a derived note or a historical quotation as a fresh command.

Keep machine records under System. Move the current `Echo/records/` publisher, [diff reader](../../apps/atlas/echo-diff.mjs) and [consumers](../../apps/echo-consumers.mjs) together or provide compatibility during rollout. A path change must neither replay old work nor appear to delete every source. Advance each consumer only after successful processing. A failed publication must leave the last good snapshot available.

## Migration checks

1. Save a permanent data commit before and after each migration, alongside normal checkpoints and daily backups. Test on a disposable copy first. Inventory stable IDs, counts, ambiguous matches and unaccounted files. Stop on unexplained loss. Verify a second run makes no duplicates and a restore preserves references. Git cannot recover external file bytes or local credentials.
2. Trace a work message through a resolved wait, a single new action, its project note and a combined calendar entry. Retry after an interrupted handover and replay the same Echo revision. Verify no duplicate task, calendar publication or message.
3. Test an offline Echo clone with no running apps. Navigate from a project to its decision, source conversation, correspondence, evidence and file location. Check missing sources, ambiguous names, private content restrictions and the calendar boundary across time zones.
4. Verify the generator works with model access disabled. Run knowledge review separately. A failed review must not prevent publication or erase existing knowledge.

## Rollout

The first runtime change removes the Atlas contracts editor, API and periodic checks. App installation still validates manifests. Data transfer still restricts each app to its allowed files. Echo writes thematic folders, reads both generations of machine indexes and batches changes at two minutes. The default reconciliation interval is also two minutes. A configured reconciliation interval remains in effect.

Import eligible received and sent mail from 1 September 2026 inclusive in Europe/Berlin. Metadata alone does not count as a complete message. Respect account scope and avoid importing credentials or login codes. Never change provider read status, send, trash or trigger reply suggestions as a side effect of historical import.

### Data home compatibility during rollout

The active director materializes the readable folders when it checkpoints or saves. The first run verifies the permanent pre-migration commit against the remote. It records the post-migration commit and exposes both references under **Atlas → Data**. The regular backup continues if layout generation fails. An error there means the organized folders may lag behind the operational files.

This stage keeps the existing app stores authoritative for writes, restart and handover. Use the app to edit records. The folder views are generated from the same guarded Git tree. The first pass creates editable guides. The director tracks generated file hashes in `apps/atlas/System/layout-v1.json` and refuses to replace conflicting manual edits. A changed guide survives ordinary regeneration. Existing `trees/` and `threads/` roots retain their case to avoid collisions on Windows. The publisher leaves ambiguous dates under `Calendars/Review` and undecided GTD links in `System/Review.json`. Legacy Talos records stay recoverable, with outstanding plans copied into Hestia's Recovered folder for review.

On paired devices only state actually present in the director's checkpoint is represented. Confirm the owner and checkpoint freshness before using a backup for recovery. A local-only provider credential, private upload or file on a Ktesios disk cannot be recovered from this representation.

### Reading the first organized checkpoint

- Athena accepts a named directory such as `trees/Research/AGENT.md`. Use letters, numbers and hyphens for the directory. Its API name is lowercase. A guide alone gives an ordered tree of branches and items. A structured workflow still enforces its own types and transitions. The GTD owner links imported waits once when there is exactly one explicit project reference. An intentional move after import wins.
- Hestia's dated folders separate conversation messages, events, tool calls and per-turn timing. Original indexes and message IDs preserve ordering. Provider-wide costs without thread IDs stay in the original usage log. Drafts remain private to Hestia and its backup. Echo uses the owner’s conversation export. Daily reports are retired.
- Ktesios publishes current catalogue references and available filing summaries from the serving device. Deleted files and version bytes stay out of Echo. A missing owner can leave an older catalogue. The existing on-disk recovery mechanism remains in use.
- Odysseus filters recognized sensitive hosts locally. Detection is heuristic. Move a tab to private browsing to forget the visit. This cannot purge previous Git commits.

The compatibility release does not purge old stores, expire unconfirmed contacts or automate file deletion. Verify the permanent backups and check outstanding ambiguous links before removing a legacy store.

Echo moves explicitly referenced GTD notes into `Knowledge/Trees/GTD/` and adds links in both directions between those notes and the corresponding productivity folders. Unlinked knowledge stays at its current relative path. A missing relative source is labelled unavailable. Guide-only trees use the same discovery rules in Athena and Echo.

### Paired owner rollout

In a paired runtime Athena and Chronos open indexed individual records. Their System indexes preserve ordering, processing metadata and items outside the active view. The complete JSON envelope remains the recovery and encrypted handover representation. A received envelope changes the expected generation. The app verifies the reconstructed payload before publishing its index and checks the previous hash before retiring any managed record. A conflicting direct edit requires recovery. Use the owning app for mutations. Unpaired apps sharing a Git checkout retain the original reader to avoid two writers managing the same folders.

Chronos accepts daily, weekly, monthly and yearly recurrence with an interval, an inclusive end date and excluded dates. Berlin local times survive daylight saving changes. Echo shows the next or ongoing occurrence. A dated replacement after an occurrence closes the old rule and keeps its last actual date and series ID. A new Google entry requires its own identity. Guest invitations are never inferred from an old series.

Hestia brings pending calendar assignments and contact proposals into separate inbox conversations. Choose related rows in the thread and make a single decision. Chronos verifies calendar review keys and Athena targets. Hermes requires the authorized Gmail account for the combined contact list, keeps the correspondence in place and can suggest a deferred identity again after 30 days.

### Owner migration and verification

In the calendar inbox thread, assign ambiguous events to a project, area, Personal or standalone Work. A decision only covers the checked records. Review contacts separately. Promotion now seeds an editable note in Mnemo's existing Core/People vault on the next director checkpoint. Echo supplies the contact identity to knowledge review. Daily reports leave a managed Hestia profile on startup only if their bytes match a fetched permanent data commit.

In managed profiles, Hermes checks old junk and mail with a single unconfirmed correspondent monthly. It keeps the current month and three complete Berlin calendar months. An active inbox item, wait, recent exchange, ambiguous address or incomplete Gmail scan protects the corresponding history. The file must have its import checksum and match the last fetched data main. The expiration receipt retains that commit and hash. This does not touch the provider mailbox or expire WhatsApp chats. An unavailable data checkout defers cleanup.

New mail imports retain attachment part references. A supported Gmail document downloaded onto a Hestia workbench is offered to Ktesios only when Hermes positively classified the scoped message as professional. Ktesios decides whether to keep it. A verified receipt joins the catalogue to the matching part in the Hermes contact index. Older imports without part references and Outlook and WhatsApp attachments lack that automatic filing path. The private workbench copy stays available to the thread.

Paired Hestia profiles reconstruct messages from the verified dated streams. The portable copy remains available for transfer and fallback. Echo includes bounded, redacted Markdown and plain text artifact revisions from visible threads. Daedalus retains independent examples and feedback even after the working link disappears. Large or withheld revisions can have only metadata or excerpts.

Configure Ktesios copies on the machine with the primary files. Use dedicated empty local or mounted folders outside Git. A mirror copies the whole tree or one subtree outward. The next scan replaces destination edits. Removing a destination does not erase it. An archive must be available and verify a byte-identical copy before trashing. No destination means recoverable trash. Catalogues show copy locations without the marker token. Existing pinned revision storage remains for file recovery.

Odysseus removes recognized sign-in URLs from persisted history, pins and sessions without interrupting an active sign-in. Device history sent to Atlas excludes queries and fragments. Ordinary live tabs retain their address for restoration. Detection is heuristic and earlier Git commits remain unchanged.

Before retiring any portable store, verify **Atlas → Data** on the active director, compare the pre-migration commit with the current checkpoint, restart the owning apps and test handover in both directions. Keep the envelopes while another app or device still uses them. Check both inbox threads, open a linked note and a filed document, and compare the latest published Echo with those owners. Never use a live calendar send or provider deletion as a migration test.
