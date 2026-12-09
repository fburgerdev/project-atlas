import { readFileSync } from 'node:fs';

// Explicit routes keep the rest of the app directory private.
export function pwaAssets(publicDir) {
  return [
    ['manifest.webmanifest', 'application/manifest+json'],
    ['icon-192.png', 'image/png'],
    ['icon-512.png', 'image/png'],
  ].map(([file, type]) => ['/' + file, [type, readFileSync(new URL(file, publicDir))]]);
}
