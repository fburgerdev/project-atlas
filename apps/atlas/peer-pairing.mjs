import { createHash, createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function pairCredential(here,local,peer,remote) {
  if (here === peer || ![local,remote].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)))
    throw new Error('Invalid reciprocal credential exchange');
  const entries = here < peer ? [[here,local],[peer,remote]] : [[peer,remote],[here,local]];
  return createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}

export function routeProof(token,source,target,nonce) {
  return createHmac('sha256',token).update(JSON.stringify(['atlas-hub-proof-v1',source,target,nonce])).digest('hex');
}

export function privatePairing(data) {
  const dir = path.join(data, 'peer-credentials');
  fs.mkdirSync(dir, {recursive:true, mode:0o700});
  function file(id, suffix) {
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,80}$/.test(id) || id in Object.prototype)
      throw new Error('Invalid peer device');
    return path.join(dir,id + suffix);
  }
  function createOnce(dest, value) {
    const tmp = dest + '.' + randomBytes(12).toString('hex');
    fs.writeFileSync(tmp, value, {flag:'wx', mode:0o600, flush:true});
    try { fs.linkSync(tmp,dest); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    finally { fs.unlinkSync(tmp); }
    return fs.readFileSync(dest,'utf8');
  }
  return {
    devices() {
      return fs.readdirSync(dir).filter(name => /^[a-z0-9][a-z0-9-]{0,80}\.json$/.test(name))
        .map(name => name.slice(0,-5));
    },
    token(id) { return createOnce(file(id,'.pending'),randomBytes(32).toString('hex')); },
    read(id) {
      try { return JSON.parse(fs.readFileSync(file(id,'.json'),'utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    },
    pair(id,url,token,verifiedRouteChange = false) {
      if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid peer credential');
      const record = JSON.stringify({url,token});
      const dest = file(id,'.json');
      const existing = createOnce(dest,record);
      if (existing === record) return;
      if (!verifiedRouteChange || JSON.parse(existing).token !== token)
        throw new Error('Existing peer credentials disagree');
      const tmp = dest+'.'+randomBytes(12).toString('hex');
      fs.writeFileSync(tmp,record,{flag:'wx',mode:0o600,flush:true});
      try { fs.renameSync(tmp,dest); }
      finally { fs.rmSync(tmp,{force:true}); }
    }
  };
}
