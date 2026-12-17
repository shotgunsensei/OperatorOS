import assert from 'node:assert/strict';
import test from 'node:test';
import { applyConsignmentSaleReturn, applyConsignmentStockHold, consignmentContract, consignmentPeriod, prepareConsignmentPayoutLines, snapshotConsignmentPeriod, validateClosedSaleAdjustment, validateConsignmentCustodyDates, validateConsignmentPayoutRecorded, validateRecordedConsignmentTender } from '../src/lib/industry/consignment.js';
import { propertyContract } from '../src/lib/industry/property.js';

const stock = consignmentContract.stock_item;
const intake = {consignorId:'consignor-1',sku:'S-91',askingPriceCents:10049,consignorShareBps:6_025,saleCents:null,saleDate:null,settledDate:null,settlementReference:null};
const sale = {...intake,saleCents:9501,saleDate:'2026-12-04'};

test('consignment links inventory to consignor and records a sale and external settlement with immutable facts', () => {
  assert.equal(stock.parent.kind,'consignor');
  assert.deepEqual(stock.transitions.on_floor,['sold','returned','held','withdrawn']);
  assert.deepEqual(stock.transitions.sold,['settled','sale_returned']);
  stock.validateState({ status:'received',data:stock.parse(intake) });
  stock.validateState({ status:'sold',data:stock.parse(sale) },{status:'on_floor',data:intake});
  stock.validateState({ status:'settled',data:stock.parse({...sale,settledDate:'2026-12-05',settlementReference:'CHECK-BATCH-7'}) },{status:'sold',data:sale});
  assert.throws(()=>stock.validateState({status:'settled',data:stock.parse({...sale,saleCents:5000,settledDate:'2026-12-05',settlementReference:'receipt'})},{status:'sold',data:sale}),/Recorded sale facts/);
});

test('consignment rejects incomplete sale/settlement, impossible dates, fractional cents and unknown input', () => {
  assert.throws(()=>stock.validateState({status:'sold',data:stock.parse(intake)}),/Enter the sale date/);
  assert.throws(()=>stock.validateState({status:'settled',data:stock.parse({...sale,settledDate:'2026-12-03',settlementReference:'receipt'})}),/settlement date on or after/);
  assert.throws(()=>stock.parse({...sale,saleDate:'2026-02-30'}),/DATE_INVALID/);
  assert.throws(()=>stock.parse({...sale,saleCents:99.9}),/FIELDS_INVALID/);
  assert.throws(()=>stock.parse({...sale,paymentMethod:'outside scope'}),/FIELDS_INVALID/);
});

test('consignor agreement revision and its intake snapshot cannot be rewritten',()=>{
  const agreement=consignmentContract.consignor_agreement;
  const data=agreement.parse({consignorId:'consignor-1',effectiveOn:'2026-12-14',consignorShareBps:6500});
  assert.equal(agreement.managerWriteOnly,true);
  assert.equal(agreement.parent.field,'consignorId');
  assert.throws(()=>agreement.parse({...data,consignorShareBps:10001}),/FIELDS_INVALID/);
  assert.throws(()=>agreement.parse({...data,effectiveOn:'2026-02-30'}),/DATE_INVALID/);
  assert.throws(()=>agreement.validateState({status:'recorded',data},{status:'recorded',data}),/immutable/);
  const pinned=stock.parse({...intake,agreementId:'agreement-1',agreementEffectiveOn:'2026-12-14'});
  stock.validateState({status:'on_floor',data:pinned},{status:'received',data:pinned});
  assert.throws(()=>stock.validateState({status:'received',data:{...pinned,consignorShareBps:5500}},{status:'received',data:pinned}),/frozen/);
  assert.throws(()=>stock.validateState({status:'on_floor',data:{...pinned,agreementId:'other'}},{status:'received',data:pinned}),/frozen/);
  assert.throws(()=>stock.validateState({status:'on_floor',data:{...intake,consignorShareBps:0}},{status:'received',data:intake}),/frozen/);
});

test('single stock hold prevents another staff account from logging a sale and requires explicit expiry release',()=>{
  const now=Date.parse('2026-12-15T09:00:00Z');
  const available={status:'on_floor',data:intake}, held={status:'held',data:stock.parse(intake)};
  applyConsignmentStockHold(held,available,'clerk-A',now);
  stock.validateState(held,available);
  assert.equal(held.data.holdUntil,'2026-12-15T09:15:00.000Z');
  assert.throws(()=>applyConsignmentStockHold({status:'sold',data:{...sale}},held,'clerk-B',now),/Another register/);
  assert.throws(()=>applyConsignmentStockHold({status:'sold',data:{...sale}},held,'clerk-A',now+900_000),/expired/);
  const recorded={status:'sold',data:{...sale,...held.data,saleCents:9501,saleDate:'2026-12-15'}};
  applyConsignmentStockHold(recorded,held,'clerk-A',now+1000);
  stock.validateState(recorded,held);
  assert.equal(Object.hasOwn(recorded.data,'holdUntil'),false);
  const release={status:'on_floor',data:{...held.data}};
  applyConsignmentStockHold(release,held,'clerk-B',now+900_000);
  stock.validateState(release,held);
  assert.equal(Object.hasOwn(release.data,'holdBy'),false);
});

test('full external refund preserves the original sale and reverses its exact outstanding split',()=>{
  const current={status:'sold',data:sale};
  const data=stock.parse({...sale,returnDate:'2026-12-05',saleReceiptReference:'SALE-36.1',refundReceiptReference:'REFUND-5.1',
    returnDisposition:'quarantine',refundedItemCents:9501});
  const next={status:'sale_returned',data};
  assert.throws(()=>applyConsignmentSaleReturn({status:next.status,data:{...data,refundedItemCents:9500}},current,'2026-12-05'),/full refund/);
  assert.throws(()=>applyConsignmentSaleReturn({status:next.status,data:{...data,returnDate:'2026-12-03'}},current,'2026-12-05'),/refund date/);
  assert.throws(()=>applyConsignmentSaleReturn({status:next.status,data:{...data,refundReceiptReference:'sale-36.1'}},current,'2026-12-05'),/distinct references/);
  assert.throws(()=>applyConsignmentSaleReturn(next,{...current,status:'settled'},'2026-12-05'),/unsettled sale/);
  applyConsignmentSaleReturn(next,current,'2026-12-05');
  stock.validateState(next,current);
  assert.equal(next.data.saleCents,9501);
  assert.equal(next.data.returnConsignorCents,5724);
  assert.equal(next.data.returnShopCents,3777);
  assert.throws(()=>stock.validateState(next,next),/cannot be rewritten/);
});

test('closed period separates opening, period sale/pay/refund, and preserves historical balance after later payout',()=>{
  const facts=[
    {id:'a',status:'settled',data:{...sale,saleDate:'2026-10-18',saleCents:1000,consignorShareBps:6000,settledDate:'2026-11-02'}},
    {id:'b',status:'sale_returned',data:{...sale,saleDate:'2026-11-07',saleCents:3000,consignorShareBps:6000,returnDate:'2026-11-08',returnConsignorCents:1800}},
    {id:'c',status:'sold',data:{...sale,saleDate:'2026-11-28',saleCents:2000,consignorShareBps:6000}},
  ];
  const closed=snapshotConsignmentPeriod('2026-11',facts);
  assert.deepEqual(closed.totals,{periodStart:'2026-11-01',periodThrough:'2026-11-30',openingCents:600,salePayableCents:3000,
    recordedPaidCents:600,recordedReturnCents:1800,closingCents:1200,saleCount:2,paidCount:1,refundCount:1,adjustmentCents:0,adjustmentCount:0});
  const later=[...facts.slice(0,2),{...facts[2],status:'settled',data:{...facts[2].data,settledDate:'2026-12-03'}}];
  assert.deepEqual(snapshotConsignmentPeriod('2026-11',later),closed);
  assert.equal(snapshotConsignmentPeriod('2026-12',later).totals.closingCents,0);
  assert.equal(consignmentPeriod('2024-02').through,'2024-02-29');
  assert.throws(()=>consignmentPeriod('2026-13'),/DATE_INVALID/);
});

test('later signed correction does not affect source close and can carry a credit forward',()=>{
  const source={consignorId:'consignor-1',periodStart:'2026-12-01',periodThrough:'2026-12-31'};
  const original={...sale,saleDate:'2026-12-04',settledDate:'2026-12-05',consignorShareBps:6000,saleCents:1000};
  const signed={adjustmentCents:-123,externalDate:'2026-12-10',effectiveOn:'2027-01-01'};
  assert.equal(validateClosedSaleAdjustment(signed,source,original,'2027-01-15'),600);
  assert.throws(()=>validateClosedSaleAdjustment({...signed,adjustmentCents:601},source,original,'2027-01-15'),/cannot exceed/);
  assert.throws(()=>validateClosedSaleAdjustment({...signed,externalDate:'2026-12-03'},source,original,'2027-01-15'),/evidence date/);
  assert.throws(()=>validateClosedSaleAdjustment(signed,{...source,consignorId:'other'},original,'2027-01-15'),/closed statement/);
  const facts=[{id:'sale-1',status:'settled',data:original}];
  const corrections=[{id:'adj-1',data:signed}];
  assert.deepEqual(snapshotConsignmentPeriod('2026-12',facts,corrections),snapshotConsignmentPeriod('2026-12',facts));
  assert.equal(snapshotConsignmentPeriod('2027-01',facts,corrections).totals.adjustmentCents,-123);
  assert.equal(snapshotConsignmentPeriod('2027-01',facts,corrections).totals.closingCents,-123);
  assert.equal(snapshotConsignmentPeriod('2027-02',facts,corrections).totals.openingCents,-123);
});

test('withdrawal never auto-donates; witnessed pickup and authorized donation need distinct evidence',()=>{
  const after={...intake,custodyCause:'expiry_reviewed',noticeSentOn:'2026-12-01',noticeReference:'N-10',pickupDueOn:'2026-12-05'};
  const withdrawn={status:'withdrawn',data:stock.parse(after)};
  stock.validateState(withdrawn,{status:'on_floor',data:intake});
  assert.deepEqual(stock.transitions.withdrawn,['picked_up','donated']);
  assert.throws(()=>validateConsignmentCustodyDates(withdrawn,'2026-11-30'),/notice already sent/);
  const transfer={...after,handoffOn:'2026-12-03',handoffReference:'H-11',handoffRecipient:'Custody receipt party'};
  stock.validateState({status:'picked_up',data:stock.parse(transfer)},withdrawn);
  const consent={...transfer,donationAuthorization:'A-12'};
  assert.throws(()=>stock.validateState({status:'donated',data:stock.parse(consent)},withdrawn),/after the deadline/);
  const late={...consent,handoffOn:'2026-12-06'};
  const donated={status:'donated',data:stock.parse(late)};
  stock.validateState(donated,withdrawn);
  assert.throws(()=>validateConsignmentCustodyDates(donated,'2026-12-05'),/handoff already completed/);
  assert.throws(()=>stock.validateState({status:'donated',data:stock.parse({...late,donationAuthorization:'H-11'})},withdrawn),/distinct/);
  assert.throws(()=>stock.validateState({status:'donated',data:stock.parse({...late,custodyCause:'recall'})},
    {status:'withdrawn',data:stock.parse({...after,custodyCause:'recall'})}),/Recalled stock/);
  assert.throws(()=>stock.validateState(donated,donated),/cannot be rewritten/);
});

test('persisted POS evidence validates canonical mapping and server-recomputed aggregates',()=>{
  const proof={sourceSha256:'f'.repeat(64),mappingVersion:'normalized-pos-v1',evidenceA:'M+00002sU+000000D+000000C+000000',
    evidenceB:'',evidenceC:'',evidenceD:'',totalRows:4,reviewed:1,duplicates:1,conflicts:1,invalid:0,unresolved:1,saleBasisCents:100,refundBasisCents:0};
  const contract=consignmentContract.pos_evidence_review;
  assert.deepEqual(contract.parse(proof),proof);
  assert.throws(()=>contract.parse({...proof,saleBasisCents:101}),/EVIDENCE_INVALID/);
  assert.throws(()=>contract.parse({...proof,mappingVersion:'unreviewed'}),/EVIDENCE_INVALID/);
  assert.throws(()=>contract.parse({...proof,evidenceA:proof.evidenceA.replace('U+000000','U+000001')}),/EVIDENCE_INVALID/);
  assert.throws(()=>contract.parse({...proof,rawFile:'reference,person'}),/FIELDS_INVALID/);
  assert.throws(()=>contract.validateState({status:'recorded',data:proof},{status:'recorded',data:proof}),/cannot be rewritten/);
});

test('external tender cart uses per-line versions, exact totals, and a canonical one-of-one basket',()=>{
  const a={id:'11111111-1111-4111-8111-111111111111',version:3,askingCents:1100};
  const b={id:'22222222-2222-4222-8222-222222222222',version:7,askingCents:2001};
  const command={tenderReference:' SYNTH-CASH-11 ',tenderMethod:'cash',recordedOn:'2026-12-05',itemRefs:JSON.stringify([b,a]),
    externalTaxCents:249,recordedTenderCents:3350};
  const parsed=consignmentContract.recorded_cart.parse(command);
  assert.equal(parsed.tenderReference,'SYNTH-CASH-11');
  assert.deepEqual(JSON.parse(String(parsed.itemRefs)),[a,b]);
  assert.throws(()=>consignmentContract.recorded_cart.parse({...command,itemRefs:JSON.stringify([a,a])}),/FIELDS_INVALID/);
  validateRecordedConsignmentTender(parsed,3101);
  assert.throws(()=>validateRecordedConsignmentTender({...parsed,recordedTenderCents:3349},3101),/tender must equal/);
});

test('closed-statement worksheet requires exact live itemized shares and actual full payment evidence',()=>{
  const a={id:'a',status:'sold',data:{...sale,saleCents:1001}},b={id:'b',status:'sold',data:{...sale,saleCents:2000}};
  assert.deepEqual(prepareConsignmentPayoutLines([b,a],1808),{total:1808,payouts:[{id:'a',consignorCents:603},{id:'b',consignorCents:1205}]});
  assert.throws(()=>prepareConsignmentPayoutLines([a,b],1809),/exact closed balance/);
  assert.throws(()=>prepareConsignmentPayoutLines([{...a,status:'settled'},b],1808),/no longer unpaid/);
  validateConsignmentPayoutRecorded('2026-11-30','2026-12-06','2026-12-07',1808,1808);
  assert.throws(()=>validateConsignmentPayoutRecorded('2026-11-30','2026-11-30','2026-12-07',1808,1808),/actual external payout date/);
  assert.throws(()=>validateConsignmentPayoutRecorded('2026-11-30','2026-12-06','2026-12-07',1808,1807),/amount exactly/);
});

const jobs=propertyContract.maintenance;
const report={unitId:'unit-1',category:'plumbing',priority:'urgent',description:'Repair basement water supply',dueDate:'2026-12-05',assignee:null,scheduledDate:null,resolution:null,reviewNote:null};
const assigned={...report,assignee:'Holt Plumbing'};
const scheduled={...assigned,scheduledDate:'2026-12-05'};
const review={...scheduled,resolution:'Replaced valve and checked for drips.'};

test('property links work to a unit and requires assignment, appointment, completion, and explicit review', () => {
  assert.equal(jobs.parent.kind,'unit');
  assert.deepEqual(jobs.transitions,{reported:['assigned'],assigned:['scheduled'],scheduled:['awaiting_acceptance'],awaiting_acceptance:['accepted','scheduled'],accepted:[]});
  jobs.validateState({status:'reported',data:jobs.parse(report)});
  jobs.validateState({status:'assigned',data:jobs.parse(assigned)});
  jobs.validateState({status:'scheduled',data:jobs.parse(scheduled)});
  jobs.validateState({status:'awaiting_acceptance',data:jobs.parse(review)});
  jobs.validateState({status:'accepted',data:jobs.parse({...review,reviewNote:'Discharge verified with vendor.'})});
  jobs.validateState({status:'scheduled',data:jobs.parse({...scheduled,reviewNote:'Check downstream fitting.'})},{status:'awaiting_acceptance',data:review});
});

test('property rejects blank assignee, premature resolution and incomplete acceptance or return', () => {
  assert.throws(()=>jobs.validateState({status:'assigned',data:jobs.parse(report)}),/responsible staff member/);
  assert.throws(()=>jobs.validateState({status:'scheduled',data:jobs.parse(assigned)}),/scheduled work date/);
  assert.throws(()=>jobs.validateState({status:'awaiting_acceptance',data:jobs.parse(scheduled)}),/what was completed/);
  assert.throws(()=>jobs.validateState({status:'accepted',data:jobs.parse(review)}),/Write a review note/);
  assert.throws(()=>jobs.validateState({status:'scheduled',data:jobs.parse(scheduled)},{status:'awaiting_acceptance',data:review}),/Write a review note/);
  assert.throws(()=>jobs.validateState({status:'assigned',data:jobs.parse({...assigned,unitId:'unit-2'})},{status:'reported',data:report}),/cannot be moved/);
});
