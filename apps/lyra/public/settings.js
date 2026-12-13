// Settings: Spotify, the daily Discovery playlist, mood, artists, and what ran lately.
import { $, esc, icon, api, toast, getStatus, prefs, savePrefs } from './util.js';

import { androidPhone } from './output.js';
import { availablePhones, rememberPhone, savedPhone } from './player.js';

async function phonePicker(panel) {
  const saved = savedPhone();
  panel.innerHTML = `<p class="small">Spotify app · ${esc(saved?.name || 'Automatic')}</p>
    <p class="small muted">Open Spotify on this phone to make it visible, then refresh. Lyra uses the browser when the phone is unavailable.</p>
    <div class="btns"><button class="btn">Refresh phones</button></div>`;
  const buttons = panel.querySelector('.btns');
  buttons.firstChild.onclick = () => phonePicker(panel);
  function option(label, device) {
    const button = document.createElement('button');
    button.className = 'btn';
    button.textContent = label;
    button.onclick = () => {
      rememberPhone(device);
      toast('Saved for the next play on this device');
      phonePicker(panel);
    };
    buttons.append(button);
  }
  if (saved) option('Forget phone', null);
  try {
    const list = await availablePhones();
    for (const d of list) {
      if (d.id !== saved?.id) option('Use ' + d.name, d);
    }
    if (!list.length || (saved && !list.some(d => d.id === saved.id))) {
      buttons.after('Phone unavailable · browser fallback');
    }
  } catch { buttons.after('Could not check Spotify devices.'); }
}

const head = '<div class="topbar"><button class="back" data-act="settings-back" aria-label="Back">' + icon('back') + '</button><h2>Settings</h2><img src="/icon.svg" alt="" style="width:32px;height:32px;border-radius:9px"></div>';

function runLine(r) {
  const s = r.summary, when = new Date(r.at).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
  if (r.kind === 'daily') { const f = s.feedback || {}; return `${when}: ${s.songs} songs · ${f.like || 0} saved, ${f.played || 0} played, ${f.removed || 0} deleted${s.claude ? ` · AI +${s.claude.length}` : ''}`; }
  if (r.kind === 'claude') return `${when}: ${s.provider === 'codex' ? 'ChatGPT' : 'Claude'} added ${esc((s.added || []).join(', ') || 'nobody')}`;
  if (r.kind === 'error') return `<span class="err">${when}: ${esc(s.error)}</span>`;
  return `${when}: ${esc(r.kind)}`;
}

export async function render() {
  const s = await getStatus(true).catch(e => ({ error: e.message }));
  const el = $('screen-settings');
  if (s.error) { el.innerHTML = `${head}<div class="page"><p class="err">${esc(s.error)}</p></div>`; return; }
  const sp = s.spotify;
  el.innerHTML = `${head}<div class="page">
    <div class="panel"><h4>Spotify</h4>
      <p class="small muted">${sp.connected ? `Connected as ${esc(sp.user?.name || '…')}.` : 'Not connected.'}${sp.missingScopes?.length ? ' Needs a new permission.' : ''}</p>
      ${sp.connected ? '' : `<p class="small muted">Create an app at <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener">developer.spotify.com/dashboard</a> with the redirect URI <code>${esc(sp.redirectUri)}</code> (Web API), and paste its Client ID:</p>
        <input id="st-client" placeholder="Client ID" value="${esc(sp.clientId || '')}" autocomplete="off"><div class="btns"><button class="btn" id="st-save-client">Save</button></div>`}
      ${sp.clientId ? `<div class="btns"><a class="btn${sp.missingScopes?.length || !sp.connected ? ' primary' : ''}" href="/api/spotify/login">${sp.connected ? 'Reconnect Spotify' : 'Connect Spotify'}</a></div>` : ''}
    </div>
    <div class="panel"><h4>Daily Discovery</h4>
      <div class="toggle"><span class="small">A new Discovery playlist every morning at 6${s.lastPlaylistOn ? ` · last ${esc(s.lastPlaylistOn)}` : ''}</span><button class="switch${s.paused ? '' : ' on'}" id="st-daily" aria-label="Daily playlist on or off"></button></div>
      <div class="btns"><button class="btn" id="st-redo"${s.running ? ' disabled' : ''}>${s.running ? 'Making one…' : 'Make a new one now'}</button>${sp.playlistUrl ? `<a class="btn" href="${esc(sp.playlistUrl)}" target="_blank" rel="noopener">Open in Spotify</a>` : ''}</div>
    </div>
    <div class="panel"><h4>Player</h4>
      ${sp.connected && androidPhone() ? '<div id="st-phone"></div>' : ''}
      <div class="toggle"><span class="small">Shuffle button</span><button class="switch${prefs().shuffleButton ? ' on' : ''}" id="st-shuffle" aria-label="Shuffle button on or off"></button></div>
      <p class="small muted" style="margin:8px 0 0">Which lists show on the Music screen: tap the pencil there.</p></div>
    <div class="panel"><h4>Mood</h4><p class="small muted">The next artist suggestions use this mood.</p>
      <input id="st-mood" placeholder="e.g. calm for studying" value="${esc(s.mood || '')}"><div class="btns"><button class="btn" id="st-save-mood">Save</button></div></div>
    <div class="panel"><h4>Your artists</h4><p class="small muted">${esc(s.seeds.join(', ') || 'None yet.')}</p>
      <input id="st-more" placeholder="Add artists, separated by commas"><div class="btns"><button class="btn" id="st-add">Add</button></div></div>
    <div class="panel"><h4>Lately</h4><p class="small muted">Swipes: ${s.swipes.right} right, ${s.swipes.left} left · ${s.claude.provider === 'codex' ? 'ChatGPT' : 'Claude'} ${s.claude.enabled ? 'on' : 'off'}</p>
      <ol class="runs">${s.runs.map(r => `<li>${runLine(r)}</li>`).join('') || '<li>Nothing yet.</li>'}</ol></div>
  </div>`;
  if ($('st-phone')) phonePicker($('st-phone'));
  const on = (id, fn) => { const b = $(id); if (b) b.onclick = fn; };
  on('st-save-client', async () => { await api('/api/spotify/client', { clientId: $('st-client').value }); render(); });
  on('st-daily', async () => { await api('/api/pause', { paused: !s.paused }); toast(s.paused ? 'Daily playlist on' : 'Daily playlist paused'); render(); });
  on('st-redo', async () => { if (!confirm('Replace today\'s Discovery playlist with a new one?')) return; await fetch('/api/daily?force=1', { method: 'POST' }); toast('Making a new playlist…'); setTimeout(render, 800); });
  on('st-shuffle', async () => { await savePrefs({ shuffleButton: !prefs().shuffleButton }); render(); });
  on('st-save-mood', async () => { await api('/api/mood', { mood: $('st-mood').value }); toast('Saved'); });
  on('st-add', async () => { const r = await api('/api/seeds', { artists: $('st-more').value.split(/[,\n]/) }); toast(`Added ${r.added.length}`); render(); });
  if (s.running) setTimeout(render, 5000);
}