import assert from 'node:assert/strict';
import {test} from 'node:test';
import {snapshotConsignmentPeriod} from '../src/lib/industry/consignment.js';
import {consignmentPeriodSourceDigest as digest,proveConsignmentRollForward as prove} from '../src/lib/industry/consignment-roll-forward.js';

const ids={tenantId:'tenant-fixture',consignorId:'consignor-fixture'},month='2026-11';
const ledger=[
  {id:'prior',status:'sold',data:{saleDate:'2026-10-16',saleCents:1001,consignorShareBps:6000}},
  {id:'payout',status:'settled',data:{saleDate:'2026-10-04',saleCents:500,consignorShareBps:6000,settledDate:'2026-11-06'}},
  {id:'return',status:'sale_returned',data:{saleDate:'2026-11-07',saleCents:1200,consignorShareBps:6000,returnDate:'2026-11-10',returnConsignorCents:720}},
  {id:'sale',status:'sold',data:{saleDate:'2026-11-08',saleCents:2001,consignorShareBps:6000}},
];
const adjustments=[{id:'negative',data:{adjustmentCents:-49,effectiveOn:'2026-11-21'}}];
const {totals,events}=snapshotConsignmentPeriod(month,ledger,adjustments);
const archive={...totals,month,sourceDigest:digest(ids.tenantId,ids.consignorId,month,events)};
test('proves archived opening, current movement and exact signed cents with a preceding close',()=>{
  const proof=prove(ids,archive,ledger,adjustments,{id:'prior-close',closingCents:901},0);
  assert(proof.verified);
  assert.deepEqual(proof.basis,{kind:'prior_statement',id:'prior-close'});
  assert.equal(totals.openingCents,901);
  assert.equal(totals.closingCents,1753);
  assert.equal(proof.totalSources,7);
  assert.equal(proof.lines.filter(line=>line.scope==='opening').length,2);
  assert.equal(proof.lines.find(line=>line.kind==='paid')?.signedCents,-300);
  assert.equal(proof.lines.find(line=>line.kind==='refund')?.signedCents,-720);
  assert.equal(proof.lines.find(line=>line.id==='negative')?.signedCents,-49);
});
test('later retained cash evidence does not rewrite an earlier closed digest',()=>{
  const later=ledger.map(row=>row.id==='prior'?{...row,status:'settled',data:{...row.data,settledDate:'2026-12-02'}}:row);
  const proof=prove(ids,archive,later,adjustments,undefined,0);
  assert(proof.verified);
  assert.deepEqual(proof.basis,{kind:'retained_preperiod_facts'});
});
test('mismatching source identity, digest, exact cents or prior balance return no proof or partial lines',()=>{
  for(const proof of [
    prove(ids,archive,[{...ledger[0],id:'other'},...ledger.slice(1)],adjustments,undefined,0),
    prove(ids,{...archive,sourceDigest:'a'.repeat(64)},ledger,adjustments,undefined,0),
    prove(ids,{...archive,closingCents:1754},ledger,adjustments,undefined,0),
    prove(ids,archive,ledger,adjustments,{id:'prior-close',closingCents:900},0),
    prove(ids,{...archive,sourceDigest:null},ledger,adjustments,undefined,0),
  ]){assert.equal(proof.verified,false);assert.deepEqual(proof.lines,[]);}
});
