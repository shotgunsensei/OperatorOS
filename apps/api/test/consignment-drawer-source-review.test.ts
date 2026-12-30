import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {verifyConsignmentDrawerSources,readConsignmentDrawerJournal,consignmentDrawerJournalCsv,dailyDrawerEvidence} from '../src/lib/industry/consignment-drawer-source-review.js';
const actor='11111111-1111-4111-8111-111111111111',receipt='22222222-2222-4222-8222-222222222222',shift='33333333-3333-4333-8333-333333333333';
const date='2026-12-13';
const digest=createHash('sha256').update(JSON.stringify([[receipt,3226]])).digest('hex');
const close={createdByUserId:actor,data:{shiftId:shift,shiftOn:date,closedOn:date,receiptDigest:digest,openingCents:1000,recordedCashCents:3226,
 expectedCents:4226,countedCents:4220,varianceCents:-6,receiptCount:1}};
const original={id:shift,createdByUserId:actor,status:'closed',data:{shiftOn:date,openingCents:1000}};
const cash={id:receipt,createdByUserId:actor,status:'recorded',data:{drawerShiftId:shift,recordedOn:date,tenderMethod:'cash',
 recordedTenderCents:3226,tenderReference:'SYNTH-EXACT-CASH',privateAccount:'exclude'}};
test('sealed drawer can prove exact retained cash and original tender reference only',()=>{
 const verified=verifyConsignmentDrawerSources(close,original,[cash]);
 assert.equal(verified.status,'verified');
 assert.deepEqual(verified.lines,[{id:receipt,recordedOn:date,tenderReference:'SYNTH-EXACT-CASH',cents:3226}]);
 assert.equal(verifyConsignmentDrawerSources(close,original,[]).missingCount,1);
 for(const r of [{...cash,createdByUserId:receipt},{...cash,data:{...cash.data,recordedTenderCents:3225}},
   {...cash,data:{...cash.data,tenderMethod:'external_card'}}]){
   const mismatch=verifyConsignmentDrawerSources(close,original,[r]);
   assert.equal(mismatch.status,'source_mismatch');
   assert.deepEqual(mismatch.lines,[]);
 }
 assert.equal(verifyConsignmentDrawerSources(close,undefined,[cash]).status,'shift_unavailable');
 assert.equal(verifyConsignmentDrawerSources(close,original,[{...cash,data:{...cash.data,tenderReference:'private@example.test'}}]).lines[0]?.tenderReference,null);
});

test('sealed cash journal verifies native immutable line snapshots, excludes unproven financial categories and pins cents',()=>{
 const vclose={...close,id:'44444444-4444-4444-8444-444444444444',version:1};
 const vshift={...original,version:2};
 const source={...cash,version:1,data:{...cash.data,proceedsCents:3101,externalTaxCents:125,itemCount:1,
  itemRefs:JSON.stringify([{id:actor,version:2,askingCents:3101}]),
  receiptLines:JSON.stringify([{id:actor,title:'Private item title',sku:'Private-SKU',proceedsCents:3101}])}};
 const verified=readConsignmentDrawerJournal(vclose,vshift,[source])!;
 assert.ok(verified);
 assert.deepEqual(verified.preview.totals,{saleBasisCents:3101,externalTaxCents:125,cashTenderCents:3226,itemCount:1,receiptCount:1,
  openingCents:1000,expectedCents:4226,countedCents:4220,varianceCents:-6});
 assert.deepEqual(verified.preview.exclusions,{discount:'not_captured',refund:'not_in_scope',externalCard:'not_in_scope',
  consignorLiability:'not_attributed',fees:'not_attributed',bankSettlement:'not_verified'});
 const csv=consignmentDrawerJournalCsv(verified);
 for(const secret of ['SYNTH-EXACT-CASH','Private item title','Private-SKU','privateAccount',actor])assert.ok(!csv.includes(secret));
 assert.ok(csv.includes(verified.preview.journalDigest));
 assert.ok(csv.includes(',3101,125,3226,1000,4226,4220,-6,'));
 for(const wrong of [{...source,version:2},{...source,data:{...source.data,proceedsCents:3100,externalTaxCents:126}},
  {...source,data:{...source.data,tenderMethod:'external_card'}},{...source,data:{...source.data,itemRefs:'[]'}}])
  assert.equal(readConsignmentDrawerJournal(vclose,vshift,[wrong]),null);
 assert.equal(readConsignmentDrawerJournal(vclose,vshift,[]),null);
 assert.equal(readConsignmentDrawerJournal(vclose,{...vshift,createdByUserId:receipt},[source]),null);
 // Different exact breakdown keeping the original cash seal must create a
 // different journal pin, so a preview cannot authorize a later export.
 const changed={...source,data:{...source.data,proceedsCents:3100,externalTaxCents:126,
  itemRefs:JSON.stringify([{id:actor,version:2,askingCents:3100}]),receiptLines:JSON.stringify([{id:actor,proceedsCents:3100}])}};
 assert.notEqual(readConsignmentDrawerJournal(vclose,vshift,[changed])?.preview.journalDigest,verified.preview.journalDigest);
});

test('day proof rejects orphan or duplicate drawer evidence and never hides a shortage in an overage',()=>{
 const vclose={...close,id:'44444444-4444-4444-8444-444444444444',status:'closed',version:1};
 const vshift={...original,version:2};
 const source={...cash,version:1,data:{...cash.data,proceedsCents:3101,externalTaxCents:125,itemCount:1,itemRefs:JSON.stringify([{id:actor,version:2,askingCents:3101}]),receiptLines:JSON.stringify([{id:actor,proceedsCents:3101}])}};
 const ready=dailyDrawerEvidence(actor,date,[vshift],[vclose],[source]);assert.equal(ready.complete,true);assert.equal(ready.totals?.shortageCents,6);assert.equal(ready.totals?.overageCents,0);
 const wrong={...source,data:{...source.data,recordedTenderCents:3225}};
 for(const out of [dailyDrawerEvidence(actor,date,[vshift],[vclose],[wrong]),dailyDrawerEvidence(actor,date,[vshift],[vclose,vclose],[source]),dailyDrawerEvidence(actor,date,[],[vclose],[source])]){assert.equal(out.complete,false);assert.equal(out.totals,null);assert.equal(out.digest,null);}
});
