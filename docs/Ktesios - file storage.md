# Ktesios · Files

**Historical proposal.** See the [Ktesios vision](../apps/ktesios/VISION.md) and [interaction map](architecture/interactions.md#keeping-useful-files) for the decisions of 12 December 2026. The recovery system and retention periods proposed below are not requirements. The chosen design has an authoritative working folder, configurable one-way copies and optional separate archiving.

**First-version proposal for Project Atlas, 10 December 2026.** Start Ktesios on the server that holds your files. Save a PDF there and you can open it with an ordinary file manager. Connect a second site and Ktesios can recover the PDF, its earlier versions and its Atlas links after the first server is lost. Give a colleague a copy and Hestia shows exactly which version they will see.

## What Florian chose

The app is called Ktesios. Personal use starts with ordinary files in a folder on a server he controls. Ktesios should support local servers, Google Drive, SharePoint and Microsoft cloud storage, with several destinations connected at once for safety. Actions that reach another person, including a colleague, need explicit approval in Hestia. The storage roles, defaults and delivery sequence below are proposals.

## One collection on the first server

Create a **Personal** collection and choose an existing private folder. Preview the files to import, then index them in place. Keep their names, paths and formats. Keep the catalogue, version history and staging files in a separate private Ktesios directory outside both the working folder and the Atlas Git checkout. Atlas holds the app registration and connection references. The recovery copy includes everything needed to rebuild the catalogue.

Each collection starts with one writable server folder. Add any number of recovery destinations and, separately, folders where approved copies can be delivered. A Google Drive account could supply both a restricted recovery folder and a folder shared with a customer. Configure and check each folder separately. For Microsoft, offer a OneDrive folder or a SharePoint site and document library. Cloud destinations in this version accept recovery copies and approved document copies. Editing a delivered copy in a provider leaves the Ktesios original intact.

| Role | Contents | Who can see them | When Ktesios writes |
| --- | --- | --- | --- |
| Working folder | Ordinary current files, readable with other tools | Collection owner and authorised service account in the first setup | On a private save |
| Recovery destination | Encrypted file versions and encrypted catalogue snapshots, including names and paths | Recovery operators with the collection key | Automatically after each save under the configured private backup policy |
| Shared destination | Readable copy of one approved version | People with access at that destination, including inherited access | Once Hestia approves that specific publication |

A private collection needs a private working folder. Check effective access on setup and before Atlas writes. A shared mount or a cloud-synced folder can already reach other people. If privacy cannot be established, require a dedicated private folder for working files. The approval guarantee covers Atlas actions. People using another file manager or provider can independently share what they can read.

## What a link means

Give every imported file an opaque ID scoped to its workspace. Its name, folder and provider item IDs can change. A current link resolves that ID to the latest version the reader may open. A version link adds an immutable revision ID. Record the byte count and a content hash for verification. Importing two identical PDFs creates two files with separate histories and permissions.

For example, an Oater machine note can point to the **current manual**. The Hermes record of a manual mailed to a customer points to **the version sent**. Renaming the manual keeps both links working. Replacing its contents advances only the current link. Restoring an old revision creates a new current revision and preserves the intervening history.

Capture a version after a completed save. Stage and verify the bytes before advancing the catalogue. Record outstanding backup work durably in the same commit and retry by revision and destination. Concurrent Atlas saves must name the revision they started from. Preserve competing edits for review. Watch the ordinary folder and reconcile on startup and periodically. Follow a filesystem rename when identity can be established. If a move is ambiguous, preserve the old history and offer to reconnect it. Show the last indexed time because direct edits can occur between scans.

## What survives a failure

- **Accidental deletion.** Move a file to Trash in Ktesios. If a scan detects an external deletion, record it only after confirming the volume is mounted and healthy. A missing mount pauses reconciliation. Keep retained revisions available for private restore. A shared copy has its own lifecycle.
- **Second site offline.** The local save succeeds. Show “Saved here · backup pending” for that revision, retry when the site returns and verify by reading back and checking integrity. Show each site's last verified revision and time. Two folders on the same disk count as one failure location.
- **Primary server lost.** Select a verified snapshot at a surviving site, recover the key from a separately held recovery method, and restore into a fresh private folder. The snapshot includes file IDs, paths, revision history, deletion markers and access metadata. Verify the bytes and reconcile current workspace permissions before reopening access. An operator explicitly promotes the replacement after fencing off the old writer. A returning server cannot overwrite it. Rebuilding the catalogue must never replay shared deliveries.
- **Loss window.** With only one site, losing that disk can lose everything. With two, recovery reaches the newest complete snapshot verified at the surviving site. Show that timestamp independently of the latest local save. Periodically test a restore into an empty directory, including reconstruction of the catalogue.
- **Retention.** For the personal pilot, propose 30 days for trash and superseded versions. A pin for a sent or cited revision keeps it beyond routine expiry. Permanent erasure explicitly overrides pins, removes controlled copies and tracks outstanding purges at offline sites. Old snapshots must respect recorded erasures before reopening. Report provider retention or inaccessible copies separately. Oater needs its own retention settings before onboarding.

## Boundaries with other Atlas apps

**Mnemo and atlas-echo.** Mnemo maintains the note, Ktesios owns the file bytes. For a Ktesios-managed manual, render a small Markdown entry under Echo’s `Files/` with the permitted display name, revision and an authenticated Atlas link. Other Echo notes use relative links to that entry. A plain checkout remains readable offline. Opening the PDF needs Ktesios. This changes the existing Echo folder-map proposal for newly managed files. Existing Mnemo files and protected documents can stay where they are during the pilot. Filter metadata to the Echo audience before export, including filenames and links. Wider publication follows the same Hestia approval boundary. An entry already committed can survive in Git history, so removal from a later image is insufficient for erasure.

**Atlas, Agora and Hestia.** Use Atlas connection references for destination access and key handling. Use the workspace’s effective access rules, consulting Agora where installed. A file ID alone grants no access. For shared delivery, Hestia previews the exact revision, folder, audience and any overwrite. Recheck those details at execution. If access changed or the audience is unknown, pause. Repeated execution of one approval yields one delivery. Future revisions, restores into shared folders and changes to colleagues’ access require their own approval. Credentials, identity and the approval protocol belong to their respective designs.

## Delivery sequence and acceptance

1. **Personal pilot.** A server folder, import and rescan, current and pinned links, versions, Trash and private restore. The Files view shows location, revision and recovery status. A single-site collection visibly reports “Only on this server.”
2. **Recovery across sites.** Add a second local server first, then Google Drive, OneDrive and SharePoint behind the same destination operations. Test each adapter with an interrupted upload, retry, read-back verification and a clean-server restore. Show a site as recoverable only after its complete snapshot verifies.
3. **Approved sharing and Echo.** Publish a pinned file through Hestia, index permitted references in Mnemo and open them from Echo. Verify that changing the destination audience invalidates the approval, and that a personal Echo checkout contains no Oater-only filenames.

**Release exercise.** Import a manual, rename it, approve revision 1 for delivery, then save revision 2 while a recovery site is offline. The recipient still has revision 1. The Files view identifies the missing backup. Reconnect, verify revision 2, take the primary offline and restore to a fresh server. Both links must resolve to the original bytes for their respective revisions, and the recipient must receive nothing during recovery.

Design context in the Atlas repo: [Mnemo image folder map](./Mnemo%20image%20-%20folder%20map.md) and [Atlas data and restore](./data.md).
