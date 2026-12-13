// A preference records a role. Spotify device IDs are resolved for each request.
export function preferredOutput(store) {
  const saved = store.get('echo.out');
  if (saved === 'host' || saved === 'local') return saved;
  const legacy = store.get('echo.device');
  const role = saved === 'pi' || (!saved && legacy && legacy !== 'local') ? 'host' : 'local';
  store.set('echo.out', role);
  return role;
}

export async function resolveHost(host, devices, prepare) {
  if (!host?.receiver) throw new Error('Refresh Lyra to find its playback host.');
  const matches = (await devices()).filter(d => d.name === host.receiver);
  if (matches.length > 1) throw new Error(`Rename the duplicate Spotify receivers called ${host.receiver} and try again.`);
  const receiver = matches[0];
  if (!receiver?.id || receiver.is_restricted)
    throw new Error(`Check that ${host.receiver} is running and available in Spotify Connect on the same account.`);
  await prepare(host);
  return receiver.id;
}

export async function switchOutput(role, resolve, transfer, store) {
  const id = await resolve(role);
  await transfer(id);
  store.set('echo.out', role);
  return id;
}

export function androidPhone() {
  return /Android/i.test(navigator.userAgent) && (navigator.userAgentData?.mobile || /Mobile/i.test(navigator.userAgent));
}

export function phones(devices, browserId, receiver) {
  return devices.filter(d => d.type?.toLowerCase() === 'smartphone' && d.id && d.id !== browserId &&
    d.name && d.name !== receiver && d.name !== 'Lyra' && !d.is_restricted && !d.is_private_session);
}

// Connect doesn't expose a link between a browser and the phone running it.
// Once paired, never substitute another phone when the saved one goes offline.
export function matchPhone(list, saved) {
  if (!saved) return list.length === 1 ? list[0] : null;
  return list.find(d => d.id === saved.id) || null;
}
