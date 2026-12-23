import assert from 'node:assert/strict';
import test from 'node:test';
import {pickupCode,confirmsPickupDisposition} from '../src/components/industry/food-pickup-handoff.ts';
test('pickup entry preserves only an exact normalized six-character code',()=>{
  assert.equal(pickupCode(' jx6g9r '),'JX6G9R');
  for(const value of ['JX6G9','JX6G9R7','JX6I9R','JX6O9R','JX6 G9R',null,123])assert.equal(pickupCode(value),null);
});
test('a response must confirm the exact code and disposition; unrelated 2xx is not success',()=>{
  const expected={code:'JX6G9R',action:'collected'} as const;
  assert.equal(confirmsPickupDisposition({code:'JX6G9R',action:'collected'},expected),true);
  for(const value of [{code:'JX6G9S',action:'collected'},{code:'JX6G9R',action:'dismissed'},null,{},'collected'])
    assert.equal(confirmsPickupDisposition(value,expected),false);
});
