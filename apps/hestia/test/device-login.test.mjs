import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {deviceLogin} from '../server/providers/device-login.js';

test('one device sign-in runs on the owner and only the user code reaches Settings', async () => {
  let child;
  let invalidated = 0;
  const flow = deviceLogin({bin:()=>({command:'fixture',args:['codex']}),invalidate:()=>invalidated++,
    launch(command,args) {
      assert.equal(command,'fixture');
      assert.deepEqual(args,['codex','login','--device-auth']);
      child = Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough()});
      return child;
    }});
  const first = flow.start();
  assert.equal(first,flow.start());
  assert.equal(flow.active(),true);
  child.stderr.write('https://auth.openai.com/codex/device\nEnter the code\n\x1b[32mABCD-');
  child.stderr.write('E123\x1b[0m\nprivate diagnostic output');
  assert.deepEqual(await first,{code:'ABCD-E123'});
  child.emit('close',0);
  assert.equal(flow.active(),false);
  assert.equal(invalidated,1);
  const retry = flow.start();
  child.stdout.write('https://other.invalid/device\nABCD-1234\nprivate diagnostic output');
  child.emit('close',1);
  await assert.rejects(retry,error => !error.message.includes('private') && /device code/.test(error.message));
  assert.equal(flow.active(),false);
});
