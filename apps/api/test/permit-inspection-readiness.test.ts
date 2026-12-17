import assert from 'node:assert/strict';
import test from 'node:test';
import {createReadinessPreview} from '../src/lib/industry/construction-inspection-readiness.js';
const worker='worker', other='other', inspection='inspection';
const row=(id:string,kind:string,data:Record<string,unknown>,createdAt:string,creator='manager',status='recorded')=>
  ({id,kind,data,creator,createdAt,version:1,status});
const failed=row('failure','inspection_attempt',{inspectionId:inspection,outcome:'corrections_required',occurred:'2026-12-13',reference:'FAIL-1'},'2026-12-13T12:00:00.000001Z');
const proof=row('proof','inspection_evidence',{inspectionId:inspection,category:'photo_reference',observed:'2026-12-13',reference:'PHOTO-1'},'2026-12-13T12:00:00.000002Z',worker);
const assigned=row('correction','correction',{failureId:failed.id,assigneeId:worker},'2026-12-13T12:00:00.000000Z','manager','assigned');
const submitted={...assigned,status:'submitted',version:2,data:{...assigned.data,evidenceId:proof.id,submittedBy:worker}};
const head={tenantId:'tenant',projectId:'job',inspectionId:inspection,inspectionVersion:1,permitId:'permit',permitVersion:1};
test('missing or wrong worker proof is visible; only a separate active receiver can review exact submitted proof',()=>{
  const safe=(reviewerId:string,rows:typeof failed[],eligible=true)=>createReadinessPreview(head,reviewerId,rows,eligible);
  assert.equal(safe(other,[failed]).state,'assignment_required');
  assert.equal(safe(other,[failed,assigned]).state,'proof_required');
  assert.equal(safe(other,[failed,submitted,{...proof,creator:other}]).state,'proof_required');
  assert.equal(safe(other,[failed,submitted,proof],false).state,'assignment_inactive');
  assert.equal(safe(worker,[failed,submitted,proof]).state,'independent_reviewer_required');
  const ready=safe(other,[failed,submitted,proof]);assert.equal(ready.state,'reviewable');
  assert.match(ready.sha256??'',/^[a-f0-9]{64}$/);
  assert.notEqual(ready.sha256,safe(other,[failed,submitted,{...proof,version:2}]).sha256);
  assert.notEqual(ready.sha256,safe(other,[failed,{...submitted,version:3},proof]).sha256);
  assert.equal(safe(other,[failed,submitted,proof,{...failed,id:'passed',createdAt:'2026-12-13T12:00:00.000003Z',
    data:{...failed.data,outcome:'passed'}}]).state,'authority_outcome_recorded');
});