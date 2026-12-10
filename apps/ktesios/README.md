# Ktesios

Start with `node server.mjs`, then open http://127.0.0.1:4780. Choose an existing private folder on this machine. Files stay on the selected disk. The server rescans every 30 seconds. State lives under ~/.local/share/ktesios by default. KTESIOS_DATA can point to another private directory outside git. Atlas's synchronized app data folder is deliberately unused.

Atlas app id `ktesios`, port 4780. Use loopback or Atlas's private Tailscale Serve route with identity headers. Tailnet ACLs must limit access to the intended user and devices. Do not publish through Funnel. Hestia sends raw bytes (up to 256 MiB per request) with Content-Type application/octet-stream to POST /api/files?path=<URL-encoded relative path>. A successful response contains id, path and revision. GET /files/:id downloads the current file, GET /files/:id/versions/:revision downloads that revision. Browser mutations require same-origin JSON or octet-stream requests.
