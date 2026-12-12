// Classic script so apps can run the launch decision before their own modules.
(() => {
  const { pathname, search, hash } = location;
  const inspector = pathname === '/inspector' || pathname === '/inspector/';
  const current = inspector ? 'inspector' : 'app';
  const key = 'atlas.utility.view';
  const traversal = performance.getEntriesByType('navigation')[0]?.type === 'back_forward';
  try {
    if (pathname === '/' && !search && !hash && !traversal && localStorage.getItem(key) === 'inspector') {
      location.replace('/inspector');
      return;
    }
    localStorage.setItem(key, current);
  } catch { /* Navigation also works when the browser disables storage. */ }

  function mount() {
    if (document.querySelector('.utility-view-switch')) return;
    const nav = document.createElement('nav');
    nav.className = 'utility-view-switch';
    nav.setAttribute('aria-label', 'View');
    for (const [view, title, href] of [['app', 'App', '/?view=app'], ['inspector', 'Inspector', '/inspector']]) {
      const link = document.createElement('a');
      link.textContent = title;
      link.href = href;
      if (view === current) link.setAttribute('aria-current', 'page');
      nav.append(link);
    }
    const target = document.querySelector('[data-view-switch]:not(script)') || document.querySelector('main') || document.body;
    target.prepend(nav);
    const style = document.createElement('link');
    style.rel = 'stylesheet';
    style.href = '/packages/lib-ui/view-switch.css';
    document.head.append(style);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, {once:true});
  else mount();
  window.addEventListener('pageshow', event => {
    if (event.persisted) {
      try { localStorage.setItem(key, current); } catch { /* Storage is optional. */ }
    }
  });
})();
