import assert from 'node:assert/strict';
import test from 'node:test';
import {matchesIndexedPolicyVersion,matchesOpenedPolicyRequest} from '../src/components/industry/property-policy-creation-receipt.ts';

const digest='a'.repeat(64);
test('the policy edition receipt has the exact immutable version and author-entered reference',()=>{
 const input={title:'Common area policy',expectedRevision:2,sourceRef:'DEMO-01',note:'New accepted reference'};
 const saved={id:'document',versionId:'revision-3',revision:3,digest,title:input.title,sourceRef:input.sourceRef,note:input.note};
 assert.equal(matchesIndexedPolicyVersion(saved,'document','revision-3',input),true);
 for(const wrong of [null,{...saved,versionId:'different'},{...saved,sourceRef:'DEMO-02'},{...saved,revision:2},{...saved,digest:'bad'}]){
  assert.equal(matchesIndexedPolicyVersion(wrong,'document','revision-3',input),false);
 }
});
test('a private records request only confirms its exact original document version and purpose',()=>{
 const input={documentId:'document',revision:3,digest,officerId:'officer',purpose:'Confirm the original reference'};
 const saved={id:'request',documentId:'document',requestedRevision:3,requestedDigest:digest,purpose:input.purpose,version:1,state:'open'};
 assert.equal(matchesOpenedPolicyRequest(saved,'request',input),true);
 for(const wrong of [null,{...saved,id:'other'},{...saved,documentId:'other'},{...saved,requestedDigest:'b'.repeat(64)},
   {...saved,purpose:'Other purpose'},{...saved,version:2},{...saved,state:'working'}]){
  assert.equal(matchesOpenedPolicyRequest(wrong,'request',input),false);
 }
});
