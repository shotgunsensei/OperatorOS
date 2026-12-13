import test from 'node:test';
import assert from 'node:assert/strict';
import {authorizeSelfStockRead, summarizeSelfStock} from '../src/lib/industry/consignment-self-stock-policy.js';
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222',c='33333333-3333-4333-8333-333333333333',d='44444444-4444-4444-8444-444444444444';
const session={tenantId:a,userId:b};
const claim={...session,kind:'consignment_external',active:true,sourceVersion:8};
const active={tenantId:a,userId:b,consignorId:c,status:'active',subjectVersion:8};
test('only exact signed external claim and one unrevoked native binding qualify',()=>{
  assert.equal(authorizeSelfStockRead(session,claim,[active]),c);
  for(const [who,proof,bindings] of [
    [session,null,[active]], [session,claim,[]], [session,claim,[active,active]],
    [{...session,tenantId:d},claim,[active]],[{...session,userId:d},claim,[active]],
    [session,{...claim,active:false},[active]],[session,{...claim,sourceVersion:9},[active]],
    [session,claim,[{...active,status:'revoked'}]],[session,claim,[{...active,consignorId:'spoof'}]],
    [session,claim,[{...active,tenantId:d}]],[session,claim,[{...active,userId:d}]],
  ] as const) assert.equal(authorizeSelfStockRead(who,proof,bindings),null);
});
test('returns counts only; never reads the raw record, actor, sku, dates or financial details',()=>{
  assert.deepEqual(summarizeSelfStock([{status:'on_floor',sku:'staff'},{status:'held',price:1},{status:'sale_returned'}, {status:'settled',contact:'private'}] as Array<{status:string}>),
    {received:0,inStore:2,saleRecorded:1,awaitingPickup:0,returned:1,closedCustody:0,unclassified:0,total:4});
  assert.equal(summarizeSelfStock([{status:'mystery'}]).unclassified,1);
  assert.throws(()=>summarizeSelfStock([{status:'held',count:-1}]));
});
