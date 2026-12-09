# Edge PWA checks

Run `npm ci` in this directory with Microsoft Edge installed. Run the commands below from the repository root.

1. Copy the approved SVG from `packages/lib-ui/icons` to the app's `public/icon.svg`. Generate the two PNG files with `node scripts/pwa-tools/icons.mjs apps/dio/public`, substituting your app directory. Commit the generated icons alongside their source.
2. Link the app manifest in the home page and serve its named assets. Dio provides a complete example in `apps/dio/public/` and `apps/dio/server.mjs`.
3. Start the app and run `node scripts/pwa-tools/check.mjs http://localhost:4740/` with its URL. Pass multiple URLs to check several apps in one run.

The checker opens headless Edge in a temporary profile, checks the secure context, manifest, icon MIME types and PNG dimensions, and asks Edge for installability errors. A failed check exits with a nonzero status.
