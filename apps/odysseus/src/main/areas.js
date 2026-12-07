'use strict';
// Fetches the brain's areas from Atlas (GET /api/brain/areas), which reads them from the vault's
// copy in the data repo. Never throws: offline or without a brain it answers null.

async function fetchAreas(baseUrl, { fetch = globalThis.fetch, timeout = 8000 } = {}) {
  if (!baseUrl) return null;
  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/brain/areas`, { signal: AbortSignal.timeout(timeout) });
    if (!res.ok) return null;
    const json = await res.json();
    return Array.isArray(json.areas) ? json.areas : null;
  } catch {
    return null;
  }
}

module.exports = { fetchAreas };
