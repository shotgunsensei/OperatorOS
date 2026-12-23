import {test} from 'node:test';
import assert from 'node:assert/strict';
import {recordedCareFlag,visitAgendaStatusMatches} from '../src/components/industry/pet-care-flag-worklist.ts';

const row={kind:'service_booking',tenantId:'tenant',status:'completed',data:{
  workerQualificationId:'worker',careRecordedAt:'2027-06-05T12:00:00Z',date:'2027-06-05',careWater:'needs_followup',careCondition:'routine'
}};
test('recorded care flags require a completed qualified visit, valid day and saved observation',()=>{
  assert.equal(recordedCareFlag(row,'tenant'),true);
  assert.equal(recordedCareFlag({...row,data:{...row.data,careWater:'routine',careCondition:'needs_followup'}},'tenant'),true);
  for(const candidate of [
    {...row,status:'arrived'}, {...row,status:'cancelled'}, {...row,tenantId:'other'}, {...row,kind:'class'},
    {...row,data:{...row.data,workerQualificationId:''}}, {...row,data:{...row.data,careRecordedAt:'unknown'}},
    {...row,data:{...row.data,date:'2027-02-30'}}, {...row,data:{...row.data,careWater:'routine'}},
    {...row,data:{...row.data,careRecordedAt:null}}
  ]) assert.equal(recordedCareFlag(candidate,'tenant'),false);
});
test('flag, check-in and ordinary record modes never leak into one another',()=>{
  assert.equal(visitAgendaStatusMatches(row,'tenant','flags',false),true);
  assert.equal(visitAgendaStatusMatches(row,'tenant','checkins',true),false);
  assert.equal(visitAgendaStatusMatches(row,'tenant','ordinary',false),false);
  assert.equal(visitAgendaStatusMatches(row,'tenant','ordinary',true),true);
  assert.equal(visitAgendaStatusMatches({...row,status:'arrived'},'tenant','checkins',false),true);
  assert.equal(visitAgendaStatusMatches({...row,status:'arrived'},'tenant','flags',true),false);
  assert.equal(visitAgendaStatusMatches({...row,tenantId:'other'},'tenant','ordinary',true),false);
});
