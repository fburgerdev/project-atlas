// The Pi as a speaker: Spotify Connect (raspotify, "Florians Pi") plays through a Bluetooth
// speaker. Before Lyra moves playback to the Pi it makes sure that speaker is connected, since
// without it the Pi takes the song and then fails ("Audio Sink Error").
// MUSIC_PI_DEVICE: the Pi's name in Spotify. MUSIC_BT_SPEAKER: the speaker's address; if
// unset, the first paired Bluetooth device. Off the Pi (no bluetoothctl) this does nothing.
import { execFile } from 'node:child_process';

export const deviceName = () => process.env.MUSIC_PI_DEVICE || 'Florians Pi';

const bt = (args, ms = 5000) => new Promise(res => {
  execFile('bluetoothctl', args, { timeout: ms }, (err, stdout) => res({ ok: !err, out: String(stdout || '') }));
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

export function parseDevices(out) {
  return [...String(out).matchAll(/Device ((?:[0-9A-F]{2}:){5}[0-9A-F]{2}) (.+)/gi)].map(m => ({ mac: m[1], name: m[2].trim() }));
}

async function speaker() {
  const env = process.env.MUSIC_BT_SPEAKER;
  if (env) return { mac: env, name: env };
  let r = await bt(['devices', 'Paired']);
  let list = parseDevices(r.out);
  if (!list.length) { r = await bt(['devices']); list = parseDevices(r.out); }
  return list[0] || null;
}
const isConnected = async mac => /Connected:\s*yes/i.test((await bt(['info', mac])).out);

// { ok, speaker }: ok when the speaker is connected (or there is none to connect).
export async function ensureSpeaker({ waitMs = 14000 } = {}) {
  const s = await speaker();
  if (!s) return { ok: true, speaker: null };
  if (await isConnected(s.mac)) return { ok: true, speaker: s.name };
  const t0 = Date.now();
  const connecting = bt(['connect', s.mac], waitMs);
  try {
    while (Date.now() - t0 < waitMs) {
      await sleep(1500);
      if (await isConnected(s.mac)) { await sleep(800); return { ok: true, speaker: s.name }; }
    }
    return { ok: false, speaker: s.name };
  } finally { await connecting; }
}
