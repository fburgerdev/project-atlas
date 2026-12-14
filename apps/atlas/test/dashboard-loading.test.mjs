import { dashboardTest } from './fixtures/dashboard.mjs';

async function exerciseLoading() {
  const nativeFetch = window.fetch.bind(window);
  const state = Promise.withResolvers();
  const locations = Promise.withResolvers();
  const data = Promise.withResolvers();
  window.fetch = url => {
    if (url === '/api/state') return state.promise;
    if (url === '/api/repo-locations') return locations.promise;
    if (url === '/api/data') return data.promise;
    return Promise.resolve(Response.json(url === '/api/leases' ? { repos: [] } : {}));
  };
  async function waitFor(check, description) {
    for (let i = 0; i < 200; i++) {
      if (check()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw Error(description);
  }
  let result = 'passed';
  try {
    await waitFor(() => location.hash === '#apps', 'Apps did not open on startup');
    for (const tab of ['apps', 'repos', 'devices', 'connections', 'registry', 'data']) {
      location.hash = tab;
      await waitFor(() => document.querySelector('nav [aria-current]')?.dataset.view === tab
        && document.querySelector('#view h1')?.textContent.toLowerCase() === tab
        && document.querySelectorAll('#view .loading-cards .ui-card').length > 1, tab + ' loading cards missing');
    }
    state.resolve(Response.json({ registry: { apps: [], connections: [], places: [] }, live: { devices: [] } }));
    await waitFor(() => document.querySelector('#view').textContent.includes('Every app'), 'Data header missing');
    if (!document.querySelector('.loading-cards')) throw Error('Data placeholders cleared early');
    data.resolve(Response.json({ apps: [] }));
    await waitFor(() => !document.querySelector('.loading-cards'), 'Data placeholders remained');
    location.hash = 'apps';
    await waitFor(() => document.querySelector('#view').textContent.includes('No apps yet.'), 'Missing empty inventory');
    if (document.querySelector('.loading-cards')) throw Error('Apps placeholders remained');
  } catch (error) { result = error.message; }
  await nativeFetch('/finished', { method: 'POST', body: result });
}

dashboardTest('Atlas selects Apps immediately and keeps each tab visible during loading', '', `(${exerciseLoading})();`);
