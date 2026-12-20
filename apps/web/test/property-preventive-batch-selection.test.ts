import assert from 'node:assert/strict';
import test from 'node:test';
import {matchingBatchPlans,currentBatchSelection} from '../src/components/industry/property-preventive-batch-selection';

const gate={id:'gate',unitId:'unit-a',assetLabel:'Éast Gate',nextDue:'2027-01-05'};
const drain={id:'drain',unitId:'unit-b',assetLabel:'Roof Drain',nextDue:'2027-01-07'};

test('batch search finds normalized asset terms, selected due dates and exact references without changing picks',()=>{
 const plans=[gate,drain];
 assert.deepEqual(matchingBatchPlans(plans,'east 2027-01-05'),[gate]);
 assert.deepEqual(matchingBatchPlans(plans,' DRAIN '),[drain]);
 assert.deepEqual(matchingBatchPlans(plans,'unit-b'),[drain]);
 assert.deepEqual(matchingBatchPlans(plans,'missing'),[]);
 assert.deepEqual(currentBatchSelection(plans,[gate,drain]),{current:[gate,drain],stale:[]});
});

test('an absent or changed occurrence cannot replace a previously checked date, unit, or asset',()=>{
 assert.deepEqual(currentBatchSelection([drain], [gate,drain]),{current:[drain],stale:[gate]});
 for(const difference of [{nextDue:'2027-01-06'},{assetLabel:'West gate'},{unitId:'unit-z'}]){
  assert.deepEqual(currentBatchSelection([{...gate,...difference},drain],[gate,drain]),{current:[drain],stale:[gate]});
 }
 assert.deepEqual(currentBatchSelection([gate,gate,drain],[gate,drain]),{current:[drain],stale:[gate]});
});
