import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseConsignmentPickupReview as parse,custodyQueueFacts as facts,pickupQueueNextCheckValid as validCheck} from '../src/lib/industry/consignment-pickup-queue.js';
const stockId='10000000-0000-4000-8000-000000000001';
const input={stockId,expectedVersion:2,lastReviewId:null,nextCheckOn:'2026-12-13',outcome:'awaiting_pickup',reference:' pickup-001 ',
  reason:'Check recorded intake paperwork.',reviewed:true};
test('accepts only internal next-step outcomes and reviewed references',()=>{
  assert.equal(parse(input).reference,'PICKUP-001');
  assert.equal(parse(input).lastReviewId,null);
  assert.equal(parse({...input,outcome:'verify_documents',lastReviewId:stockId}).outcome,'verify_documents');
  for(const edit of [{outcome:'authorize_donation'},{contact:'123'},{lastReviewId:'bad'},{nextCheckOn:'2026-11-31'},
    {expectedVersion:0},{reviewed:false},{reason:'short'}])
    assert.throws(()=>parse({...input,...edit}),/CONSIGNMENT_PICKUP_QUEUE_INVALID/);
});
test('requires an exact live withdrawal version and chronological recorded notice and deadline',()=>{
  const item={status:'withdrawn',version:2,data:{pickupDueOn:'2026-12-12',noticeSentOn:'2026-12-01',noticeReference:'NOTICE-001',custodyCause:'recall'}};
  assert.deepEqual(facts(item,2,'2026-12-13'),{due:'2026-12-12',noticeOn:'2026-12-01'});
  assert.equal(facts({...item,status:'picked_up'},2,'2026-12-13'),null);
  assert.equal(facts(item,1,'2026-12-13'),null);
  assert.equal(facts({...item,data:{...item.data,pickupDueOn:'2026-11-30'}},2,'2026-12-13'),null);
  assert.equal(facts({...item,data:{...item.data,noticeReference:''}},2,'2026-12-13'),null);
});
test('an internal check is inclusive today through 90 UTC days and cannot rewrite the pickup deadline',()=>{
  const now=new Date('2026-12-13T17:00:00Z');
  assert(validCheck('2026-12-13',now));
  assert(validCheck('2027-03-13',now));
  assert(!validCheck('2026-12-12',now));
  assert(!validCheck('2027-03-14',now));
});
