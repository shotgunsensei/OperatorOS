import assert from 'node:assert/strict';
import test from 'node:test';
import {pendingOutCallOwnerKey,readPendingOutCall,savePendingOutCall,clearPendingOutCall} from '../src/components/module-shells/outcall-pending-session.ts';
const basis={tenantId:'tenant-a',userId:'user-a',phoneMasked:'+12••••0102',phoneVerifiedAt:'2026-12-23T17:00:00Z'};
const intent={basis,request:{profileId:'profile-a',idempotencyKey:'key-a',runAt:'2026-12-23T18:00:00Z'}};
const memory=()=>{const values=new Map<string,string>();return {values,getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>{values.set(k,v);},removeItem:(k:string)=>{values.delete(k);}}};
const key=pendingOutCallOwnerKey(basis,'tenant-a')!;
test('session recovery preserves exact scope and request across remount, without raw phone or phrase',()=>{
 const store=memory();assert.deepEqual(readPendingOutCall(store,key),{kind:'empty'});
 assert.equal(savePendingOutCall(store,key,intent),true);
 assert.deepEqual(readPendingOutCall(store,key),{kind:'pending',intent});
 assert.doesNotMatch(store.values.get(key)!,/phoneCiphertext|fingerprint|phrase|\+12025550102/);
 assert.equal(savePendingOutCall(store,key,intent),true);
 assert.equal(savePendingOutCall(store,key,{...intent,request:{...intent.request,idempotencyKey:'key-b'}}),false);
 assert.equal(clearPendingOutCall(store,key,{...intent,request:{...intent.request,idempotencyKey:'wrong'}}),false);
 assert.equal(clearPendingOutCall(store,key,intent),true);
 assert.deepEqual(readPendingOutCall(store,key),{kind:'empty'});
});
test('different tenants and users cannot restore an original marker; corrupted marker fails closed',()=>{
 const store=memory();assert.equal(savePendingOutCall(store,key,intent),true);
 const other=pendingOutCallOwnerKey({...basis,userId:'user-b'},'tenant-a')!;
 assert.deepEqual(readPendingOutCall(store,other),{kind:'empty'});
 assert.equal(savePendingOutCall(store,other,intent),false);
 assert.equal(pendingOutCallOwnerKey(basis,'tenant-b'),null);
 store.setItem(other,JSON.stringify(intent));assert.equal(readPendingOutCall(store,other).kind,'blocked');
 store.setItem(key,'not JSON');assert.equal(readPendingOutCall(store,key).kind,'blocked');
 assert.equal(savePendingOutCall(store,key,intent),false);
});
test('unavailable storage and silent writes/removals cannot authorize a new request or discard uncertain intent',()=>{
 const store=memory();const bad={getItem(){throw new Error('blocked')},setItem(){},removeItem(){}};
 assert.equal(readPendingOutCall(bad,key).kind,'blocked');
 assert.equal(savePendingOutCall(bad,key,intent),false);
 assert.equal(savePendingOutCall({...store,setItem(){}},key,intent),false);
 assert.equal(savePendingOutCall(store,key,intent),true);
 assert.equal(clearPendingOutCall({...store,removeItem(){}},key,intent),false);
 assert.deepEqual(readPendingOutCall(store,key),{kind:'pending',intent});
});
