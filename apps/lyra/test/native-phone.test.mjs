import test from 'node:test';
import assert from 'node:assert/strict';
import { matchPhone, phones } from '../public/output.js';

const phone = {id:'pixel', name:'Pixel', type:'Smartphone'};
const other = {id:'second', name:'Other', type:'smartphone'};
const browser = {id:'web', name:'Lyra', type:'Computer'};
const hub = {id:'host', name:'Hub', type:'Speaker'};

test('choose only an unambiguous Connect phone and never replace a missing saved phone', () => {
  const candidates = phones([phone, browser, hub, {...other, is_restricted:true},
    {...other, is_private_session:true}, {...other,id:null}, {...other,name:'Lyra'},
    {...other,id:'web'}, {...other,name:'Hub'}], 'web', 'Hub');
  assert.deepEqual(candidates, [phone]);
  assert.equal(matchPhone(candidates), phone);
  assert.equal(matchPhone([phone,other]), null);
  assert.equal(matchPhone([other], phone), null);
  assert.equal(matchPhone([other,phone], phone), phone);
});

test('Android starts on Spotify, preserves paused transfers and retries a missing phone in the browser', async t => {
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  Object.defineProperty(globalThis, 'navigator', {value:{userAgent:'Android Mobile'}, configurable:true});
  const storage = new Map();
  globalThis.localStorage = {getItem:k=>storage.get(k), setItem:(k,v)=>storage.set(k,v)};
  const element = {
    addEventListener() {}, setAttribute() {}, querySelector:()=>element, style:{setProperty(){}},
    classList:{add(){},remove(){},toggle(){},contains:()=>false},
    getContext:()=>new Proxy({}, {get:()=>()=>{}}),
  };
  const button = {...element};
  globalThis.document = {
    body:element, getElementById:()=>element, querySelectorAll:s=>s==='[data-out]'?[button]:[],
    addEventListener(){}, createElement:()=>({}), head:{appendChild:()=>window.onSpotifyWebPlaybackSDKReady()},
  };
  globalThis.window = {addEventListener(){}, Spotify:{Player:class {
    addListener(event, fn) { if (event === 'ready') this.ready = fn; }
    connect() { this.ready({device_id:browser.id}); }
  }}};
  let devices = [phone], state = null, rejectPhone = false;
  const plays = [], transfers = [], shuffles = [];
  t.mock.method(globalThis,'fetch',async (url, opts={})=>{
    if (url === '/api/status') return Response.json({spotify:{connected:true}, playbackHost:{receiver:'Hub',label:'Hub',id:'hub'}});
    if (url === '/api/spotify/token') return Response.json({token:'fake',expires:Date.now()+900000});
    if (url === '/api/queue') return Response.json({items:[]});
    if (url === '/api/host/speaker') return Response.json({});
    const path = new URL(url);
    const id = path.searchParams.get('device_id');
    if (path.pathname.endsWith('/devices')) return Response.json({devices:[browser,hub,...devices]});
    if (opts.method === 'GET') return state ? Response.json(state) : new Response(null,{status:204});
    if (path.pathname.endsWith('/shuffle')) shuffles.push([id,path.searchParams.get('state')]);
    else if (path.pathname.endsWith('/play')) {
      plays.push([id,JSON.parse(opts.body)]);
      if (rejectPhone && id===phone.id) return new Response(null,{status:404});
    } else transfers.push(JSON.parse(opts.body));
    return new Response(null,{status:204});
  });
  const player = await import('../public/player.js');
  await player.init();
  const body = {context_uri:'spotify:album:fixture',position_ms:42000};
  await player.play(body);
  assert.deepEqual(plays, [['pixel',body]]);
  assert.equal(JSON.parse(storage.get('lyra.phone')).id,'pixel');
  state = {device:phone,is_playing:false,progress_ms:42000};
  await player.poll();
  assert.match(button.innerHTML,/Spotify app/);
  await player.toggleOut();
  await player.toggleOut();
  assert.deepEqual(transfers,[{device_ids:['host'],play:false},{device_ids:['pixel'],play:false}]);
  await player.control('play');
  assert.deepEqual(transfers.at(-1),{device_ids:['pixel'],play:true});
  rejectPhone = true;
  await player.play(body, {}, {shuffle:true});
  assert.deepEqual(plays.slice(1),[['pixel',body],['web',body]]);
  assert.deepEqual(shuffles.slice(-2),[['pixel','true'],['web','true']]);
  devices = [other];
  await player.play(body);
  assert.deepEqual(plays.at(-1),['web',body]);
  state.device = browser;
  await player.poll();
  assert.match(button.innerHTML,/Browser/);
  player.rememberPhone(other);
  await player.play(body);
  assert.deepEqual(plays.at(-1),['second',body]);
});
