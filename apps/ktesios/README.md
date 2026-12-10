# Ktesios

Start with `node server.mjs`, then open http://127.0.0.1:4780. Choose an existing private folder on this machine. Files stay on the selected disk. The server rescans every 30 seconds. State lives under ~/.local/share/ktesios by default. KTESIOS_DATA can point to another private directory outside git. Atlas's synchronized app data folder is deliberately unused.

Atlas app id `ktesios`, port 4780. The service binds to 127.0.0.1 and trusts processes on this personal machine. For another device, use private Tailscale Serve and set KTESIOS_OWNER_LOGIN in the Ktesios service environment to the owner's exact Tailscale login. Serve supplies the authenticated identity. Forwarded requests require a matching login for reads and writes. Keep the port accessible only through this private proxy and trusted local processes.

Hestia sends raw bytes (up to 256 MiB per request) with Content-Type application/octet-stream to POST /api/files?path=<URL-encoded relative path>. A successful response contains id, path and revision. GET /files/:id downloads the current file, GET /files/:id/versions/:revision downloads that revision. Browser mutations require same-origin JSON or octet-stream requests.
