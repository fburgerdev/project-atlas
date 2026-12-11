// Start headless Edge with --enable-devtools-pwa-handler, a disposable profile and a
// loopback debugging port. Set EDGE_CDP to that endpoint before running installable-apps.mjs.
export async function checkEdge(base, manifest) {
  const endpoint = process.env.EDGE_CDP;
  const tab = await fetch(new URL('/json/new?about:blank', endpoint), { method: 'PUT' });
  const { webSocketDebuggerUrl, id: tabId } = await tab.json();
  const socket = new WebSocket(webSocketDebuggerUrl);
  let serial = 0;
  const pending = new Map();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    pending.get(message.id)?.(message);
  };
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  function command(method, params) {
    const id = ++serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(method + ' timed out')), 15000);
      pending.set(id, response => {
        clearTimeout(timer);
        pending.delete(id);
        if (response.error) reject(new Error(method + ': ' + response.error.message));
        else resolve(response.result);
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  const manifestId = new URL(manifest.id, base).href;
  try {
    await command('Network.enable', {});
    await command('Network.setBlockedURLs', { urls: ['https://*'] });
    await command('Page.navigate', { url: base.href });
    await command('Runtime.evaluate', {
      expression: "document.readyState === 'loading' ? new Promise(r => document.addEventListener('DOMContentLoaded', r, {once:true})) : true",
      awaitPromise: true,
    });
    const installedManifest = await command('Page.getAppManifest', {});
    if (installedManifest.errors.length || JSON.parse(installedManifest.data).name !== manifest.name)
      throw new Error('Edge could not read the expected manifest');
    const { installabilityErrors } = await command('Page.getInstallabilityErrors', {});
    if (installabilityErrors.length) throw new Error(JSON.stringify(installabilityErrors));
    if (process.env.EDGE_INSTALL !== '1') return;
    await command('PWA.install', { manifestId, installUrlOrBundleUrl: base.href });
    try {
      for (let launch = 0; launch < 2; launch++) {
        const { targetId } = await command('PWA.launch', { manifestId });
        const { targetInfo } = await command('Target.getTargetInfo', { targetId });
        if (targetInfo.url !== base.href) throw new Error('Unexpected launch URL ' + targetInfo.url);
        await command('Target.closeTarget', { targetId });
      }
    } finally {
      await command('PWA.uninstall', { manifestId });
    }
  } finally {
    socket.close();
    await fetch(new URL('/json/close/' + tabId, endpoint));
  }
}
