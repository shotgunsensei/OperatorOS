import assert from 'node:assert/strict';
import test from 'node:test';
import { outCallOwnedIdentity, outCallOwnedReceipt, outCallRequestLookupKey } from '../src/lib/outcall-owned-receipt.ts';
const scope={tenantId:'tenant-a',userId:'user-a'};
const row={tenant_id:'tenant-a',user_id:'user-a',id:'call-a',profile_id:'profile-a',destination_masked:'+12••••0102',source:'web',status:'scheduled',provider:'test',idempotency_key:'key-a',scheduled_at:new Date('2026-12-23T18:00:00Z'),destination_fingerprint:'secret',phone_ciphertext:'secret',phone_fingerprint:'secret',phrase_digest:'secret'};
test('exact receipt binds real persisted identity and exposes only permitted fields',()=>{
 const result=outCallOwnedReceipt(row,scope);
 assert.equal(result?.tenantId,scope.tenantId); assert.equal(result?.userId,scope.userId);
 assert.equal(result?.idempotencyKey,'key-a');assert.equal(result?.profileId,'profile-a');
 assert.equal(result?.destinationMasked,'+12••••0102');
 assert.doesNotMatch(JSON.stringify(result),/fingerprint|ciphertext|phrase|secret/i);
 for(const wrong of [{...row,tenant_id:'other'},{...row,user_id:'other'},{...row,source:'sms'}])assert.equal(outCallOwnedReceipt(wrong,scope),null);
 assert.equal(outCallOwnedIdentity({...row,tenant_id:'other'},scope),null);
 assert.deepEqual(outCallOwnedIdentity(row,scope),scope);
});
test('read lookup accepts only a bounded exact key, never trims or coerces',()=>{
 assert.equal(outCallRequestLookupKey('abc-123'),'abc-123');
 for(const value of ['', '  ', ' key-a ', ['key-a'],null,'a'.repeat(121)])assert.equal(outCallRequestLookupKey(value),null);
});
