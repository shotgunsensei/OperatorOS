import test from 'node:test';
import assert from 'node:assert/strict';
import {redactReleasedStatement} from '../src/lib/industry/consignment-self-statement-policy.js';
const data={month:'2026-10',periodStart:'2026-10-01',periodThrough:'2026-10-31',closingCents:12501,
  sourceDigest:'a'.repeat(64),consignorTitle:'Private',consignorReference:'Private',tenderReference:'private',managerReason:'private'};
test('released statement projects only dated immutable historical amount',()=>{
 assert.deepEqual(redactReleasedStatement(data),{month:'2026-10',periodStart:'2026-10-01',periodThrough:'2026-10-31',closingCents:12501});
 for(const changed of [{month:'2026-13'},{periodStart:'2026-10-02'},{periodThrough:'2026-11-01'},{closingCents:125.01},{sourceDigest:'missing'}])
  assert.equal(redactReleasedStatement({...data,...changed}),null);
});
