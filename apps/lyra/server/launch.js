import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

export function checkLaunch(data, env = process.env, supervised = process.connected) {
  const atlas = env.ATLAS_DATA || path.join(env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'atlas');
  const paired = ['director-paired', 'peer-paired'].some(f => fs.existsSync(path.join(atlas, f)));
  if (!paired) return;
  if (!supervised || !data || path.resolve(data) !== path.resolve(atlas, 'paired-apps', 'lyra') ||
      path.resolve(env.ATLAS_APP_DATA || '.') !== path.resolve(data))
    throw new Error('Paired Lyra requires its Atlas runner and private MUSIC_DATA');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) checkLaunch();
