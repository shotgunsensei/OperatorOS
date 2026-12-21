import test from 'node:test';
import assert from 'node:assert/strict';
import {churchCareAudience as audience} from '../src/lib/industry/church-care-audience.ts';
type Case=Parameters<typeof audience>[0];
type Rights=Parameters<typeof audience>[2];
const scope={tenantId:'church-a',caseId:'private-1'};
const care:Case={...scope,subjectId:'member-1',version:3,status:'open',retentionUntil:1000};
const actor={actorId:'worker-1',tenantId:scope.tenantId,active:true};
const assignment:Rights['assignments'][number]={...scope,assigneeId:actor.actorId,caseVersion:3,assignmentId:'assignment-a',assignmentVersion:2,assignedAt:90,role:'care_assignee',status:'active',expiresAt:900};
const permission:Rights['permissions'][number]={...scope,assigneeId:actor.actorId,caseVersion:3,subjectId:care.subjectId,
  assignmentId:assignment.assignmentId,assignmentVersion:assignment.assignmentVersion,consentedBy:care.subjectId,purpose:'assigned_care_followup',status:'granted',recordedAt:100,expiresAt:800};
const rights={assignments:[assignment],permissions:[permission]};
test('only the subject and exact consented active assignee can read an open case',()=>{
  assert.equal(audience(care,actor,rights,200),'assigned-care');
  assert.equal(audience(care,{...actor,actorId:care.subjectId},{assignments:[],permissions:[]},200),'subject');
  for(const person of [{...actor,actorId:'different-worker'},{...actor,tenantId:'other-church'},{...actor,active:false}])
    assert.equal(audience(care,person,rights,200),'withhold');
  assert.equal(audience(care,actor,{...rights,assignments:[{...assignment,role:'coordinator'}]},200),'withhold');
});
test('withdrawal, revocation or exact expiry blocks the stale access',()=>{
  for(const next of [{...care,status:'withdrawn'} as const,{...care,status:'closed'} as const,{...care,version:4}])
    assert.equal(audience(next,actor,rights,200),'withhold');
  assert.equal(audience(care,actor,{...rights,permissions:[{...permission,status:'revoked'}]},200),'withhold');
  assert.equal(audience(care,actor,{...rights,assignments:[{...assignment,status:'revoked'}]},200),'withhold');
  assert.equal(audience(care,actor,rights,800),'withhold');
  assert.equal(audience(care,{...actor,actorId:care.subjectId},rights,1000),'withhold');
});
test('missing, ambiguous, future-dated or staff-entered consent grants no access',()=>{
  for(const permissions of [[],[permission,{...permission,status:'revoked'} as const],[{...permission,recordedAt:201}],
    [{...permission,consentedBy:actor.actorId}],[{...permission,caseId:'other-case'}]])
    assert.equal(audience(care,actor,{...rights,permissions},200),'withhold');
  assert.equal(audience(care,actor,{...rights,assignments:[assignment,assignment]},200),'withhold');
  assert.equal(audience(care,actor,{...rights,assignments:[{...assignment,expiresAt:200}]},200),'withhold');
});

test('consent cannot carry to a replacement assignment or precede its creation',()=>{
  for(const next of [{...assignment,assignmentId:'replacement'},{...assignment,assignmentVersion:3},
    {...assignment,assignedAt:101},{...assignment,assignedAt:201},{...assignment,assignedAt:0}]){
    assert.equal(audience(care,actor,{...rights,assignments:[next]},200),'withhold');
  }
  assert.equal(audience(care,actor,{...rights,permissions:[{...permission,assignmentVersion:1}]},200),'withhold');
  assert.equal(audience(care,actor,{...rights,permissions:[{...permission,recordedAt:90}]},200),'assigned-care');
});
