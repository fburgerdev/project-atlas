# Personal Gmail on one Atlas device

Atlas brokers Google API calls for Hermes inbox sync and for Hestia mail reads served by Hermes. Call the local Atlas HTTP server at `http://127.0.0.1:4700` (or its configured port). This contract applies once each service uses the broker for every managed Gmail operation.

## Activation and migration

1. Start the updated Atlas service on the device. It reads the same Google handover as atlas-connect, preferring `google.json` then the first available `index.json` entry for `google`, in `~/.config/atlas/connections` or `ATLAS_CONNECTIONS_DIR`. The current personal connection is the only one exposed.
2. On the first startup, Atlas snapshots the current handover. If present, its two existing workloads receive grants. This needs neither a token refresh nor a browser sign-in. If the device has only the old Dot/Hestia login, use Atlas Connections' existing Google import from Dot and hand the connection to this device. A stored Atlas connection needs only the handover. New Google authorization, when actually needed, uses the existing Atlas Google sign-in.
3. After the snapshot, a newly handed or replaced credential starts with both grants off. Enable the intended actions in Atlas. A Google account change in the central store takes effect on this device when the replacement is handed over. Taking the device file back removes the account from the API immediately.
4. Start the integrated Hermes and Hestia services as the same user. Each reads only its own service key on the server side. Keys are generated automatically in `~/.config/atlas/gmail-access/{hermes,hestia}.key` (`ATLAS_GMAIL_ACCESS_DIR` overrides the parent directory for all three services). Trim the file contents. Keeping keys, handovers and grants outside the checkout, data home, mirrors and logs is part of deployment. Use a user-private directory with owner-only permissions (on Windows, the user profile ACL). For key rotation stop Atlas, delete the affected key, restart Atlas and reload the key in that service. Keep `grants.json` through upgrades and rotation.

## API

All responses are JSON with `Cache-Control: no-store`. Use a loopback Host of `127.0.0.1:<port>` or `localhost:<port>`. POST requires `Content-Type: application/json`.

| Request | Input and result |
| --- | --- |
| GET /api/gmail-access | Returns `{"accounts":[{"account":"<opaque ID>","connection":"google","email":"…","grants":[{"app":"hermes","action":"inbox-sync","allowed":true},{"app":"hestia","action":"read","allowed":true}]}]}`. The list is empty without a handover. An older handover may have an empty email. |
| POST /api/gmail-access/grant | Atlas UI sends `{"account":"<id>","app":"hestia","action":"read","allowed":false}` or the Hermes pair above. Same-origin browser POST, with matching Origin and without an Authorization header. Returns updated account list. A stale account returns 409. |
| POST /api/gmail-access/check | Server-to-server. Body `{"account":"<id>","action":"read"}` or action `inbox-sync`. Returns `{"allowed":true}` on success. Use before serving locally cached or derived mail as well. |
| POST /api/gmail-access/request | Server-to-server. Same account and action, plus `path`, optional `method` (default GET), and `body` only for mark-read. Returns Google's Gmail JSON. Authorization is checked on every call, after token refresh and before returning data. |

For Hermes internal sync, send `Authorization: Bearer <hermes.key>` to Atlas. For Hestia reads, Hestia sends `Authorization: Bearer <hestia.key>` **to the local Hermes backend** together with the intended account. Hermes copies that authorization header into `X-Atlas-Delegate` while supplying its own Authorization header to Atlas and setting action `read`. Both keys and both active grants are required. The sync action rejects a delegate header. Hermes must assign actions from its server-side route, require delegation on Hestia endpoints, and never retry denied requests as sync. Hestia and Hermes must keep credentials out of redirects, HTTP diagnostics, browser code, response payloads and tool arguments.

The broker accepts relative Gmail API paths under `/gmail/v1/users/me`. For example, send `"path":"/messages?q=in%3Ainbox"`. Both actions allow GET of message lists, individual messages, message attachments and individual threads. Accepted query keys are `q`, `maxResults`, `pageToken`, `format` and repeated `metadataHeaders`. Only sync can POST to `/messages/<id>/modify` with exactly `{"removeLabelIds":["UNREAD"]}`, or POST to `/messages/<id>/trash` without a body. This covers the existing code-mail workflow. Google tokens stay in Atlas. A missing grant, wrong key, stale account or disallowed operation returns 403. Local state failures return 503. Google API failures return Google's HTTP status with a generic error.

Pin each job, request and stored message to the opaque account ID. It binds the connection ID, OAuth client, refresh credential and email. Changing any of these requires explicit grants for the replacement. Returning to the exact same handover restores its last saved grants, including denials. Never relabel old cached mail with the newly discovered account. Revocation prevents new broker calls and withholds a response if the grant changed during the call. Google may already have applied an in-flight mark-read or trash.

## Boundary

The separate keys authenticate cooperating local services. A browser page receives no service or Google credential. Revoking Hestia leaves Hermes sync running. Revoking Hermes denies both its Google calls and reads delegated through it. The original Google scopes for user-click send, draft, archive and calendar stay intact. These legacy operations use their existing authorization.

One OS user controls the Atlas UI, grant files, app keys and underlying handover. A process with that user's filesystem access can read another app's key or the raw Google credential, or change local grants. This is application-level enforcement for the integrated services. Operating-system isolation would require separate service principals and restricted access to the raw handover. Previously downloaded mail and legacy direct clients are outside the broker's revocation boundary.
