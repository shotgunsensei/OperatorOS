import assert from 'node:assert/strict';
import test from 'node:test';
import { churchContract } from '../src/lib/industry/church.js';

const serviceId='8824fc51-05ea-4ebf-82ec-cab0ef92b9bc',coverageId='a2e04b8b-69d6-47b7-a37d-5ff9f65b7b8b';
const absentVolunteerId='393def0b-dc1b-426a-a2f6-de37a8f615b7',backupVolunteerId='344c3742-f73c-4d33-82a5-1f317460da78';
const source={serviceId,serviceVersion:'3',coverageId,coverageVersion:'8',absentVolunteerId,reason:'not-arrived',backupVolunteerId:''};
test('private exact no-show report captures the original assignment without comments',()=>{
  const contract=churchContract.church_no_show_case;
  assert.equal(contract.managerOnly,true);
  assert.throws(()=>contract.parse({...source,task:'not accepted'}));
  assert.throws(()=>contract.parse({...source,coverageVersion:'8.1'}));
  const open={status:'reported',data:contract.parse(source)};
  assert.doesNotThrow(()=>contract.validateState(open,undefined));
  assert.throws(()=>contract.validateState({...open,data:{...open.data,backupVolunteerId:absentVolunteerId}},open),/distinct/);
  assert.throws(()=>contract.validateState({...open,data:{...open.data,reason:'unable-to-serve'}},open),/immutable/);
});
test('backup selection and exact decision are separate; closed cases cannot be overwritten',()=>{
  const contract=churchContract.church_no_show_case;
  const open={status:'reported',data:contract.parse(source)};
  const reviewed={...open,data:{...open.data,backupVolunteerId}};
  const approved={...reviewed,status:'backup-assigned'};
  assert.throws(()=>contract.validateState(approved,open),/Save and review/);
  assert.throws(()=>contract.validateState({...open,status:'backup-assigned'},open),/review an eligible backup/);
  assert.doesNotThrow(()=>contract.validateState(reviewed,open));
  assert.doesNotThrow(()=>contract.validateState(approved,reviewed));
  assert.throws(()=>contract.validateState({...approved,status:'dismissed'},approved),/locked/);
});
