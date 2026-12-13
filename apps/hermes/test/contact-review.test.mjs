import {test} from 'node:test';
import assert from 'node:assert/strict';
import {suggestedContacts,decideContacts} from '../lib/contact-review.mjs';

test('batch suggestions are account scoped and leave originals untouched on promotion, defer and replay',()=>{
  const now=Date.now();
  const entry=email=>({date:now,participants:[{email}],receipt:{file:'Conversations/Gmail/a'}});
  const data={gmailHistory:{a:{messages:{a:entry('a@example.org'),b:entry('b@example.org')}},
    b:{messages:{c:entry('c@example.org')}}}};
  const original=structuredClone(data.gmailHistory);
  const store={data,save(){}};
  const get=(date=now)=>suggestedContacts(data,{},[],'a',date);
  const rows=get();
  assert.equal(rows.length,2);
  assert.ok(!rows.some(r=>r.identity==='c@example.org'));
  assert.throws(()=>decideContacts(store,rows,{decision:'work',ids:[rows[0].id,'missing']}));
  assert.equal(data.approvedContacts,undefined);
  decideContacts(store,rows,{decision:'personal',ids:[rows[0].id]},now);
  decideContacts(store,get(),{decision:'later',ids:[rows[1].id]},now);
  assert.equal(get().length,0);
  assert.equal(get(now+31*86400000).length,1);
  assert.equal(data.approvedContacts[rows[0].id].classification,'personal');
  assert.deepEqual(original,data.gmailHistory);
});
