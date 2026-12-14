import assert from 'node:assert/strict';
import test from 'node:test';
import {hasExactPermitPrivateEvidencePublicationProof as allows,inspectPermitPrivateEvidenceReplay as replay,type PermitPrivateEvidenceGuardSnapshot as Snapshot}
  from './support/permit-private-evidence-publication-guard.js';

const scope={tenantId:'tenant-a',jobId:'job-a',inspectionId:'inspection-a',correctionId:'correction-a',correctionVersion:4};
const proof={...scope,assignmentId:'correction-a',assignmentVersion:4,workerId:'worker-a',evidenceId:'evidence-a',evidenceVersion:2};
const artifact={artifactId:'artifact-a',artifactVersion:1,sha256:'8'.repeat(64),validatedAs:'image/png' as const};
const receiptId='receipt-a',receiptVersion=3;
const snapshot=():Snapshot=>({
  expected:{proof,receiptId,receiptVersion},
  actor:{tenantId:scope.tenantId,userId:proof.workerId,activeMembership:true,permitAccess:'user'},
  correction:{...scope,status:'submitted',assigneeId:proof.workerId,submittedBy:proof.workerId,submittedEvidenceId:proof.evidenceId},
  assignment:{...scope,id:proof.assignmentId,version:proof.assignmentVersion,workerId:proof.workerId,state:'active'},
  evidence:{...scope,id:proof.evidenceId,version:proof.evidenceVersion,createdBy:proof.workerId,kind:'inspection_evidence',active:true},
  receipt:{...proof,...artifact,id:receiptId,version:receiptVersion,state:'held'},
  scan:{...scope,...artifact,receiptId,receiptVersion,scannerAttested:true,status:'clean'},
});
type Change=(s:Snapshot)=>void;
const deny=(cases:Record<string,Change>)=>{for(const [label,mutate] of Object.entries(cases)){
  const candidate=structuredClone(snapshot());mutate(candidate);assert.equal(allows(candidate),false,label);
}};

test('accepts only exact current named actor, proof and clean immutable scanned receipt',()=>{
  assert.equal(allows(snapshot()),true);
  const more=structuredClone(snapshot());more.actor.permitAccess='manager';
  assert.equal(allows(more),true,'a manager only when that signed user is also the exact assigned worker');
});
test('denies another signed actor, tenant or revoked/changed assignment even with a clean file',()=>deny({
  'different signed manager':s=>{s.actor.userId='some-manager';s.actor.permitAccess='manager';},
  'different signed tenant':s=>{s.actor.tenantId='tenant-z';},
  'inactive membership':s=>{s.actor.activeMembership=false;},
  'read-only role':s=>{s.actor.permitAccess='viewer';},
  'missing assignment':s=>{s.assignment=null;},
  'revoked assignment':s=>{s.assignment!.state='revoked';},
  'replaced assignment':s=>{s.assignment!.state='replaced';},
  'different worker':s=>{s.assignment!.workerId='worker-c';},
  'advanced assignment version':s=>{s.assignment!.version++;},
  'different job':s=>{s.assignment!.jobId='job-b';},
  'reopened correction':s=>{s.correction!.status='returned';},
  'advanced correction version':s=>{s.correction!.correctionVersion++;},
  'changed submitted evidence':s=>{s.correction!.submittedEvidenceId='replacement';},
  'foreign inspection evidence':s=>{s.evidence!.inspectionId='inspection-z';},
  'evidence written by other actor':s=>{s.evidence!.createdBy='worker-c';},
  'revoked evidence':s=>{s.evidence!.active=false;},
  'stale evidence version':s=>{s.evidence!.version++;},
}));
test('denies missing/revoked/stale receipt and mismatched scan, artifact or byte validation evidence',()=>deny({
  'missing receipt':s=>{s.receipt=null;},
  'stale receipt':s=>{s.receipt!.version++;},
  'revoked receipt':s=>{s.receipt!.state='revoked';},
  'receipt from another job':s=>{s.receipt!.jobId='job-b';},
  'receipt from other tenant':s=>{s.receipt!.tenantId='tenant-b';},
  'wrong evidence version':s=>{s.receipt!.evidenceVersion++;},
  'wrong scan artifact':s=>{s.scan!.artifactId='artifact-z';},
  'stale scan artifact version':s=>{s.scan!.artifactVersion++;},
  'stale scan receipt version':s=>{s.scan!.receiptVersion++;},
  'unbound scan claim':s=>{s.scan!.scannerAttested=false;},
  'altered byte digest':s=>{s.scan!.sha256='9'.repeat(64);},
  'mismatched server validity kind':s=>{s.scan!.validatedAs='sanitized_pdf';},
  'missing scan':s=>{s.scan=null;},
  'unavailable scan':s=>{s.scan!.status='unavailable';},
  'pending scan':s=>{s.scan!.status='pending';},
  'infected scan':s=>{s.scan!.status='infected';},
  'scan error':s=>{s.scan!.status='error';},
}));

test('lost response restores one exact opaque receipt; new operation and altered digest are not replays',()=>{
  const s=structuredClone(snapshot());
  const operationId='operation-a';
  const base={...s,receipt:{...s.receipt!,operationId}};
  const request={operationId,proof,sha256:artifact.sha256};
  const result={state:'replayed',receiptId,receiptVersion};
  assert.deepEqual(replay(request,base),result);
  assert.deepEqual(replay(request,base),result);
  assert.deepEqual(replay({...request,sha256:'9'.repeat(64)},base),{state:'conflict'});
  assert.deepEqual(replay({...request,operationId:'operation-b'},{...base,receipt:null,scan:null}),{state:'not_recorded'});
  assert.deepEqual(replay({...request,operationId:'operation-b'},base),{state:'withheld'});
});
test('stale or revoked assignee cannot reclaim even the same artifact and operation',()=>{
  const s=structuredClone(snapshot());
  const operationId='operation-a',base={...s,receipt:{...s.receipt!,operationId}};
  const request={operationId,proof,sha256:artifact.sha256};
  for(const stale of [
    {...base,actor:{...s.actor,userId:'other-worker'}},
    {...base,assignment:{...s.assignment!,version:5}},
    {...base,assignment:{...s.assignment!,state:'revoked' as const}},
    {...base,correction:{...s.correction!,correctionVersion:5}},
    {...base,receipt:{...base.receipt,state:'revoked' as const}},
    {...base,receipt:{...base.receipt,version:receiptVersion+1}},
    {...base,scan:{...s.scan!,status:'unavailable' as const}},
    {...base,scan:{...s.scan!,sha256:'9'.repeat(64)}},
    {...base,actor:{...s.actor,userId:'other-worker'},receipt:null,scan:null},
  ])assert.deepEqual(replay(request,stale),{state:'withheld'});
  const newProof={...proof,correctionVersion:5,assignmentVersion:5};
  const moved={...base,correction:{...s.correction!,correctionVersion:5},assignment:{...s.assignment!,correctionVersion:5,version:5}};
  assert.deepEqual(replay({...request,proof:newProof},moved),{state:'withheld'},'new assignment cannot reclaim the older receipt or scan');
});
