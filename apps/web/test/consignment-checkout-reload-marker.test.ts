import assert from 'node:assert/strict';
import test from 'node:test';
import { makeCheckoutMarker, readCheckoutMarker, recoverCheckoutAttempt } from '../src/components/industry/consignment-checkout-reload-marker.ts';
const attempt={tenantId:'tenant-a',data:{tenderReference:'SYNTHETIC-ORIGINAL-123',tenderMethod:'cash',recordedOn:'2026-12-14',
 itemRefs:JSON.stringify([{id:'stock-a',version:2,askingCents:1100},{id:'stock-b',version:4,askingCents:2001}]),
 externalTaxCents:125,recordedTenderCents:3226,drawerShiftId:'drawer-a'}};
test('marker contains original exact tender basis but never the plaintext reference',async()=>{
 const marker=await makeCheckoutMarker(attempt);const raw=JSON.stringify(marker);
 assert.equal(raw.includes(attempt.data.tenderReference),false);
 assert.equal(marker.referenceDigest.length,64);
 assert.deepEqual(readCheckoutMarker(raw,attempt.tenantId),marker);
 assert.deepEqual(await recoverCheckoutAttempt(marker,attempt.data.tenderReference),attempt);
 assert.equal(await recoverCheckoutAttempt(marker,'wrong-reference'),null);
});
test('foreign, malformed or mismatched total checkout markers fail closed',async()=>{
 const marker=await makeCheckoutMarker(attempt);
 assert.throws(()=>readCheckoutMarker(JSON.stringify(marker),'other'));
 assert.throws(()=>readCheckoutMarker(JSON.stringify({...marker,data:{...marker.data,recordedTenderCents:1}}),attempt.tenantId));
 assert.throws(()=>readCheckoutMarker(JSON.stringify({...marker,data:{...marker.data,itemRefs:JSON.stringify([{id:'stock-a',version:1,askingCents:3101},{id:'stock-a',version:2,askingCents:1}])}}),attempt.tenantId));
 assert.throws(()=>readCheckoutMarker(JSON.stringify({...marker,data:{...marker.data,tenderReference:'unsafe'}}),attempt.tenantId));
});
