// Static sample data for the mock. Nothing here talks to a real device, service or secret.
// Apps declare capabilities, not providers: "llm" can be met by Claude or ChatGPT.

window.ATLAS_DATA = {
  capabilities: {
    llm:     'Language model',
    google:  'Mail and calendar',
    music:   'Music streaming',
    network: 'Private network',
    git:     'Code and data repos',
  },

  connections: [
    { id: 'claude',    name: 'Claude',    provides: 'llm',     status: 'connected', detail: 'API key in secrets' },
    { id: 'chatgpt',   name: 'ChatGPT',   provides: 'llm',     status: 'connected', detail: 'Through Codex' },
    { id: 'google',    name: 'Google',    provides: 'google',  status: 'connected', detail: 'Gmail and Calendar' },
    { id: 'spotify',   name: 'Spotify',   provides: 'music',   status: 'expired',   detail: 'Token expired, sign in again' },
    { id: 'tailscale', name: 'Tailscale', provides: 'network', status: 'connected', detail: 'tail6ecf60.ts.net' },
    { id: 'github',    name: 'GitHub',    provides: 'git',     status: 'connected', detail: 'fburgerdev, TheOater' },
  ],

  devices: [
    { id: 'laptop', name: 'Laptop',       kind: 'Windows 11',       address: 'laptop.tail6ecf60.ts.net', status: 'online' },
    { id: 'pi',     name: 'Raspberry Pi', kind: 'Raspberry Pi OS',  address: 'pi.tail6ecf60.ts.net',     status: 'online' },
    { id: 'server', name: 'Server',       kind: 'Linux (sample)',   address: 'not set up yet',           status: 'planned' },
    { id: 'phone',  name: 'Phone',        kind: 'Android (sample)', address: 'phone.tail6ecf60.ts.net',  status: 'offline' },
  ],

  apps: [
    { id: 'dot',      name: 'Dot',       about: 'Threads, inbox and the brain', repo: 'fburgerdev/app-dot',
      requires: ['llm', 'git'], optional: ['google', 'network'], devices: ['laptop', 'pi'] },
    { id: 'echo',     name: 'Echo',      about: 'Music',                         repo: 'fburgerdev/app-echo',
      requires: ['music'], optional: ['llm'], devices: ['laptop', 'phone'] },
    { id: 'videokit', name: 'Video Kit', about: 'Scripts, cuts and renders',     repo: 'fburgerdev/app-ytvideo-kit',
      requires: ['git'], optional: ['llm'], devices: ['laptop'] },
    { id: 'piano',    name: 'Piano',     about: 'Practice and pieces',           repo: 'fburgerdev/app-piano',
      requires: [], optional: [], devices: ['laptop'] },
    { id: 'games',    name: 'Games',     about: 'Game Cruise and others',        repo: 'fburgerdev/game-cruise',
      requires: [], optional: ['llm'], devices: [] },
  ],

  // Every place that is the ground truth for something.
  registry: [
    { name: 'fburgerdev/brain',       kind: 'repo',    where: 'GitHub',           truth: 'The brain: Core, threads, files' },
    { name: 'fburgerdev/app-dot',     kind: 'repo',    where: 'GitHub',           truth: 'Dot\'s code' },
    { name: 'fburgerdev/app-ai-data', kind: 'repo',    where: 'GitHub',           truth: 'Dot\'s app data' },
    { name: 'fburgerdev/lib-ui',      kind: 'repo',    where: 'GitHub',           truth: 'The shared look of all apps' },
    { name: 'TheOater/brain-company', kind: 'repo',    where: 'GitHub',           truth: 'The Oater\'s company brain' },
    { name: 'Gmail',                  kind: 'service', where: 'Google',           truth: 'Mail, sent and received' },
    { name: 'Google Calendar',        kind: 'service', where: 'Google',           truth: 'Dates and events' },
    { name: 'Spotify',                kind: 'service', where: 'Spotify',          truth: 'Music library and playlists' },
    { name: 'pi.tail6ecf60.ts.net',   kind: 'device',  where: 'Tailscale',        truth: 'Running apps, Dot\'s live data' },
    { name: 'Secrets (age)',          kind: 'store',   where: 'brain, encrypted', truth: 'Keys, IDs and codes' },
  ],
};
