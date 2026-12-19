import test from 'node:test';
import assert from 'node:assert/strict';
import {matchesPetClassStaffingReceipt} from '../src/components/industry/pet-class-staffing-receipt';

const slot={classId:'first',classVersion:3,localDate:'2027-06-12',localTime:'10:00',timeZone:'America/New_York'};
const saved={...slot,state:'confirmed',staffingId:'new',qualificationId:'backup'};
const replace={action:'replace',qualificationId:'backup',priorStaffingId:'old'} as const;

test('requires the exact class and time, requested qualification, and a different staffing record for replacement',()=>{
  assert.equal(matchesPetClassStaffingReceipt(saved,slot,replace),true);
  for(const delta of [{classId:'other'},{classVersion:1},{localDate:'2027-06-13'},{localTime:'10:15'},
    {timeZone:'America/Chicago'},{staffingId:'old'},{staffingId:null},{qualificationId:'wrong'},{state:'needs_review'}]){
    assert.equal(matchesPetClassStaffingReceipt({...saved,...delta},slot,replace),false);
  }
});
test('release needs an unstaffed receipt; a legacy read remains unverified and cannot confirm staffing',()=>{
  const empty={...saved,state:'unconfirmed',staffingId:null,qualificationId:null};
  assert.equal(matchesPetClassStaffingReceipt(empty,slot,{action:'release'}),true);
  assert.equal(matchesPetClassStaffingReceipt(saved,slot,{action:'release'}),false);
  assert.equal(matchesPetClassStaffingReceipt(empty,slot,{action:'confirm',qualificationId:'backup'}),false);
  const legacy={classId:slot.classId,classVersion:slot.classVersion,state:'unverified_time'};
  assert.equal(matchesPetClassStaffingReceipt(legacy,slot,{action:'read'}),true);
  assert.equal(matchesPetClassStaffingReceipt(legacy,slot,{action:'confirm',qualificationId:'backup'}),false);
});
