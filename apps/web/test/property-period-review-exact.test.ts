import assert from 'node:assert/strict';
import test from 'node:test';
import {classifyExactPropertyPeriodReview as classify} from '../src/components/industry/property-period-review-exact.ts';
const original={id:'packet-a',proposalHash:'c'.repeat(64),reviewHash:null,reviewedByCurrentActor:false,sourceCurrent:true,canReview:true,vendorSourceId:'vendor-a',
 evidence:{assessment:{date:'2025-08-02',cents:4267,receipt:'a'.repeat(64)},vendor:{date:'2025-08-03',cents:10789,receipt:'b'.repeat(64)}}};
const signed={...original,reviewHash:'d'.repeat(64),canReview:false,reviewedByCurrentActor:true};
test('exact persisted review distinguishes current actor from another manager',()=>{
 assert.equal(classify(original,signed),'reviewed-by-you');
 assert.equal(classify(original,{...signed,reviewedByCurrentActor:false}),'reviewed-by-other');
 assert.equal(classify(original,{...original,reviewedByCurrentActor:false}),'not-recorded');
});
test('wrong or stale proposal, original source or authority is never confirmed',()=>{
 for(const changed of [{id:'packet-b'},{proposalHash:'e'.repeat(64)},{sourceCurrent:false},{vendorSourceId:'vendor-b'},
  {evidence:{...original.evidence,assessment:{...original.evidence.assessment,cents:1}}},
  {evidence:{...original.evidence,vendor:{...original.evidence.vendor,receipt:'e'.repeat(64)}}},
  {reviewHash:'wrong'},{canReview:true},{reviewedByCurrentActor:undefined},{reviewedByCurrentActor:'true'},
  {reviewHash:null},{evidence:null}]){
  assert.equal(classify(original,{...signed,...changed}),'unconfirmed');
 }
 assert.equal(classify(original,{...original,reviewedByCurrentActor:false,canReview:false}),'unconfirmed');
 assert.equal(classify({...original,canReview:false},signed),'unconfirmed');
 assert.equal(classify(original,null),'unconfirmed');
 assert.equal(classify({...original,evidence:null as never},signed),'unconfirmed');
});
