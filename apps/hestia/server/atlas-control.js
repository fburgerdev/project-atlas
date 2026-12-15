// An existing desktop install can be handed to the Atlas runner exactly
// once. Keep the fence and proof outside the mirrored conversation folder.
import fs from 'node:fs';
import { DATA_DIR } from './config.js';
import * as gate from './gate.js';

const marker = DATA_DIR + '.atlas-managed';
const managed = process.env.ATLAS_MANAGED_HESTIA === '1' && !!process.send;
if (!managed && !process.env.ATLAS_INSTANCE && fs.existsSync(marker)) {
  console.log('Atlas now manages this Hestia profile. Open Hestia through Atlas.');
  process.exit(0);
}

export function atlasControl({app, config, json, busy, server, forcedDeployment}) {
  let stopping = false;
  const writes = new Set();
  const active = () => busy() || writes.size > 0;
  gate.alsoWhen(() => stopping ? 'handover' : '');
  function drain(deployment) {
    if (stopping) return;
    stopping = true;
    finishDrain(forcedDeployment?.(deployment) === true);
  }
  function finishDrain(force = false) {
    function finish() {
      if (writes.size || (!force && busy())) return setTimeout(finish, 200);
      const listener = server();
      listener.close(() => {
        if (managed && process.connected) process.send({atlas:'drained'}, () => process.exit(0));
        else process.exit(0);
      });
      listener.closeAllConnections();
    }
    finish();
  }
  app.post('/api/atlas-handover', json, (req,res) => {
    const {challenge, stop} = req.body || {};
    if (managed || process.env.ATLAS_INSTANCE || req.headers.origin || req.headers['sec-fetch-site'] ||
        req.headers.host !== '127.0.0.1:' + config.port || req.socket.remoteAddress !== '127.0.0.1' ||
        Object.keys(req.headers).some(key => /^(forwarded|x-forwarded-|tailscale-)/.test(key)) ||
        !/^[a-f0-9-]{36}$/.test(challenge)) return res.sendStatus(403);
    let proof;
    try { proof = fs.readFileSync(DATA_DIR + '.atlas-request-' + challenge, 'utf8'); }
    catch { return res.sendStatus(403); }
    if (config.remote || config.dataRepo) return res.status(409).json({error:'Hestia still uses its own device sync'});
    if (active() || stopping) return res.status(409).json({error:'Hestia is busy. Retry when its work finishes.'});
    if (stop) {
      if (!/^[a-f0-9-]{36}$/.test(stop)) return res.sendStatus(400);
      fs.writeFileSync(marker, JSON.stringify({stop,pid:process.pid}), {flag:'wx',mode:0o600,flush:true});
      stopping = true;
      res.once('close', finishDrain);
    }
    res.json({proof,pid:process.pid});
  });
  app.use((req,res,next) => {
    if (stopping) return res.sendStatus(503);
    if (!['GET','HEAD'].includes(req.method)) {
      writes.add(res);
      res.once('close', () => writes.delete(res));
    }
    next();
  });
  return () => {
    if (!managed) return;
    process.on('message', msg => { if (msg?.atlas === 'drain') drain(msg.deployment); });
    process.once('disconnect', drain);
    if (process.connected) process.send({atlas:'ready'});
    else drain();
  };
}
