import assert from 'node:assert/strict';
import {test} from 'node:test';
import {buildConsignmentStockReport as report,consignmentReportWindow as window} from '../src/lib/industry/consignment-stock-report.js';

type Data=Record<string,string|number|boolean|null>;
const now=new Date('2026-12-31T18:00:00Z'), range={start:'2026-11-01',end:'2026-12-31'};
const row=(id:string,status:string,intake:string,data:Data={})=>({
  id,title:id,status,version:3,createdAt:new Date(intake+'T12:00:00Z'),data:{sku:id,...data},
});
const sale={saleDate:'2026-12-04',saleCents:1231};
test('cohort counts exact qualified facts and current ages without inflating sell-through with reversals',()=>{
  const result=report([
    row('floor','on_floor','2026-11-30',{binCode:'SHOP/S1'}),
    row('held-outside','held','2026-08-01'),
    row('manual-sold','sold','2026-11-30',sale),
    row('linked-settled','settled','2026-11-30',{...sale,checkoutReceiptId:'10000000-0000-4000-8000-000000000001',checkoutTenderRef:'EXTERNAL-TEST'}),
    row('returned','sale_returned','2026-11-30',{...sale,returnDate:'2026-12-05',refundedItemCents:1231,saleReceiptReference:'EXTERNAL-B',refundReceiptReference:'REFUND-B'}),
    row('unsold exit','donated','2026-11-30'),
  ],range,now);
  assert.deepEqual(result.sellThrough,{sold:2,intake:5});
  assert.equal(result.agingCounts['30 to 59 days'],1);
  assert.equal(result.agingCounts['90+ days'],1);
  assert.equal(result.counts.reversed,1);
  assert.equal(result.counts.unsoldExited,1);
  assert.equal(result.lines.find(line=>line.id==='linked-settled')?.saleCents,1231);
  assert.equal(result.lines.find(line=>line.id==='held-outside')?.inCohort,false);
});
test('inconsistent dates, partial reversal, incomplete linkage and unknown cohort withhold a verified ratio',()=>{
  const result=report([
    row('future','on_floor','2027-02-01'),
    row('bad-sale-date','sold','2026-12-05',sale),
    row('missing-link','sold','2026-11-30',{...sale,checkoutReceiptId:'10000000-0000-4000-8000-000000000001'}),
    row('partial','sale_returned','2026-11-30',{...sale,returnDate:'2026-12-05',refundedItemCents:1200,saleReceiptReference:'EXTERNAL-B',refundReceiptReference:'REFUND-B'}),
    row('unknown-status','legacy','2026-11-30'),
  ],range,now);
  assert.equal(result.sellThrough,null);
  assert.equal(result.counts.unknownCohort,1);
  assert.equal(result.counts.unresolved,4);
  assert.equal(result.agingCounts['Unknown intake date'],1);
  assert(result.lines.every(line=>line.evidence));
});
test('query window is inclusive, bounded and strict UTC valid dates',()=>{
  assert.deepEqual(window('2026-01-01','2026-12-31','2026-12-31'),{start:'2026-01-01',end:'2026-12-31'});
  for(const [from,through] of [['2024-01-01','2026-12-31'],['2026-02-29','2026-12-31'],['2026-12-31','2026-12-30'],
    ['2026-12-30','2027-01-01'],['2026-1-01','2026-12-31']])assert.equal(window(from,through,'2026-12-31'),null);
  assert.equal(window(['2026-01-01'],'2026-12-31','2026-12-31'),null);
});
