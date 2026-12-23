import {test} from 'node:test';
import assert from 'node:assert/strict';
import {exactPunchChange} from '../src/components/industry/permit-punch-mutation-receipt.ts';
const base={id:'item',title:'Outlet cover',version:4,status:'ready',data:{projectId:'job',location:'Kitchen',trade:'Electrical',instructions:'Correct cover',assigneeId:'worker',beforeEvidenceId:'first',beforeReference:'BEFORE',beforeObserved:'2027-01-02',afterEvidenceId:'last',afterReference:'AFTER',afterObserved:'2027-01-03',submittedBy:'worker',submittedAt:'2027-01-03T10:00:00Z'}};
const accept={action:'accept',expectedVersion:4,acceptance:'Actual repair accepted'};
const reviewed={...base,version:5,status:'accepted',data:{...base.data,acceptance:accept.acceptance,acceptedBy:'reviewer',acceptedAt:'2027-01-03T11:00:00Z'},reviewHistory:[{id:'decision',reviewedBy:'reviewer',status:'accepted',reviewedVersion:4,reviewNote:accept.acceptance,afterEvidenceId:'last',afterReference:'AFTER',assigneeId:'worker'}]};
test('acceptance requires exact current job, original punch, next version, proof and independent recorded decision',()=>{
 assert.equal(exactPunchChange(base,accept,[reviewed],'job'),true);
 for(const wrong of [{...reviewed,id:'other'},{...reviewed,version:6},{...reviewed,data:{...reviewed.data,projectId:'other'}},{...reviewed,data:{...reviewed.data,afterEvidenceId:'other'}},{...reviewed,data:{...reviewed.data,acceptedBy:'worker'}},{...reviewed,reviewHistory:[]}])
  assert.equal(exactPunchChange(base,accept,[wrong],'job'),false);
 assert.equal(exactPunchChange(base,accept,[reviewed,reviewed],'job'),false);
});
test('reassignment and reopen require matching new handoff or historical review, not just matching status',()=>{
 const open={...base,status:'open',data:{...base.data,afterEvidenceId:null}};
 const action={action:'reassign',expectedVersion:4,expectedAssigneeId:'worker',assigneeId:'new-worker',reason:'Crew changed'};
 const moved={...open,version:5,data:{...open.data,assigneeId:'new-worker',lastHandoffId:'handoff'},handoffs:[{id:'handoff',oldAssigneeId:'worker',newAssigneeId:'new-worker',reason:'Crew changed'}]};
 assert.equal(exactPunchChange(open,action,[moved],'job'),true);
 assert.equal(exactPunchChange(open,action,[{...moved,handoffs:[]}],'job'),false);
 const reopen={action:'reopen',expectedVersion:5,expectedAcceptanceId:'decision',reason:'Defect recurred'};
 const reopened={...reviewed,version:6,status:'rework',data:{...reviewed.data,afterEvidenceId:null,afterReference:null,afterObserved:null,submittedBy:null,submittedAt:null,acceptance:null,lastReopenId:'reopen',lastReturnedEvidenceId:'last',reviewNote:reopen.reason},reviewHistory:[...reviewed.reviewHistory,{id:'reopen',reviewedBy:'reviewer',status:'reopened',reviewedVersion:5,reviewNote:reopen.reason,acceptanceId:'decision',afterEvidenceId:'last',afterReference:'AFTER',assigneeId:'worker'}]};
 assert.equal(exactPunchChange(reviewed,reopen,[reopened],'job'),true);
 assert.equal(exactPunchChange(reviewed,reopen,[{...reopened,data:{...reopened.data,lastReturnedEvidenceId:'wrong'}}],'job'),false);
});
test('submission and return verify exact proof and current stage, never infer from generic success',()=>{
 const open={...base,status:'open',version:3,data:{...base.data,afterEvidenceId:null}};
 assert.equal(exactPunchChange(open,{action:'submit',expectedVersion:3,afterEvidenceId:'last'},[base],'job'),true);
 assert.equal(exactPunchChange(open,{action:'submit',expectedVersion:3,afterEvidenceId:'different'},[base],'job'),false);
 const returned={...base,version:5,status:'rework',data:{...base.data,afterEvidenceId:null,afterReference:null,afterObserved:null,submittedBy:null,submittedAt:null,reviewNote:'Rework edge',lastReturnedEvidenceId:'last',lastReviewedBy:'reviewer'},reviewHistory:[{id:'return',reviewedBy:'reviewer',status:'returned',reviewedVersion:4,reviewNote:'Rework edge',afterEvidenceId:'last',afterReference:'AFTER',assigneeId:'worker'}]};
 assert.equal(exactPunchChange(base,{action:'return',expectedVersion:4,reason:'Rework edge'},[returned],'job'),true);
 assert.equal(exactPunchChange(base,{action:'return',expectedVersion:4,reason:'Different note'},[returned],'job'),false);
});
