import assert from 'node:assert/strict';
import test from 'node:test';
import {matchesPayableProof} from '../src/components/industry/consignment-payable-proof-receipt';

const archive={id:'archive-a',month:'2027-01',consignorTitle:'Fixture shop',sourceDigest:'a'.repeat(64),
 openingCents:0,salePayableCents:100,recordedPaidCents:0,recordedReturnCents:0,adjustmentCents:0,closingCents:100};
const proof={verified:true,reason:null,basis:{kind:'retained_preperiod_facts'},totalSources:1,nextOffset:null,
 lines:[{id:'stock-a',sourceType:'stock_item',kind:'sale',on:'2027-01-06',scope:'movement',signedCents:100}]};
const pinned={id:archive.id,data:archive};
const exact={archive,proof};

test('archived payable proof never displays amounts or lines from a different receipt',()=>{
 assert.equal(matchesPayableProof(exact,pinned,0),true);
 for(const mismatch of [{id:'other'},{month:'2027-02'},{sourceDigest:'b'.repeat(64)},{closingCents:99},{consignorTitle:'Other shop'}])
  assert.equal(matchesPayableProof({...exact,archive:{...archive,...mismatch}},pinned,0),false);
 assert.equal(matchesPayableProof({...exact,proof:{...proof,totalSources:2}},pinned,0),false);
 assert.equal(matchesPayableProof({...exact,proof:{...proof,nextOffset:50}},pinned,0),false);
 assert.equal(matchesPayableProof({...exact,proof:{...proof,lines:[{...proof.lines[0],kind:'unknown'}]}},pinned,0),false);
});

test('an exact unverified archive can show its saved totals, but no matched source page',()=>{
 const unverified={verified:false,reason:'Archive and sources differ.',basis:null,totalSources:0,nextOffset:null,lines:[]};
 assert.equal(matchesPayableProof({archive,proof:unverified},pinned,0),true);
 assert.equal(matchesPayableProof({archive,proof:{...unverified,lines:proof.lines}},pinned,0),false);
 assert.equal(matchesPayableProof(exact,pinned,50),false);
});

test('a later source page must keep the same digest, totals, basis and source count',()=>{
 const first={archive,proof:{...proof,totalSources:51,nextOffset:50,
  lines:Array.from({length:50},(_,i)=>({...proof.lines[0],id:'stock-'+i}))}};
 const second={archive,proof:{...proof,totalSources:51,lines:[{...proof.lines[0],id:'stock-50'}]}};
 assert.ok(matchesPayableProof(first,pinned,0));
 assert.equal(matchesPayableProof(second,pinned,50,first),true);
 assert.equal(matchesPayableProof({...second,proof:{...second.proof,basis:{kind:'prior_statement',id:'older'}}},pinned,50,first),false);
 assert.equal(matchesPayableProof({...second,proof:{...second.proof,lines:[]}},pinned,50,first),false);
 assert.equal(matchesPayableProof({...first,proof:{...first.proof,lines:first.proof.lines.map(()=>proof.lines[0])}},pinned,0),false);
});
