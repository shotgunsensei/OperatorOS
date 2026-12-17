import assert from 'node:assert/strict';
import test from 'node:test';
import { isChurchCoverageAdmission, isChurchServiceReschedule } from '../src/lib/industry/church-scheduling-policy.js';
const data={assignment:'Alex',volunteerId:'v-one',serviceId:'s-one',handoff:''};
const state={status:'assigned',data};
test('admission includes initial assignment, replacement, and confirmation, not edits or release',()=>{
  assert.equal(isChurchCoverageAdmission(state,{status:'open',data:{...data,assignment:'',volunteerId:''}}),true);
  assert.equal(isChurchCoverageAdmission({...state,data:{...data,assignment:'Morgan',volunteerId:'v-two'}},state),true);
  assert.equal(isChurchCoverageAdmission({...state,status:'confirmed'},state),true);
  assert.equal(isChurchCoverageAdmission({...state,data:{...data,handoff:'Updated note'}},state),false);
  assert.equal(isChurchCoverageAdmission({status:'open',data:{...data,assignment:'',volunteerId:''}},state),false);
  assert.equal(isChurchCoverageAdmission({status:'open',data:{...data,assignment:'',volunteerId:''}}),false);
});
test('only moving a still-planned service to a different civil date or start checks its roster',()=>{
  const start={status:'planned',data:{date:'2027-01-02',time:'09:15',handoff:''}};
  assert.equal(isChurchServiceReschedule({...start,data:{...start.data,time:'10:00'}},start),true);
  assert.equal(isChurchServiceReschedule({...start,data:{...start.data,date:'2027-01-03'}},start),true);
  assert.equal(isChurchServiceReschedule({...start,data:{...start.data,handoff:'Side door'}},start),false);
  assert.equal(isChurchServiceReschedule({...start,status:'cancelled'},start),false);
  assert.equal(isChurchServiceReschedule(start),false);
});
