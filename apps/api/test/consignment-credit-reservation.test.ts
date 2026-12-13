import test from 'node:test';
import assert from 'node:assert/strict';
import {applySyntheticCreditEvent} from './fixtures/consignment-credit-reservation-policy.js';
test('exact cents cannot exceed the unreserved evidence',()=>{
  assert.equal(applySyntheticCreditEvent(1200,0,'reserve',1201),null);
  assert.equal(applySyntheticCreditEvent(1200,0,'reserve',800),800);
  assert.equal(applySyntheticCreditEvent(1200,800,'reserve',401),null);
  assert.equal(applySyntheticCreditEvent(1200,800,'reserve',400),null);
});
test('release must equal the one active reservation amount and cannot create value',()=>{
  assert.equal(applySyntheticCreditEvent(1200,800,'release',799),null);
  assert.equal(applySyntheticCreditEvent(1200,800,'release',800),0);
  assert.equal(applySyntheticCreditEvent(1200,0,'release',10),null);
  assert.equal(applySyntheticCreditEvent(1200,0,'reserve',.1),null);
});
