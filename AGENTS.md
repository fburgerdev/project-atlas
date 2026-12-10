# Creating an Atlas web app

- Put the app in `apps/<slug>/`. Include an `atlas.json` with `atlas: 1`, its display name, description in `about`, a unique port, a health route and a working `local.start` command. Follow a sibling app for Linux deployment.
- Make the served page installable in Edge. Link its web app manifest from the page. Serve the manifest as `application/manifest+json`, with a name, standalone display, a start URL inside the app's scope, and real 192×192 and 512×512 PNG icons served as `image/png`.
- Start the app on localhost or HTTPS. Check the manifest and both icons at their served URLs, including their MIME types and decoded dimensions. Check installability in Edge DevTools (or Chromium's headless installability check) and open the standalone start URL directly.
- Atlas discovers `apps/*/atlas.json` in the local project checkout and adds missing entries to Apps. Verify with a populated test registry that predates the app. Refresh Apps, check the local install plan, and confirm the app appears once with no installs. Leave installation to the user.
