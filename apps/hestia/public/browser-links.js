// The laptop keeps its Odysseus connection even while Hestia hands work to the Pi.
// A phone opening Hestia remotely uses the browser on that phone.
export function browserLinks({ page, openHome, openNative, onError }) {
  const local = ['localhost', '127.0.0.1'].includes(page.hostname);
  const open = local ? openHome : openNative;
  function click(event) {
    if (!local || event.defaultPrevented || event.button > 1) return;
    const anchor = event.target.closest?.('a[href]');
    if (!anchor || anchor.hasAttribute('download')) return;
    const url = new URL(anchor.getAttribute('href'), page.href);
    if (url.origin === page.origin || !['https:', 'http:'].includes(url.protocol)) return;
    event.preventDefault();
    open(url.href).catch(onError);
  }
  return { open, click };
}
