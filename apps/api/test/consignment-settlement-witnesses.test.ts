import test from 'node:test';
import assert from 'node:assert/strict';
import {settlementWitnessResult} from '../src/lib/industry/consignment-settlement-witnesses.js';
const item={id:'stock',version:4,title:'Lamp',status:'settled',data:{consignorId:'seller',sku:'LAMP',saleDate:'2026-10-02',saleCents:2001,
  consignorShareBps:6000,settledDate:'2026-12-01',settlementReference:'SYNTH-PAYOUT',payoutReceiptId:'native-receipt'}};
const raw=JSON.stringify([{id:'stock',sku:'LAMP',version:3,consignorCents:1201}]);
const witness={id:'native-receipt',status:'recorded',data:{consignorId:'seller',statementId:'archive',worksheetId:'review',
  externalPaidOn:'2026-12-01',externalPayoutRef:'SYNTH-PAYOUT',recordedPayoutCents:1201,itemCount:1,worksheetLines:raw}};
const worksheet={id:'review',status:'draft',data:{consignorId:'seller',statementId:'archive',worksheetLines:raw,totalCents:1201,itemCount:1}};
test('scoped native witness matches original row cent, version and frozen worksheet',()=>{
 const run=(row= item,r=witness,w=worksheet)=>settlementWitnessResult(row,'archive','2026-11-30','2026-12-13',r,w);
 assert.equal(run()?.status,'batch_matched');
 assert.equal(run({...item,version:5})?.status,'stale_original');
 assert.equal(run(item,{...witness,data:{...witness.data,recordedPayoutCents:1202}})?.status,'witness_mismatch');
 assert.equal(run(item,witness,{...worksheet,data:{...worksheet.data,statementId:'other'}})?.status,'witness_mismatch');
 assert.equal(run({...item,data:{...item.data,payoutReceiptId:''}})?.status,'manual_only');
 assert.equal(run({...item,data:{...item.data,settlementReference:''}})?.status,'missing_witness');
 assert.equal(run({...item,data:{...item.data,saleCents:20.01}})?.status,'invalid_sale');
});
