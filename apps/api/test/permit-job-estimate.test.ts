import assert from 'node:assert/strict';
import test from 'node:test';
import {constructionContract} from '../src/lib/industry/construction.js';

const estimate=constructionContract.job_estimate;
const draft={projectId:'f3afb930-3390-45e4-84a3-cb57da25cc22',scope:'Door replacement, painting excluded',
  laborCents:'31000',materialCents:'22025',allowanceCents:'5000',validThrough:'2026-12-18',
  presentedOn:'',decidedOn:'',decisionBy:'',approvalRef:''};
const state=(status:string,input=draft)=>({status,data:estimate.parse(input)});
const presented={...draft,presentedOn:'2026-12-13'};
const accepted={...presented,decidedOn:'2026-12-16',decisionBy:'Example project owner',approvalRef:'SYN-QU-010'};
test('a manager can record presentation and acceptance while preserving exact terms',()=>{
  assert.equal(estimate.managerOnly,true);
  assert.deepEqual(estimate.parent,{kind:'project',field:'projectId'});
  assert.deepEqual(estimate.transitions.draft,['presented']);
  const before=state('presented',presented);
  assert.doesNotThrow(()=>estimate.validateState(before,state('draft')));
  const final=state('accepted',accepted);
  assert.doesNotThrow(()=>estimate.validateState(final,before));
  for(const changed of [{...accepted,laborCents:'40000'},{...accepted,scope:'New price scope'}]){
    assert.throws(()=>estimate.validateState(state('accepted',changed),before),/locked/);
  }
  assert.throws(()=>estimate.validateState(final,final),/locked/);
});
test('estimate rejects fabricated methods, decimals in cents, expired approval and bundled decisions',()=>{
  assert.throws(()=>state('draft',{...draft,laborCents:'310.00'}),/FIELDS_INVALID/);
  assert.throws(()=>state('draft',{...draft,discountCents:'1'} as typeof draft),/FIELDS_INVALID/);
  assert.throws(()=>estimate.validateState(state('draft',{...draft,laborCents:'0',materialCents:'0',allowanceCents:'0'}),undefined),/total/);
  const before=state('presented',presented);
  assert.throws(()=>estimate.validateState(state('accepted',{...accepted,decidedOn:'2026-12-19'}),before),/decision date/);
  assert.throws(()=>estimate.validateState(state('accepted',{...accepted,approvalRef:''}),before),/decision date/);
  assert.throws(()=>estimate.validateState(state('presented',{...presented,decisionBy:'Unexpected'}),state('draft')),/decision details/);
});
test('input is computed as exact cents and estimates are excluded from the turnover packet',async()=>{
  const {estimateDollarsToCents,estimateTotalCents,projectSource,turnoverPacket}=await import('../../web/src/components/industry/field-service-reports.js');
  assert.equal(estimateDollarsToCents('0.01'),'1');
  assert.equal(estimateDollarsToCents('220.25'),'22025');
  assert.equal(estimateTotalCents(draft),58025);
  assert.throws(()=>estimateDollarsToCents('3.007'),/two decimal places/);
  assert.throws(()=>estimateDollarsToCents('1e2'),/two decimal places/);
  const base={tenantId:'first',status:'recorded',version:1,updatedAt:'2026-12-15T00:00:00Z'};
  const project={...base,id:draft.projectId,kind:'project',title:'Example project',data:{}};
  const records=[{...base,id:'estimate',kind:'job_estimate',title:'Confidential estimate',data:accepted},
    {...base,id:'other-estimate',tenantId:'neighbor',kind:'job_estimate',title:'Other tenant',data:accepted}];
  assert.deepEqual(projectSource(project,records).estimates.map(row=>row.id),['estimate']);
  assert.doesNotMatch(turnoverPacket(project,records,'2026-12-15T00:00:00Z'),/Confidential|SYN-QU-010|Other tenant/);
});
