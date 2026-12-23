import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmThenRefreshVolunteerResponse } from '../src/components/industry/church-volunteer-response-refresh.ts';
test('confirmed receipt survives a failed schedule read without replaying the write',async()=>{
  let writes=0,reads=0;const seen:string[]=[];
  const result=await confirmThenRefreshVolunteerResponse('accept',async()=>{writes++;return {receiptId:'saved-original',response:'accept'};},
    receipt=>seen.push(receipt.receiptId),async()=>{reads++;throw Error('503');});
  assert.deepEqual(result,{scheduleRefreshed:false});
  assert.deepEqual(seen,['saved-original']);assert.equal(writes,1);assert.equal(reads,1);
});
test('wrong response never confirms or refreshes; successful receipt refresh is independent',async()=>{
  let reads=0,confirmed=0;
  await assert.rejects(confirmThenRefreshVolunteerResponse('decline',async()=>({receiptId:'saved',response:'accept'}),()=>confirmed++,async()=>{reads++;}));
  assert.equal(reads,0);assert.equal(confirmed,0);
  assert.deepEqual(await confirmThenRefreshVolunteerResponse('accept',async()=>({receiptId:'saved',response:'accept'}),()=>confirmed++,async()=>{reads++;}),{scheduleRefreshed:true});
  assert.equal(confirmed,1);assert.equal(reads,1);
});
