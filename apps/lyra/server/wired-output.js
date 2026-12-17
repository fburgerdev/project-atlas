import { readdir } from 'node:fs/promises';

// ALSA exposes playback PCMs by stable card ID and device number on Linux.
export async function checkWiredOutput({ MUSIC_ALSA_CARD: card, MUSIC_ALSA_DEVICE: device }, list = readdir) {
  if (!card && device == null) return;
  if (!/^[\w-]+$/.test(card ?? '') || (device != null && !/^\d+$/.test(device))) {
    throw new Error('Set MUSIC_ALSA_CARD to an ALSA card ID and MUSIC_ALSA_DEVICE to its playback device number.');
  }
  const entries = await list(`/proc/asound/${card}`).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  const available = device == null ? entries.some(name => /^pcm\d+p$/.test(name)) : entries.includes(`pcm${device}p`);
  if (!available) throw new Error(`Reconnect the wired audio output and check the ALSA playback device for card ${card}.`);
}
