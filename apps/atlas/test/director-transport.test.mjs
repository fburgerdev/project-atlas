import test from 'node:test';
import assert from 'node:assert/strict';
import { createDirectorTransport } from '../director-transport.mjs';

const token = 'x'.repeat(48), loopbackToken = 'y'.repeat(48);
const options = {device:'a',peers:['b'],loopbackToken, httpPeer:() => ({url:'https://peer.test',token})};
const req = (auth,headers = {}) => ({socket:{remoteAddress:'127.0.0.1'},
  headers:{host:'127.0.0.1','x-atlas-device':'b',authorization:'Bearer ' + auth,...headers}});

test('HTTP control uses pinned configuration and checks peer identity and token', async () => {
  const transport = createDirectorTransport({...options,fetchImpl:async (url,init) => {
    assert.equal(url.href,'https://peer.test/api/director/peer/prepare');
    assert.equal(init.redirect,'error');
    assert.equal(init.headers.Authorization,'Bearer ' + token);
    assert.equal(init.headers['X-Atlas-Device'],'a');
    return {ok:true,json:async () => ({ready:true})};
  }});
  assert.deepEqual(await transport.request('b','prepare',{}),{ready:true});
  assert.equal(transport.authenticate(req(token)),'b');
  assert.equal(transport.authenticate(req('bad')),null);
  assert.equal(transport.authenticate(req(token,{'x-atlas-device':'c'})),null);
  assert.equal(transport.authenticate(req(token,{origin:'https://peer.test'})),null);
  await assert.rejects(transport.request('b','../other'),/Unknown/);
  const duplicate = createDirectorTransport({...options,peers:['b','c']});
  await assert.rejects(duplicate.request('b','status'),/distinct/);
  const insecure = createDirectorTransport({...options,httpPeer:() => ({url:'http://peer.test',token})});
  await assert.rejects(insecure.request('b','status'),/trusted transport/);
});

test('SSH control checks trusted host key, uses loopback credential only at the destination', async () => {
  const transport = createDirectorTransport({...options,httpPeer:() => null,sshTarget:() => 'user@peer',
    execute:(bin,args,opts,reply) => {
      assert.equal(bin,'ssh');
      assert.ok(args.includes('StrictHostKeyChecking=yes'));
      assert.equal(args.at(-2),'user@peer');
      return {stdin:{on(){},end(script){
        assert.ok(script.includes('handover-loopback.json'));
        assert.ok(!script.includes(loopbackToken));
        reply(null,JSON.stringify({ok:true,body:{active:false}}));
      }}};
    }});
  assert.equal(transport.authenticate(req(loopbackToken)),'b');
  assert.equal(transport.authenticate(req(loopbackToken,{'x-forwarded-for':'10.0.0.1'})),null);
  assert.deepEqual(await transport.request('b','status'),{active:false});
});
