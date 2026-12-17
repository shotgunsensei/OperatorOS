import assert from 'node:assert/strict';
import test from 'node:test';
import {dueWarrantyDateReviews,isCurrentWarrantyDateReview,latestWarrantyEditions} from '../src/components/industry/construction-warranty-date-review.ts';

const row=(id:string,assetTag:string,edition:number,endsOn:string)=>({id,data:{assetTag,edition,startsOn:'2026-01-01',endsOn,
  sourceId:'turnover-1',sourceSerial:1,sourceSha256:'a'.repeat(64)}});
const current={state:'current',version:1,digest:'a'.repeat(64)};

test('uses the actual latest dated asset edition, inclusive UTC 30-day bounds, no invented dates',()=>{
  const rows=[row('expired','A',1,'2026-12-12'),row('today','A',2,'2026-12-13'),row('inclusive','B',1,'2027-01-12'),
    row('beyond','C',1,'2027-01-13'),row('old-near','D',1,'2026-12-14'),row('new-outside','D',2,'2027-01-16'),
    row('invalid','E',1,'2026-12-32')];
  assert.deepEqual(dueWarrantyDateReviews(latestWarrantyEditions(rows).values(),'2026-12-13').map(r=>r.id),['today','inclusive']);
  assert.deepEqual(dueWarrantyDateReviews(rows,'2026-02-30'),[]);
});

test('requires the exact current authorized asset edition and server-verified turnover version',()=>{
  const asset=row('current','A',1,'2026-12-15');
  assert.equal(isCurrentWarrantyDateReview(asset,[asset],current),true);
  for(const state of ['superseded','changed','blocked','legacy','unknown'])assert.equal(isCurrentWarrantyDateReview(asset,[asset],{...current,state}),false);
  for(const editions of [[],[asset,asset],[asset,row('new','A',2,'2026-12-16')],[row('other','B',1,'2026-12-15')],
    [{...asset,data:{...asset.data,sourceId:'turnover-foreign'}}],[{...asset,data:{...asset.data,endsOn:'2026-12-16'}}]]){
    assert.equal(isCurrentWarrantyDateReview(asset,editions,current),false);
  }
  assert.equal(isCurrentWarrantyDateReview(asset,[asset],{...current,digest:'b'.repeat(64)}),false);
  assert.equal(isCurrentWarrantyDateReview(asset,[asset],{...current,version:2}),false);
});
