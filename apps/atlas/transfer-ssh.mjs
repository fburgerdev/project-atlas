import { execFile } from 'node:child_process';

// SSH authenticates the remote OS account. Its helper reads that Atlas
// instance's loopback credential locally. Only the API reply crosses back.
export function sshTransfer(target, id, op, record, execute = execFile) {
  if (!/^[a-z0-9][a-z0-9.@_-]*$/i.test(target)) throw new Error('Invalid SSH target');
  const payload = JSON.stringify({ id, op, record });
  const script = `
    const fs = require('node:fs'), path = require('node:path');
    const {id, op, record} = JSON.parse(Buffer.from('${Buffer.from(payload).toString('base64')}', 'base64'));
    let dir = process.env.ATLAS_DATA || path.join(process.env.LOCALAPPDATA || path.join(require('node:os').homedir(), '.local', 'share'), 'atlas');
    let repo = process.env.ATLAS_PROJECT_REPO;
    let serviceCwd = process.cwd();
    if (record.workspace && ['identify','bootstrap'].includes(op)) {
      if (!/^[a-z][a-z0-9-]{0,47}$/.test(record.workspace.name)) throw Error('Invalid workspace');
      dir = path.join(require('node:os').homedir(),'.atlas-instances',record.workspace.name);
      repo = path.join(dir,'project-atlas');
    } else if (!process.env.ATLAS_DATA && process.platform === 'linux') {
      for (const unit of ['atlas.service','app-atlas.service']) {
        const service = require('node:child_process').spawnSync('systemctl',['--user','show',unit,'-p','MainPID','--value'],{encoding:'utf8',timeout:3000});
        const pid = service.stdout?.trim();
        if (service.status !== 0 || !/^[1-9][0-9]*$/.test(pid)) continue;
        const values = fs.readFileSync('/proc/'+pid+'/environ','utf8').split(String.fromCharCode(0));
        const env = key => values.find(entry => entry.startsWith(key+'='))?.slice(key.length+1);
        serviceCwd = fs.realpathSync('/proc/'+pid+'/cwd');
        dir = path.resolve(serviceCwd,env('ATLAS_DATA') || path.join(env('LOCALAPPDATA') ||
          path.join(env('HOME') || require('node:os').homedir(),'.local','share'),'atlas'));
        repo = env('ATLAS_PROJECT_REPO');
        break;
      }
    }
    if (['bootstrap','identify','provision'].includes(op)) {
      const file = path.join(dir,'config.json');
      const cfg = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : {};
      record.paths = {data:fs.realpathSync(dir),checkout:repo || cfg.repo ? fs.realpathSync(path.resolve(serviceCwd,repo || cfg.repo)) : null};
    }
    const {port, token} = JSON.parse(fs.readFileSync(path.join(dir, 'handover-loopback.json')));
    fetch('http://127.0.0.1:' + port + '/api/handovers/peer/' + op, {
      method:'POST', redirect:'error', headers:{'Content-Type':'application/json','X-Atlas-Device':id, Authorization:'Bearer ' + token},
      body:JSON.stringify(record)
    }).then(async r => console.log(JSON.stringify({ok:r.ok, body:await r.json()}))).catch(() => process.exitCode = 1);
  `;
  return new Promise((resolve, reject) => {
    const child = execute('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
      '-o', 'ConnectTimeout=10', target, 'node -'], { windowsHide: true, timeout: op === 'instances' || (op === 'routes' && !record.publish) ? 10000 : ['status','lyra-health'].includes(op) ? 3500 : 180000 }, (err, stdout) => {
      if (err) return reject(new Error('Cannot reach Atlas through trusted SSH on ' + target));
      try {
        const reply = JSON.parse(stdout);
        if (!reply.ok) throw new Error(reply.body.error || 'Peer rejected transfer');
        resolve(reply.body);
      } catch (error) { reject(error); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(script);
  });
}
