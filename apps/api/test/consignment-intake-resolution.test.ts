import test from 'node:test';
import assert from 'node:assert/strict';
import {intakeObservedFinding,canResolveIntakeFinding} from '../src/lib/industry/consignment-intake-resolution.js';
const id='11111111-1111-4111-8111-111111111111';
const removed={id,sku:'TAG-A',result:'not_located',version:1};
const current={id,sku:'TAG-A',status:'received',version:2};
test('one exact problematic original line can return to floor only when physically verified',()=>{
 const source=intakeObservedFinding(JSON.stringify([removed]),id,'TAG-A');
 assert.deepEqual(source,removed);
 assert(canResolveIntakeFinding(source,current,2,'not_located'));
 for(const r of [{...current,status:'sold'},{...current,sku:'OTHER'},{...current,version:3}])
   assert(!canResolveIntakeFinding(source,r,2,'not_located'));
 assert.equal(intakeObservedFinding(JSON.stringify([removed,removed]),id,'TAG-A'),null);
 assert(!canResolveIntakeFinding({...removed,result:'present'},current,2,'present'));
});
