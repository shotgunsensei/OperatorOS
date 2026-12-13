import test from 'node:test';
import assert from 'node:assert/strict';
import {creditApprovalMatches,creditDelta} from './fixtures/consignment-synthetic-credit-accounting-policy.js';
test('USD cents are exact; only authorized positive issue, available redemption and exact full reversal',()=>{
  assert.equal(creditDelta(800,'issue',1201,null),1201);
  assert.equal(creditDelta(800,'redeem',801,null),null);
  assert.equal(creditDelta(800,'redeem',800,null),-800);
  assert.equal(creditDelta(800,'reverse',799,800),null);
  assert.equal(creditDelta(800,'reverse',800,800),800);
  assert.equal(creditDelta(800,'issue',.1,null),null);
  assert.equal(creditDelta(99_999_999,'issue',1,null),null);
});

test('independent approval pins the actor, customer, exact cents, action, reference and original debit',()=>{
  const input={customer:'SYNTH-BUYER-A',reference:'SYNTH-RETURN-A',action:'reverse',cents:801,reversalOf:'synthetic-original'};
  const approval={...input,reviewer:'manager-a',executor:'manager-b'};
  assert(creditApprovalMatches(input,approval,'manager-b'));
  assert(!creditApprovalMatches(input,approval,'manager-a'));
  assert(!creditApprovalMatches(input,{...approval,reviewer:'manager-b'},'manager-b'));
  for(const altered of [{cents:800},{customer:'SYNTH-BUYER-B'},{reference:'SYNTH-NEW-REFERENCE'},{reversalOf:'other'},{action:'issue'}])
    assert(!creditApprovalMatches({...input,...altered},approval,'manager-b'));
});
