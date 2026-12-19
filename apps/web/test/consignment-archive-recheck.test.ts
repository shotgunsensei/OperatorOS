import assert from 'node:assert/strict';
import test from 'node:test';
import {recheckArchiveCoverage} from '../src/components/industry/consignment-close-coverage.ts';
test('rechecking unresolved archives keeps exact verified entries without another request',async()=>{
  const seen:number[]=[];
  const result=await recheckArchiveCoverage([0,1,2],[true,false,true],async pin=>{seen.push(pin);return 'verified';});
  assert.deepEqual(seen,[1]);assert.deepEqual(result,{denied:false,verified:[true,true,true]});
});
test('an access denial clears the retained proof batch while a mismatch stays unknown',async()=>{
  assert.deepEqual(await recheckArchiveCoverage([0,1],[true,false],async()=>'denied'),{denied:true,verified:[]});
  assert.deepEqual(await recheckArchiveCoverage([0,1],undefined,async pin=>pin===0?'verified':'unknown'),
    {denied:false,verified:[true,false]});
});
