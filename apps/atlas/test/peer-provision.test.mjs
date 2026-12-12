import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {provisionPeerRuntime} from '../peer-provision.mjs';

test('a service installed outside the runner checkout clones the verified repositories and joins its existing Director group',async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'atlas-provision-'));
  t.after(() => fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const service = path.join(root,'installed','atlas'), data = path.join(root,'data');
  await Promise.all([fs.mkdir(service,{recursive:true}),fs.mkdir(data)]);
  const privateConfig = path.join(root,'gitconfig');
  const env = {GIT_CONFIG_GLOBAL:privateConfig,GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file',
    GH_CONFIG_DIR:path.join(root,'gh'),GH_TOKEN:undefined,GITHUB_TOKEN:undefined,ATLAS_DATA_HOME:undefined};
  for (const [k,v] of Object.entries(env)) {
    const previous = process.env[k];
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
    t.after(() => { if (previous === undefined) delete process.env[k]; else process.env[k] = previous; });
  }
  const git = (...args) => execFileSync('git',args,{cwd:root,windowsHide:true,stdio:'pipe'}).toString().trim();
  for (const name of ['project-atlas','data-project-atlas']) {
    const bare = path.join(root,name+'.git'), seed = path.join(root,name);
    git('init','--bare','-b','main',bare);
    git('init','-b','main',seed);
    if (name === 'project-atlas') {
      for (const file of ['apps/atlas/server.mjs','apps/athena/server.mjs','apps/athena/atlas.json']) {
        await fs.mkdir(path.dirname(path.join(seed,file)),{recursive:true});
        await fs.writeFile(path.join(seed,file),file.endsWith('.json') ? '{}' : '');
      }
    }
    git('-C',seed,'add','.');
    git('-C',seed,'-c','user.name=Atlas','-c','user.email=atlas@localhost','commit','--allow-empty','-m','seed');
    git('-C',seed,'push',bare,'main');
    git('config','--file',privateConfig,'url.'+bare.replaceAll('\\','/')+'.insteadOf','https://github.com/fburgerdev/'+name+'.git');
  }
  const file = path.join(data,'config.json'), config = {theme:'existing-setting'};
  await fs.writeFile(file,JSON.stringify(config));
  const home = 'fburgerdev/data-project-atlas', homeDir = path.join(data,'data-project-atlas');
  const options = {data,root:service,repo:'',configuredHome:'',homeDir,config,device:'hub',source:'laptop',
    serviceUnit:'app-atlas.service',contract:{home,transfer:home,group:['laptop','hub']}};
  const before = git('-C',path.join(root,'data-project-atlas.git'),'show-ref');
  await provisionPeerRuntime(options);
  const saved = JSON.parse(await fs.readFile(file,'utf8'));
  assert.equal(saved.repo,await fs.realpath(path.join(data,'project-atlas')));
  assert.deepEqual(saved.director,{device:'hub',initialDirector:'laptop',peers:['laptop'],serviceUnit:'app-atlas.service'});
  assert.deepEqual(saved.lyraPeer,{serviceUnit:'app-atlas.service'});
  assert.equal(saved.bootstrapStandby,'laptop');
  assert.equal(saved.theme,config.theme);
  assert.equal(saved.dataHome,home);
  assert.equal(git('-C',homeDir,'rev-parse','HEAD'),git('-C',path.join(root,'data-project-atlas.git'),'rev-parse','main'));
  assert.equal(git('-C',path.join(root,'data-project-atlas.git'),'show-ref'),before);
  await provisionPeerRuntime({...options,repo:saved.repo,configuredHome:home,config:saved});
  assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')),saved);
});

test('a missing Director journal prevents bootstrap from reassigning an existing member',async t => {
  const data = await fs.mkdtemp(path.join(os.tmpdir(),'atlas-missing-journal-'));
  t.after(() => fs.rm(data,{recursive:true,force:true}));
  await fs.writeFile(path.join(data,'director-paired'),'');
  for (const group of [undefined,['laptop','hub']]) {
    await assert.rejects(provisionPeerRuntime({data,config:{},source:'laptop',device:'hub',
      contract:{home:'fburgerdev/data-project-atlas',transfer:'fburgerdev/data-project-atlas',group}}),/restore/i);
    await assert.rejects(fs.access(path.join(data,'config.json')),{code:'ENOENT'});
  }
});
