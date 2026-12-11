export function mountFrame({app, refresh, settings}) {
  const logo = document.querySelector('#frame-logo');
  const nav = document.querySelector('#frame-nav');
  const reload = document.querySelector('#frame-refresh');
  const phone = matchMedia('(max-width: 700px)');
  const key = app + ':navigation-pinned';
  let pinned = true;
  try { pinned = localStorage.getItem(key) !== 'false'; } catch {}
  let open = false;
  const shield = document.createElement('div');
  shield.className = 'frame-shield';
  document.body.append(shield);
  const status = document.createElement('span');
  status.className = 'frame-status';
  status.setAttribute('role','status');
  reload.before(status);
  const edge = document.createElement('button');
  edge.className = 'frame-edge';
  edge.setAttribute('aria-label', 'Open navigation');
  edge.setAttribute('aria-controls', nav.id);
  nav.before(edge);
  function reveal() {
    open = true;
    draw();
  }
  edge.onpointerenter = reveal;
  edge.onclick = () => {
    reveal();
    nav.querySelector('a[href],button')?.focus();
  };
  function draw() {
    edge.hidden = phone.matches || pinned;
    edge.setAttribute('aria-expanded', String(open));
    const visible = open || (!phone.matches && pinned);
    document.body.classList.toggle('frame-expanded', visible);
    logo.setAttribute('aria-expanded', String(visible));
    logo.setAttribute('aria-label', phone.matches ? (visible ? 'Close navigation' : 'Open navigation') : (pinned ? 'Auto-hide navigation' : 'Pin navigation'));
    nav.inert = !visible;
    shield.hidden = !(open && phone.matches);
  }
  function close(focus) {
    if (focus) logo.focus();
    open = false;
    draw();
  }
  logo.setAttribute('aria-controls', nav.id);
  logo.onclick = () => {
    if (phone.matches) open = !open;
    else {
      pinned = !pinned;
      open = false;
      try { localStorage.setItem(key, String(pinned)); } catch {}
    }
    draw();
  };
  document.addEventListener('pointermove', e => {
    if (phone.matches || pinned) return;
    const bounds = nav.getBoundingClientRect();
    // Keep the reveal open while the pointer crosses the panel's destination
    // and its animated leading edge is still catching up.
    if (open && e.clientX < bounds.width && e.clientY >= bounds.top) return;
    else if (!nav.contains(e.target) && !nav.contains(document.activeElement)) open = false;
    draw();
  });
  document.documentElement.addEventListener('pointerleave', () => {
    if (!phone.matches && !pinned && !nav.contains(document.activeElement)) close(false);
  });
  nav.addEventListener('focusout', () => queueMicrotask(() => {
    if (!phone.matches && !nav.matches(':hover,:focus-within')) close(false);
  }));
  shield.onclick = e => { e.stopPropagation(); close(true); };
  document.addEventListener('click', e => {
    if (phone.matches && open && !logo.contains(e.target) && !nav.contains(e.target)) {
      e.preventDefault(); e.stopImmediatePropagation(); close(true);
    }
  }, true);
  nav.addEventListener('click', e => {
    if (phone.matches && e.target.closest('button,a')) close(true);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && open) { e.preventDefault(); close(true); }
  });
  phone.addEventListener('change', () => close(nav.contains(document.activeElement)));
  reload.onclick = async () => {
    if (reload.getAttribute('aria-busy') === 'true') return;
    reload.setAttribute('aria-busy','true');
    status.textContent = 'Updating info…';
    try { await refresh(); status.textContent = 'Info updated'; }
    catch (error) { status.textContent = String(error.message || error); }
    finally { reload.removeAttribute('aria-busy'); }
  };
  document.querySelector('#frame-settings').onclick = settings;
  draw();
}
