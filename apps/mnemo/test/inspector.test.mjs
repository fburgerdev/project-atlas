import test from 'node:test';
import {assertOperationCoverage} from '../../../packages/lib-ui/inspector-coverage.mjs';
import {catalog} from '../inspector.mjs';

test('map edges cover each accepted handler and Echo forward', () => {
  const inventory = [];
  for (const [from,names] of [['atlas',['health']],['athena',['note','search']],['hestia',['list','backlinks','context','version','history']]]) {
    for (const route of names) for (const method of ['GET','HEAD']) inventory.push({from,to:'mnemo',method,route:'/api/'+route});
  }
  for (const [method,names] of [['GET',['tree','file','status','settings']],['POST',['update']],['PUT',['settings']]]) {
    for (const route of names) for (const [from,to] of [['viewer','mnemo'],['mnemo','atlas']]) inventory.push({from,to,method,route:'/api/echo/'+route});
  }
  assertOperationCoverage(catalog,inventory);
});
