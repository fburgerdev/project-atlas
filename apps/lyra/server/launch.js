import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

export function checkLaunch(data, env = process.env, supervised = process.connected) {
  const atlas = env.ATLAS_DATA || path.join(env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'atlas');
  const configFile = path.join(atlas, 'config.json');
  const config = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, 'utf8')) : {};
  const paired = ['director-paired', 'peer-paired', 'lyra-peer.json'].some(f => fs.existsSync(path.join(atlas, f))) ||
    config.lyraPeer || config.director?.peers?.length || Object.keys(config.handoverPeers || {}).length;
  if (!paired) return;
  if (fs.existsSync(path.join(atlas, 'timers.json.transfer-fences', 'lyra'))) throw new Error('Lyra launch fenced by transfer');
  if (!supervised || !data || path.resolve(data) !== path.resolve(atlas, 'data-project-atlas', 'apps', 'lyra') ||
      path.resolve(env.ATLAS_APP_DATA || '.') !== path.resolve(data))
    throw new Error('Paired Lyra requires its Atlas runner and private MUSIC_DATA');
  const device = config.director?.device ?? config.handoverDevice ?? os.hostname().toLowerCase().replace(/[^a-z0-9-]/g, '-');
  const grantFile = path.join(atlas, 'lyra-peer.json');
  const grant = fs.existsSync(grantFile) && JSON.parse(fs.readFileSync(grantFile, 'utf8'));
  if (!grant || grant.prepared !== true || grant.owner !== device || grant.device !== device ||
      !Number.isSafeInteger(grant.epoch) || grant.epoch < 1 || !Number.isSafeInteger(grant.revision) || grant.revision < 1)
    throw new Error('Local Lyra ownership grant required');
  return true;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) checkLaunch();
