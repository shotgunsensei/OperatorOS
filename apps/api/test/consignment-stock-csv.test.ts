import assert from 'node:assert/strict';
import {test} from 'node:test';
import {consignmentCsvCell as cell,formatConsignmentStockCsv as csv} from '../src/lib/industry/consignment-stock-csv.js';
const stockId='10000000-0000-4000-8000-000000000001',consignorId='10000000-0000-4000-8000-000000000002';
const checkoutId='10000000-0000-4000-8000-000000000003',mdId='10000000-0000-4000-8000-000000000004';
const day=new Date('2026-12-13T18:00:00Z');
test('spreadsheet formulas, delimiters and quotes are inert while integer cents remain numeric',()=>{
  assert.equal(cell('=1+1'),'"\'=1+1"');
  assert.equal(cell('  +not-a-formula'),'"\'  +not-a-formula"');
  assert.equal(cell('\u202e@DDE'),'"\'@DDE"');
  assert.equal(cell('Label, "quoted"'),'"Label, ""quoted"""');
  assert.equal(cell(2001),'2001');
  assert.equal(cell(1.01),'""');
});
test('active age, version, source references and markdown event remain exact without leaking tender proof',()=>{
  const result=csv('active',consignorId,day,[{id:stockId,title:'Lamp',version:4,status:'on_floor',
    createdAt:new Date('2026-12-01T07:00:00Z'),data:{sku:'SKU-1',binCode:'A/3',askingPriceCents:2001,consignorShareBps:6025,
      checkoutTenderRef:'EXTERNAL-NEVER-EXPORTED',agreementId:checkoutId}}],new Map([[stockId,{
    id:mdId,data:{oldCents:2300,newCents:2001,appliedOn:'2026-12-10'},
  }]]));
  assert(result.endsWith('\r\n'));
  assert.match(result,/,"on_floor","2026-12-01",12,"A\/3",2001,6025,/);
  assert(result.includes(mdId));
  assert(!result.includes('EXTERNAL-NEVER-EXPORTED'));
});
test('sold refund evidence remains separate and unproved immutable facts do not become zero',()=>{
  const result=csv('sold',consignorId,day,[{id:stockId,title:'Returned lamp',version:5,status:'sale_returned',
    createdAt:new Date('2026-12-01T07:00:00Z'),data:{consignorShareBps:6025,saleDate:'2026-12-09',saleCents:2001,checkoutReceiptId:checkoutId,
      refundedItemCents:1901,returnDate:'2026-12-10'}}],new Map());
  assert(result.includes('"full_return_recorded",1901'));
  assert(result.includes('"refund_evidence_unresolved"'));
  assert(result.includes('"2026-12-09",2001'));
});
