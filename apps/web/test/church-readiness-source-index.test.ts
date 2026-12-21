import assert from 'node:assert/strict';
import test from 'node:test';
import {churchReadinessSourceIndex} from '../src/components/industry/church-readiness-source-index.ts';

test('overlapping records cannot select a conflicting church service or blocker version',()=>{
 const records=[
  {id:'east',tenantId:'home',kind:'service',status:'planned',version:4},
  {id:'east',tenantId:'home',kind:'service',status:'complete',version:5},
  {id:'west',tenantId:'home',kind:'service',status:'planned',version:2},
  {id:'west',tenantId:'other',kind:'service',status:'complete',version:3},
  {id:'blocked',tenantId:'home',kind:'service_blocker',status:'open',version:2},
  {id:'blocked',tenantId:'home',kind:'service_blocker',status:'resolved',version:3},
  {id:'good',tenantId:'home',kind:'service_blocker',status:'open',version:4},
  {id:'bad-version',tenantId:'home',kind:'service_blocker',status:'open',version:0},
 ];
 assert.deepEqual([...churchReadinessSourceIndex(records,'home','service','planned').keys()],['west']);
 assert.deepEqual([...churchReadinessSourceIndex(records,'home','service_blocker','open').keys()],['good']);
 assert.deepEqual([...churchReadinessSourceIndex([...records,records[2]],'home','service','planned').keys()],[]);
});
