import assert from 'node:assert/strict';
import test from 'node:test';
import {confirmsWarrantyAcceptance} from '../src/components/industry/permit-warranty-acceptance-receipt.ts';

const projectId='project',claimId='claim',actor='review-manager',tech='technician';
const proof={
  projectId,claimId,assigneeId:tech,startsAt:'2026-12-23T14:00:00.000Z',endsAt:'2026-12-23T15:00:00.000Z',
  arrivedAt:'2026-12-23T14:00:00.000Z',arrivedBy:tech,repairSummary:'Repaired mounting bracket',
  proofReference:'PROOF-100',proofSubmittedAt:'2026-12-23T14:30:00.000Z',proofSubmittedBy:tech,
};
const original={id:'visit',status:'proof_submitted',version:3,reviewActorId:actor,canAccept:true,data:proof};
const attempt={action:'accept',expectedVersion:3,ackReference:'EXTERNAL-ACK-200',ackDate:'2026-12-23'};
const accepted={id:'visit',status:'accepted',version:4,reviewActorId:actor,canAccept:false,
  data:{...proof,ackReference:attempt.ackReference,ackDate:attempt.ackDate,acceptedBy:actor,acceptedAt:'2026-12-23T14:45:00.000Z'}};
const exact=(rows:unknown,originalRow=original,cmd=attempt)=>
  confirmsWarrantyAcceptance(rows,originalRow,cmd,projectId,claimId);

test('only the original independent manager’s exact acceptance advances the visit',()=>{
 assert.equal(exact([accepted]),true);
 for(const mismatch of [
  {...accepted,id:'other-visit'}, {...accepted,version:3}, {...accepted,version:5}, {...accepted,status:'reopened'},
  {...accepted,reviewActorId:'other-reviewer'}, {...accepted,reviewActorId:undefined},
 ]) assert.equal(exact([mismatch]),false);
 for(const patch of [
  {projectId:'other-job'},{claimId:'other-claim'},{assigneeId:'other-tech'}, {acceptedBy:tech},{acceptedBy:'other-reviewer'},
  {ackDate:'2026-12-24'},{ackReference:'OTHER-ACK'}, {acceptedAt:'not-a-date'},
  {arrivedAt:'2026-12-23T14:01:00.000Z'},{proofReference:'other-proof'},
  {proofSubmittedAt:'2026-12-23T14:31:00.000Z'},{proofSubmittedBy:'other-tech'},{repairSummary:'Different repair'},
  {startsAt:'2026-12-23T16:00:00.000Z'}, {endsAt:'2026-12-23T17:00:00.000Z'},
 ]) assert.equal(exact([{...accepted,data:{...accepted.data,...patch}}]),false,JSON.stringify(patch));
});
test('malformed, duplicate and missing results cannot confirm acceptance',()=>{
 for(const value of [undefined,null,{},[],[null],[{...accepted,data:null}],[accepted,accepted],[{...accepted,data:undefined}]])
  assert.equal(exact(value),false);
});
test('acceptance must begin from the current authorized submitted proof',()=>{
 assert.equal(exact([accepted],{...original,reviewActorId:tech}),false);
 assert.equal(exact([accepted],{...original,canAccept:false}),false);
 assert.equal(exact([accepted],{...original,version:2}),false);
 assert.equal(exact([accepted],{...original,status:'assigned'}),false);
 assert.equal(exact([accepted],original,{...attempt,expectedVersion:2}),false);
 assert.equal(exact([accepted],original,{...attempt,ackReference:'OTHER-ACK'}),false);
});
