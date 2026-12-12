// A separate age envelope, never part of a conversation snapshot or Git.
// The sender initiates delivery for the current handover. There is no API
// that lets a peer request a copy of this device's Google credentials.
import fs from 'node:fs/promises';
import path from 'node:path';

async function read(dir,name) {
  const file = path.join(dir,name);
  const info = await fs.lstat(file).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!info) return null;
  if (!info.isFile() || info.nlink !== 1 || info.size > 1024*1024) throw Error('Unsafe Hestia settings');
  return JSON.parse(await fs.readFile(file,'utf8'));
}

function select(token,client) {
  const {clientId,clientSecret} = client || {};
  const {refresh_token,scope='',email=''} = token || {};
  if (![clientId,clientSecret,refresh_token].every(v => typeof v === 'string' && v && v.length <= 8192) ||
      typeof scope !== 'string' || typeof email !== 'string') return null;
  return {atlasClient:{clientId,clientSecret},refresh_token,scope,email};
}

export async function sealGoogle(dir,record,secrets) {
  const token = await read(dir,'google-token.json');
  if (!token?.refresh_token) return null;
  const google = select(token,token.atlasClient || (await read(dir,'config.json'))?.google);
  if (!google) return null;
  return secrets.encrypt({purpose:'hestia-google-v1',id:record.id,from:record.from,to:record.to,google});
}

export async function acceptGoogle(dir,record,encrypted,secrets) {
  if (typeof encrypted !== 'string' || encrypted.length > 65536) throw Error('Invalid Google delivery');
  const data = await secrets.decrypt(encrypted);
  const google = select(data.google,data.google?.atlasClient);
  if (!google || data.purpose !== 'hestia-google-v1' || data.id !== record.id ||
      data.from !== record.from || data.to !== record.to) throw Error('Wrong Google delivery');
  if (!(await fs.lstat(dir)).isDirectory()) throw Error('Unsafe Hestia profile');
  const local = (await read(dir,'config.json'))?.google;
  if ((local?.clientId || local?.clientSecret) && (local.clientId !== google.atlasClient.clientId ||
      local.clientSecret !== google.atlasClient.clientSecret)) return 'different-client';
  // Save just the refresh grant in Hestia's existing private token file.
  // Never replace a local account, even if a sign-in raced delivery.
  try {
    await fs.writeFile(path.join(dir,'google-token.json'),JSON.stringify(google),{flag:'wx',mode:0o600,flush:true});
    return 'connected';
  } catch (error) {
    if (error.code === 'EEXIST') return 'existing';
    throw error;
  }
}
