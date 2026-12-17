import test from 'node:test';
import assert from 'node:assert/strict';
import {consignorPreviewArchive,consignorPreviewStock} from '../src/lib/industry/consignment-document-preview.js';
const data={month:'2026-11',periodStart:'2026-11-01',periodThrough:'2026-11-30',sourceDigest:'a'.repeat(64),
  consignorTitle:'Synthetic Blue Shop',consignorReference:'PRIVATE-ID',openingCents:1000,salePayableCents:301,
  recordedPaidCents:200,recordedReturnCents:100,adjustmentCents:-1,closingCents:1000,managerReason:'Never disclose'};
test('safe document preserves signed cents, dates and a named statement only',()=>{
 assert.deepEqual(consignorPreviewArchive(data),{month:'2026-11',periodStart:'2026-11-01',periodThrough:'2026-11-30',name:'Synthetic Blue Shop',
   openingCents:1000,salePayableCents:301,recordedPaidCents:200,recordedReturnCents:100,adjustmentCents:-1,closingCents:1000});
 assert.equal(consignorPreviewArchive({...data,closingCents:1001}),null);
 assert.equal(consignorPreviewArchive({...data,consignorTitle:'name@example.test'})?.name,'Consignor');
});
test('active stock projection never carries raw data or register/internal links',()=>{
 assert.deepEqual(consignorPreviewStock({title:'Lamp',status:'held',data:{sku:'LAMP-01',askingPriceCents:2010,currentRegister:'protect',
   conditionNote:'protect',askingTenderRef:'protect'}}),{label:'Lamp',sku:'LAMP-01',stage:'On floor',askingCents:2010});
 assert.equal(consignorPreviewStock({title:'Sold lamp',status:'sold',data:{sku:'LAMP-01',askingPriceCents:2010}}),null);
 assert.equal(consignorPreviewStock({title:'(910) 555-1212',status:'received',data:{sku:'email@example.test',askingPriceCents:10}})?.label,'Stock item');
});
