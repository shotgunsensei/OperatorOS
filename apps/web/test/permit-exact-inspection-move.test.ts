import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makePendingInspectionMove,exactInspectionMoveResult,inspectionMoveScopeMatches} from '../src/components/industry/permit-exact-inspection-move.ts';
const scope={tenantId:'tenant',projectId:'project',inspectionId:'inspection'};
const authority={id:'authority',version:2,date:'2027-01-05',reference:'A-1',outcome:'passed'};
const state={id:'inspection',version:4,permitVersion:3,date:'2027-01-05',status:'scheduled',canMove:true,authorityRecord:authority};
const pending=makePendingInspectionMove(scope,state,'2027-01-07','  Crew availability  ','request-1')!;
test('exact retry retains original reviewed immutable data and scope',()=>{
  assert.equal(pending.input.reason,'Crew availability');
  assert.equal(pending.input.expectedAuthorityAttemptId,'authority');
  assert.equal(pending.input.requestId,'request-1');
  assert.equal(inspectionMoveScopeMatches(pending,scope),true);
  assert.equal(inspectionMoveScopeMatches(pending,{...scope,tenantId:'other'}),false);
  assert.equal(makePendingInspectionMove(scope,state,state.date,'Crew availability','id'),null);
  assert.equal(makePendingInspectionMove(scope,state,'2027-02-30','Crew availability','id'),null);
  assert.equal(makePendingInspectionMove(scope,state,'2027-01-07','x','id'),null);
});
test('receipt requires the same source, revision, new date, reason and authority snapshot',()=>{
  const receipt={id:'move',sha256:'a'.repeat(64),projectId:'project',inspectionId:'inspection',permitVersion:3,
    originalDate:state.date,newDate:'2027-01-07',reason:'Crew availability',inspectionVersionBefore:4,inspectionVersionAfter:5,
    movedAt:'2027-01-01T00:00:00Z',authorityRecord:authority,authorityBookingRecorded:false};
  assert.equal(exactInspectionMoveResult(receipt,pending),true);
  for(const mismatch of [{inspectionId:'other'},{authorityBookingRecorded:true},{newDate:'2027-01-08'},{reason:'Different reason'},
    {authorityRecord:{...authority,version:3}},{inspectionVersionAfter:6}])assert.equal(exactInspectionMoveResult({...receipt,...mismatch},pending),false);
});
