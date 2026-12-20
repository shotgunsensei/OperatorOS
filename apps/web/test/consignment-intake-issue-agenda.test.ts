import test from 'node:test';
import assert from 'node:assert/strict';
import {buildIntakeIssueAgenda} from '../src/components/industry/consignment-intake-issue-agenda.ts';
const record=(id:string,kind:string,status:string,data:Record<string,unknown>,version=1,tenantId='shop')=>({id,kind,status,data,version,tenantId});
const stock=record('item','stock_item','received',{sku:'ISSUE-01',batchIntakeId:'batch',askingPriceCents:2101,batchCondition:'good',batchCategory:'Home'},2);
const batch=record('batch','batch_intake','recorded',{reference:'BATCH-A',receivedOn:'2026-12-14',itemCount:1,
 receiptRows:JSON.stringify([{id:'item',sku:'ISSUE-01',condition:'good',category:'Home',askingCents:2101}])});
const review=record('review','intake_review','recorded',{batchId:'batch',batchVersion:1,recordedRows:JSON.stringify([
 {id:'item',sku:'ISSUE-01',version:1,result:'damaged'},
])});
const retained=record('retained','intake_floor_resolution','recorded',{handoffId:'review',handoffVersion:1,
 stockId:'item',stockVersion:2,sku:'ISSUE-01',expectedFinding:'damaged',decision:'retain_received',
 verified:true,batchId:'batch',originalObservedVersion:1,originalBatchVersion:1,retainedReason:'condition_unresolved'});
const request=(rows=[batch,review,stock])=>buildIntakeIssueAgenda('shop',rows);
test('exact sealed issue opens current review and distinguishes durable retained evidence',()=>{
 const agenda=request();
 assert.equal(agenda.issues.length,1);
 assert.equal(agenda.issues[0].stock.id,'item');
 assert.equal(agenda.issues[0].finding,'damaged');
 assert.equal(agenda.issues[0].retained,false);
 assert.equal(request([batch,review,stock,retained]).issues[0].retained,true);
 assert.equal(request([batch,review,stock,{...retained,data:{...retained.data,stockVersion:1}}]).issues[0].retained,false);

});
test('ambiguous or mismatched batch and current stock facts never expose a resolved issue action',()=>{
 for(const rows of [
   [batch,review,{...stock,status:'on_floor'}],[batch,review,{...stock,tenantId:'other'}],
   [batch,review,{...stock,data:{...stock.data,askingPriceCents:2102}}],
   [batch,review,stock,{...stock,id:'hidden-old',status:'sold'}],
   [batch,review,{...review,id:'duplicated-review'},stock],
   [batch,{...review,data:{...review.data,batchVersion:2}},stock],
 ])assert.equal(request(rows).issues.length,0);
 assert.equal(request([batch,review,{...stock,status:'on_floor'}]).withheld,1);
});

test('only a verified release matching the progressed stock can close an agenda issue',()=>{
 const after={...stock,status:'on_floor',version:3};
 const release=record('release','intake_floor_resolution','recorded',{handoffId:'review',handoffVersion:1,
  stockId:'item',stockVersion:2,sku:'ISSUE-01',expectedFinding:'damaged',verified:true,batchId:'batch',
  originalObservedVersion:1,resultingVersion:3});
 assert.deepEqual(request([batch,review,after,retained,release]),{issues:[],withheld:0});
 for(const extra of [{decision:null},{decision:'other'},{verified:false},{batchId:'other-batch'},{originalObservedVersion:2},{resultingVersion:4}])
  assert.deepEqual(request([batch,review,after,{...release,data:{...release.data,...extra}}]),{issues:[],withheld:1});
 assert.deepEqual(request([batch,review,stock,release]),{issues:[],withheld:1});
 assert.deepEqual(request([batch,review,after,release,{...release,id:'duplicate-release'}]),{issues:[],withheld:1});
 assert.deepEqual(request([batch,review,stock,retained,{...retained,id:'duplicate-retained'}]),{issues:[],withheld:1});
});
