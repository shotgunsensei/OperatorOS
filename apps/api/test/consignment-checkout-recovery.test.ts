import test from 'node:test';
import assert from 'node:assert/strict';
import {consignmentCheckoutRecoveryReceipt} from '../src/lib/industry/consignment-checkout.js';
const id='11111111-1111-4111-8111-111111111111';
const facts={tenderReference:'EXTERNAL-ABC',recordedOn:'2026-12-14',tenderMethod:'cash',externalTaxCents:125,
 recordedTenderCents:3226,itemRefs:'[{"id":"1","version":2,"askingCents":3101}]'};
const record={id,status:'recorded',createdByUserId:'original-cashier',data:{...facts,proceedsCents:3101}};
test('recovery confirms only one exact immutable receipt for the originally signed cashier',()=>{
 const recover=(rows=[record],actor=record.createdByUserId,command=facts)=>consignmentCheckoutRecoveryReceipt(rows,actor,command);
 assert.deepEqual(recover(),{id,tenderReference:'EXTERNAL-ABC'});
 assert.equal(recover([],record.createdByUserId),null);
 assert.equal(recover([record,{...record,id:'other'}]),null);
 assert.equal(recover([record],'different-cashier'),null);
 for(const change of [{tenderReference:'external-abc'},{recordedOn:'2026-12-13'},{tenderMethod:'external_card'}, {externalTaxCents:0},
   {recordedTenderCents:3200},{drawerShiftId:'not-original'},{itemRefs:'[{"id":"1","version":3,"askingCents":3101}]'}])
   assert.equal(recover([record],record.createdByUserId,{...facts,...change}),null);
 assert.equal(recover([{...record,status:'void'}]),null);
});
