import test from 'node:test';
import assert from 'node:assert/strict';
import {nextMatchedIntakeStock} from '../src/components/industry/consignment-handoff-tag.ts';
const row=(id:string,kind:string,status:string,data:Record<string,unknown>,version=1,tenantId='tenant-a')=>({id,tenantId,kind,status,data,version});
const batch=row('batch','batch_intake','recorded',{itemCount:3,receiptRows:JSON.stringify([
 {id:'a',sku:'SYNTH-A',condition:'good',askingCents:1501},{id:'b',sku:'SYNTH-B',condition:'good',askingCents:2101},
 {id:'c',sku:'SYNTH-C',condition:'needs_review',askingCents:3101},
])});
const handoff=row('handoff','intake_review','recorded',{batchId:'batch',batchVersion:1,recordedRows:JSON.stringify([
 {id:'a',sku:'SYNTH-A',version:1,result:'present'},{id:'b',sku:'SYNTH-B',version:1,result:'present'},
 {id:'c',sku:'SYNTH-C',version:1,result:'present'},
])});
const stock=(id:string,tag:string,askingPriceCents:number,batchCondition='good')=>row(id,'stock_item','received',{
 sku:tag,batchIntakeId:batch.id,batchCondition,askingPriceCents,
});
const a=stock('a','SYNTH-A',1501),b=stock('b','SYNTH-B',2101),c=stock('c','SYNTH-C',3101,'needs_review');
const items=[batch,handoff,a,b,c];
const next=(records=items,tenant='tenant-a')=>nextMatchedIntakeStock(tenant,batch.id,1,handoff.id,1,records)?.id??null;
test('the sealed receipt orders current physically matched candidates and skips changed stock',()=>{
 assert.equal(next([c,b,a,handoff,batch]),'a');
 for(const item of [{...a,version:2},{...a,status:'on_floor'},{...a,data:{...a.data,binCode:'A-01'}},
   {...a,data:{...a.data,askingPriceCents:1601}},{...a,data:{...a.data,batchIntakeId:'another'}}])
   assert.equal(next([batch,handoff,item,b,c]),'b');
 assert.equal(next([batch,handoff,{...a,tenantId:'tenant-b'},b,c]),'b');
 assert.equal(next([batch,handoff,a,{...a,id:'duplicate',status:'sold',data:{...a.data,sku:' synth-a '}},b,c]),'b');
 assert.equal(next([batch,handoff,{...a,version:2},{...b,version:2},c]),null);
 assert.equal(next(items,'tenant-b'),null);
});
test('ambiguous, copied, stale and incomplete receipt evidence does not produce a candidate',()=>{
 for(const bad of [{...handoff,version:2},{...handoff,tenantId:'tenant-b'},{...handoff,data:{...handoff.data,batchVersion:2}},
   {...handoff,data:{...handoff.data,recordedRows:'[]'}}])assert.equal(next([batch,bad,a,b,c]),null);
 assert.equal(next([...items,{...handoff,id:'duplicate-handoff'}]),null);
 assert.equal(next([batch,handoff,{...a,version:2},c]),null);
});
