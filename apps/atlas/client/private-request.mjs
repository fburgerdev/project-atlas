export function privateRequest(req, ownerLogin) {
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) return false;
  const host = new URL('http://' + req.headers.host).hostname;
  const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(host);
  const forwarded = Object.keys(req.headers).some(key =>
    key === 'forwarded' || key.startsWith('x-forwarded-') || key.startsWith('tailscale-'));
  if (localHost && !forwarded) return true;
  return (localHost || host.endsWith('.ts.net')) && !!ownerLogin && req.headers['tailscale-user-login'] === ownerLogin;
}
