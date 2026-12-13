import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decideSyntheticCredit as decide,observeSyntheticBalance as balance,parseSyntheticCredit as parse} from './fixtures/consignment-store-credit-ledger.js';
const buyer='fixture-buyer-10000000-0000-4000-8000-000000000001',other='fixture-buyer-10000000-0000-4000-8000-000000000002';
const actor='10000000-0000-4000-8000-000000000003',issueId='10000000-0000-4000-8000-000000000004',voidId='10000000-0000-4000-8000-000000000005';
const issue={customerKey:buyer,action:'observed_issue',cents:1201,reference:'SYNTH-ISSUE-001',originalId:null,reason:'fixture_issue_evidence',verified:true};
const reversal={...issue,action:'observed_void',reference:'SYNTH-VOID-001',originalId:issueId,reason:'fixture_clerical_reversal'};
test('synthetic issuance is an exact observation; exact actor retry reuses the event and original cents',()=>{
  const first=decide([],parse(issue)!,actor,issueId);
  assert(first.ok&&!first.replay);
  assert.equal(balance([first.entry],buyer)?.observedBalanceCents,1201);
  const duplicate=decide([first.entry],parse(issue)!,actor,voidId);
  assert(duplicate.ok&&duplicate.replay);
  assert.deepEqual(duplicate.entry,first.entry);
  assert(!decide([first.entry],parse({...issue,cents:1202})!,actor,voidId).ok);
});
test('one exact original reversal, never partial, cross-customer, or second reversal under another reference',()=>{
  const first=decide([],parse(issue)!,actor,issueId);
  assert(first.ok);
  assert(!decide([first.entry],parse({...reversal,cents:1200})!,actor,voidId).ok);
  assert(!decide([first.entry],parse({...reversal,customerKey:other})!,actor,voidId).ok);
  const reversed=decide([first.entry],parse(reversal)!,actor,voidId);
  assert(reversed.ok&&!reversed.replay);
  assert.equal(balance([first.entry,reversed.entry],buyer)?.observedBalanceCents,0);
  assert(!decide([first.entry,reversed.entry],parse({...reversal,reference:'SYNTH-VOID-SECOND'})!,actor,
    '10000000-0000-4000-8000-000000000006').ok);
  assert.equal(balance([reversed.entry],buyer),null);
});
test('only synthetic pseudonyms, fake evidence refs, allowlisted reason codes and no redemption',()=>{
  for(const patch of [{customerKey:'real-name'},{reference:'REAL-0001'},{reason:'customer phone 555-123-4567'},{action:'redeem'},
    {cents:12.01},{verified:false},{bankAccount:'not-accepted'}])assert.equal(parse({...issue,...patch}),null);
});
