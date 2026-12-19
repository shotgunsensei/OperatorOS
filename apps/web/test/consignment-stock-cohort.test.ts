import assert from 'node:assert/strict';
import test from 'node:test';
import {matchesCohortOutcome} from '../src/components/industry/consignment-stock-cohort.ts';

test('unknown membership and in-cohort unresolved evidence never mix in the breakdown',()=>{
 const unknown={intake:null,inCohort:false,outcome:'Unresolved'};
 const unresolved={intake:'2026-11-03',inCohort:true,outcome:'Unresolved'};
 const sold={...unresolved,outcome:'Verified sold'};
 const reversed={...unresolved,outcome:'Reversed'};
 assert.deepEqual([unknown,unresolved,sold,reversed].map(row=>matchesCohortOutcome(row,'unknownCohort')),[true,false,false,false]);
 assert.deepEqual([unknown,unresolved,sold,reversed].map(row=>matchesCohortOutcome(row,'unresolved')),[false,true,false,false]);
 assert.deepEqual([unknown,unresolved,sold,reversed].map(row=>matchesCohortOutcome(row,'verifiedSold')),[false,false,true,false]);
 assert.equal(matchesCohortOutcome({...sold,inCohort:false},'verifiedSold'),false);
 assert.equal(matchesCohortOutcome(reversed,'reversed'),true);
});
