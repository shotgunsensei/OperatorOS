import assert from 'node:assert/strict';
import test from 'node:test';
import {physicalHandbackFacts,confirmPhysicalHandback} from '../src/lib/industry/consignment-physical-handback.js';
test('requires exact completed pickup, real UTC bounds and a different witness',()=>{
 const source={status:'picked_up',version:2,data:{handoffOn:'2026-11-24',handoffReference:'SYNTHETIC-ORIGINAL'}};
 const today='2026-11-26';
 assert.deepEqual(physicalHandbackFacts(source,2,'2026-11-25',today),{originalOn:'2026-11-24',originalReference:'SYNTHETIC-ORIGINAL'});
 for(const invalid of ['2026-02-31','2026-11-23','2026-11-27'])assert.equal(physicalHandbackFacts(source,2,invalid,today),null);
 assert.equal(physicalHandbackFacts(source,1,today,today),null);
 assert.equal(physicalHandbackFacts({...source,status:'donated'},2,today,today),null);
 assert.equal(physicalHandbackFacts({...source,data:{...source.data,handoffReference:''}},2,today,today),null);
 assert.equal(confirmPhysicalHandback('first','first',true),false);
 assert.equal(confirmPhysicalHandback('first','second',false),false);
 assert.equal(confirmPhysicalHandback('first','second',true),true);
});
