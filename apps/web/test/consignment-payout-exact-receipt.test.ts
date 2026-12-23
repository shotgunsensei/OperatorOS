import {test} from 'node:test';
import assert from 'node:assert/strict';
import {latestPayoutStatement,exactPayoutWorksheet,exactPayoutReceipt} from '../src/components/industry/consignment-payout-exact-receipt.ts';
const tenantId='tenant-a';
const line={id:'stock-a',title:'Lamp',sku:'TAG-1',version:3,consignorCents:603};
const encoded=JSON.stringify([line]);
const statement={id:'statement-a',tenantId,kind:'period_statement',status:'closed',version:1,data:{consignorId:'party-a',month:'2026-10',periodThrough:'2026-10-31',closingCents:603}};
const draft={id:'worksheet-a',tenantId,kind:'payout_worksheet',status:'draft',version:1,data:{consignorId:'party-a',statementId:statement.id,month:'2026-10',periodThrough:'2026-10-31',totalCents:603,itemCount:1,worksheetLines:encoded}};
const input={worksheetId:draft.id,externalPaidOn:'2026-11-01',externalPayoutRef:'CHECK-123',externalMethod:'external_check',recordedPayoutCents:603};
const receipt={id:'receipt-a',tenantId,kind:'recorded_batch_payout',status:'recorded',version:1,data:{...input,statementId:statement.id,consignorId:'party-a',itemCount:1,worksheetLines:encoded}};
test('payout draft requires the unique current closed statement, not ambiguous or malformed latest evidence',()=>{
 assert.equal(latestPayoutStatement([statement],tenantId,'party-a'),statement);
 assert.equal(latestPayoutStatement([statement,{...statement,id:'duplicate'}],tenantId,'party-a'),null);
 assert.equal(latestPayoutStatement([statement,{...statement,id:'broken',data:{...statement.data,periodThrough:'2026-11-31'}}],tenantId,'party-a'),null);
 assert.equal(latestPayoutStatement([statement,{...statement,id:'newer',data:{...statement.data,month:'2026-11',periodThrough:'2026-11-30',closingCents:0}}],tenantId,'party-a')?.id,'newer');
});
test('worksheet must belong to exact source and itemized sum, with distinct versioned lines',()=>{
 assert.deepEqual(exactPayoutWorksheet(draft,statement,tenantId),[line]);
 for(const bad of [{...draft,tenantId:'wrong'},{...draft,data:{...draft.data,statementId:'wrong'}},{...draft,data:{...draft.data,totalCents:602}},{...draft,data:{...draft.data,itemCount:2}},{...draft,data:{...draft.data,worksheetLines:JSON.stringify([{...line,version:0}])}},{...draft,data:{...draft.data,itemCount:2,worksheetLines:JSON.stringify([line,{...line,consignorCents:0}])}}])assert.equal(exactPayoutWorksheet(bad,statement,tenantId),null);
});
test('payout response must match exact receipt, worksheet, source, evidence and cent total',()=>{
 assert.equal(exactPayoutReceipt(receipt,draft,statement,tenantId,input),true);
 for(const bad of [{...receipt,tenantId:'wrong'},{...receipt,id:draft.id},{...receipt,data:{...receipt.data,externalPayoutRef:'OTHER'}},{...receipt,data:{...receipt.data,recordedPayoutCents:602}},{...receipt,data:{...receipt.data,statementId:'other'}},{...receipt,data:{...receipt.data,worksheetLines:JSON.stringify([{...line,version:4}])}}])assert.equal(exactPayoutReceipt(bad,draft,statement,tenantId,input),false);
 assert.equal(exactPayoutReceipt(receipt,draft,statement,tenantId),true);
 assert.equal(exactPayoutReceipt({...receipt,data:{...receipt.data,externalPaidOn:'2026-10-31'}},draft,statement,tenantId),false);
});
