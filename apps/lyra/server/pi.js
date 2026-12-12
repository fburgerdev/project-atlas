import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

export function playbackHost(hostname = os.hostname(), env = process.env) {
  const id = hostname.toLowerCase();
  const label = env.MUSIC_HOST_LABEL?.trim() || (id.split('.')[0] === 'hub' ? 'Hub' : hostname);
  return { id, label, receiver: env.MUSIC_CONNECT_RECEIVER?.trim() || label };
}

// Run only in response to an explicit playback request.
export async function prepareOutput(env = process.env, command = run) {
  const speaker = env.MUSIC_BT_SPEAKER;
  if (speaker) {
    if (!/^(?:[\da-f]{2}:){5}[\da-f]{2}$/i.test(speaker)) throw new Error('Set MUSIC_BT_SPEAKER to the paired speaker address.');
    const bt = args => command('bluetoothctl', args, { timeout: 14000 });
    const connected = async () => /Connected:\s*yes/i.test((await bt(['info', speaker])).stdout);
    try {
      if (!await connected()) await bt(['connect', speaker]);
      if (!await connected()) throw new Error();
    } catch { throw new Error('Turn on the paired speaker, check bluetoothctl on the Lyra host and try again.'); }
  }
  if (env.MUSIC_ALSA_CARD) {
    let cards = '';
    try { cards = (await command('aplay', ['-l'], { timeout: 5000, env: { ...process.env, LC_ALL: 'C' } })).stdout; } catch {}
    if (![...cards.matchAll(/^card \d+: (\S+) /gm)].some(m => m[1] === env.MUSIC_ALSA_CARD))
      throw new Error('Reconnect the host audio output and check MUSIC_ALSA_CARD with aplay -l.');
  }
}
