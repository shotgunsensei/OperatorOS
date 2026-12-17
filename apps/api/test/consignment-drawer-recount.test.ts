import assert from 'node:assert/strict';
import test from 'node:test';
import {recountEvidence} from '../src/lib/industry/consignment-drawer-recount.js';
test('requires third witness and retains both exact signed comparisons',()=>{
 const row={cashierId:'first',countedCents:4220,expectedCents:4226};
 assert.equal(recountEvidence(row,'reviewer','first',4225),null);
 assert.equal(recountEvidence(row,'reviewer','reviewer',4225),null);
 assert.equal(recountEvidence(row,'first','third',4225),null);
 for(const invalid of [42.25,-1,Number.MAX_SAFE_INTEGER,'4225',null])assert.equal(recountEvidence(row,'reviewer','third',invalid),null);
 assert.deepEqual(recountEvidence(row,'reviewer','third',4220),{recountedCents:4220,differenceFromSealedCount:0,
  differenceFromExpected:-6,comparison:'matches_sealed_count'});
 assert.deepEqual(recountEvidence(row,'reviewer','third',4224),{recountedCents:4224,differenceFromSealedCount:4,
  differenceFromExpected:-2,comparison:'differs_from_sealed_count'});
});
