import http from 'node:http';
import {delivery} from '../hermes/lib/company-delivery.mjs';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import {check,Refusal} from './access.mjs';
import {company} from '../hestia/company/workspace.mjs';
import {records} from '../hestia/company/store.mjs';
import {sources} from '../hestia/company/sources.mjs';
import {completion} from '../hestia/company/assistant.mjs';

export function caller(socket) {
  // Resolve the actual TLS peer through the local Tailscale daemon. Never
  // accept an employee, forwarded IP or login from a request header.
  const addr=socket.remoteAddress+':'+socket.remotePort;
  return new Promise((resolve,reject)=>{
    const req=http.get({socketPath:'/var/run/tailscale/tailscaled.sock',headers:{Host:'local-tailscaled.sock'},
      path:'/localapi/v0/whois?addr='+encodeURIComponent(addr)},res=>{
      let data='';
      res.on('data',c=>data+=c);
      res.on('error',reject);
      res.on('end',()=>{
        try {
          const info=JSON.parse(data);
          check(res.statusCode===200 && info.Node?.StableID && info.UserProfile?.LoginName && !info.Node.Tags?.length);
          resolve({login:info.UserProfile.LoginName,device:info.Node.StableID});
        } catch { reject(new Refusal()); }
      });
    });
    req.setTimeout(3000,()=>req.destroy(new Error('Identity timeout')));
    req.on('error',reject);
  });
}

const assets=new Map([['/',['index.html','text/html']],['/app.js',['app.js','text/javascript']],
  ['/style.css',['style.css','text/css']],['/icon.svg',['../public/icon.svg','image/svg+xml']]]);
export function handler(service,origin,resolve=caller) {
  const host=new URL(origin).host;
  return async (req,res)=>{
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'");
    const json=(status,data)=>res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(data));
    try {
      check(req.headers.host===host);
      const identity=await resolve(req.socket);
      if(req.method==='GET' && assets.has(req.url)) {
        const [file,mime]=assets.get(req.url);
        const body=fs.readFileSync(new URL('../hestia/company/'+file,import.meta.url));
        return res.writeHead(200,{'Content-Type':mime+'; charset=utf-8'}).end(body);
      }
      check(req.method==='POST' && req.url==='/api' && req.headers.origin===origin &&
        req.headers['content-type']==='application/json');
      let body='';
      req.setEncoding('utf8');
      for await(const part of req) {
        body+=part;
        check(body.length<=65000,'Request too large',413);
      }
      const result=await service.dispatch(identity,JSON.parse(body));
      return json(200,result);
    } catch(e) {
      return e instanceof Refusal ? json(e.status,{error:e.message}) : json(503,{error:'Company service unavailable'});
    }
  };
}

export async function listenCompany({config,home,echo,athena,workspace}) {
  const settings=JSON.parse(fs.readFileSync(config,'utf8'));
  const {address,hostname,port,cert,key,provider,python}=settings;
  check(/^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(address));
  check(/^[a-z0-9.-]+\.ts\.net$/.test(hostname) && Number.isInteger(port) && port>=443 && port<65536);
  const store=records(path.join(home,'apps/agora/Company'));
  check(store.load('organization.json')?.workspace===workspace);
  const api=sources({home,echo,athena,ktesios:process.env.KTESIOS_URL});
  api.send=delivery(store,[
    ...(settings.outlook || []).map(a=>({...a,provider:'Outlook'})),
    ...(settings.gmail || []).map(a=>({...a,provider:'Gmail'}))
  ]);
  const service=company({store,api,workspace,model:provider && completion(provider),python:python===true});
  const origin=new URL('https://'+hostname+':'+port).origin;
  const server=https.createServer({cert:fs.readFileSync(cert),key:fs.readFileSync(key),minVersion:'TLSv1.2'},
    handler(service,origin));
  await new Promise((resolve,reject)=>server.once('error',reject).listen(port,address,resolve));
  const timer=setInterval(()=>service.review().catch(()=>console.warn('Employee review paused')),120000);
  return async ()=>{
    clearInterval(timer);
    await new Promise(resolve=>server.close(resolve));
  };
}
