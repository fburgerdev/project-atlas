# Ktesios

The [vision](VISION.md) describes the intended file service. See [keeping useful files](../../docs/architecture/interactions.md#keeping-useful-files) for the current interfaces, decisions and verification. Today each catalogue manages one local folder.

## Storage and access

Start with `node server.mjs`, then open http://127.0.0.1:4780. Choose an existing private folder on this machine. Files stay on the selected disk. The server rescans every 30 seconds. By default `~/.local/share/ktesios` holds the private catalogue, revision contents and filing queue. Set `KTESIOS_DATA` to choose another directory outside Git and separate from the working folder. [Atlas instances](../atlas/server.mjs) set it per instance. [Handover](../atlas/transfer-contracts.mjs) moves the service only. Files and version history stay on their original disk.

Atlas app id `ktesios`, port 4780. The service binds to 127.0.0.1 and trusts processes on this personal machine. For another device, use private Tailscale Serve and set KTESIOS_OWNER_LOGIN in the Ktesios service environment to the owner's exact Tailscale login. Serve supplies the authenticated identity. Forwarded requests require a matching login for reads and writes. Keep the port accessible only through this private proxy and trusted local processes.

## Two ways files arrive from Hestia

- **Save an artifact.** [Hestia](../hestia/server/ktesios.js) sends the selected version to `POST /api/files?path=<URL-encoded relative path>` as `application/octet-stream` (up to 256 MiB). The response contains the file ID, path and revision. `GET /files/:id` reads the current file. `GET /files/:id/versions/:revision` reads the selected revision.
- **File an upload.** The [filing process](filing.mjs) checks Hestia attachment records via Echo. For selected uploads it retrieves the bytes privately, verifies the saved revision and records its location in Hestia before releasing the temporary source copy. Jobs persist under `KTESIOS_DATA/filing`.

Run `npm test` for the [store](test/store.test.mjs), [HTTP](test/server.test.mjs) and [filing](test/filing.test.mjs) tests.

## File proxies

Ktesios checks its generated `Files/` directory at startup and after each available storage scan. It compares paths and complete Markdown, repairs missing or modified notes and retires obsolete generated notes. Never store original documents in this generated directory. The private storage index, version blobs and per-file summary cache stay on the serving machine.

The director refreshes `apps/ktesios/Files/` from the active owner before an Echo build. Mnemo copies the approved Markdown to the same paths under `Files/`. The download field is a revision-pinned route relative to the owning Ktesios service. Existing filenames are retained where portable. Names that would collide or exceed the segment limit get a short digest. Filters exclude credentials and protected paths.

The basis field distinguishes a matching filing summary, topics from a local document parser, code symbols, structure, metadata and fallback descriptions. Python 3 enables local Office analysis. PDF analysis also requires pypdf on the Python path or under KTESIOS_DATA/tools/usr/lib/python3/dist-packages. The parser samples the first three PDF pages or up to six Office parts. Files over 64 MiB use metadata. Failed extraction retries after a day. There is no OCR, audio transcription or remote model call.
