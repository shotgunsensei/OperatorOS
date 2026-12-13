import test from 'node:test';
import assert from 'node:assert/strict';
import {creditDelta} from './fixtures/consignment-synthetic-credit-accounting-policy.js';
test('USD cents are exact; only authorized positive issue, available redemption and exact full reversal',()=>{
  assert.equal(creditDelta(800,'issue',1201,null),1201);
  assert.equal(creditDelta(800,'redeem',801,null),null);
  assert.equal(creditDelta(800,'redeem',800,null),-800);
  assert.equal(creditDelta(800,'reverse',799,800),null);
  assert.equal(creditDelta(800,'reverse',800,800),800);
  assert.equal(creditDelta(800,'issue',.1,null),null);
  assert.equal(creditDelta(99_999_999,'issue',1,null),null);
});
