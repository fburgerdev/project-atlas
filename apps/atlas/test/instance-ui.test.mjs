import {dashboardTest} from './fixtures/dashboard.mjs';

async function exerciseDevices() {
  const local = {id:'laptop',self:true,os:'windows',online:true};
  const hub = {id:'hub',os:'linux',online:true,nodeId:'id-hub',dns:'hub.test.ts.net'};
  const live = {instance:'work',startup:false,selfDevice:'laptop',devices:[local,hub,{...hub,id:'offline',online:false}],
    handovers:{autoPaired:[],setup:{}},checks:{tailscale:true}};
  const request = window.fetch.bind(window);
  let paired;
  window.fetch = async (url,options)=>{
    if (url.startsWith('/api/state')) return Response.json({registry:{apps:[],connections:[]},live});
    if (url === '/api/instance/startup') live.startup = JSON.parse(options.body).enabled;
    if (url === '/api/handovers/setup') {
      paired = JSON.parse(options.body);
      live.handovers.autoPaired.push(paired.target);
      live.handovers.setup.hub={verified:true};
    }
    return Response.json({});
  };
  const button = () => document.querySelector('[data-setup-peer=hub]');
  async function wait(fn) {
    for(let i=0;i<200;i++) {
      if(fn()) return;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    throw Error('Timed out waiting for the Devices view');
  }
  let result='passed';
  try {
    await wait(button);
    if (document.querySelectorAll('[data-setup-peer]').length !== 1) throw Error('Offered an invalid destination');
    document.querySelector('[data-instance-boot=true]').click();
    await wait(()=>document.querySelector('[data-instance-boot=false]'));
    button().click();
    if (paired || !document.querySelector('#dlg-body').innerText.includes(hub.dns)) throw Error('Missing device confirmation');
    document.querySelector('[name=user]').value='flo';
    document.querySelector('#dlg-ok').click();
    await wait(()=>button()?.textContent==='Repair Atlas');
    if (paired.target!=='hub' || paired.instance!=='work' || paired.user!=='flo' || paired.nodeId!==hub.nodeId)
      throw Error('Wrong device or workspace');
  } catch (e) { result = e.message+' '+document.body.innerText; }
  await request('/finished',{method:'POST',body:result});
}

dashboardTest('Devices enables startup and confirms the selected workspace, Linux account and Hub',
  'devices',`(${exerciseDevices})();`);
