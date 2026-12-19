import assert from 'node:assert/strict';
import test from 'node:test';
import {reviewWarrantyServiceWindow} from '../src/components/industry/construction-warranty-service-window.ts';
test('service window identifies the bad field and blocks zero, reversed or oversized visits',()=>{
  const start='2027-02-04T08:00';
  assert.deepEqual(reviewWarrantyServiceWindow('2027-02-30T08:00','2027-02-04T10:00'),{ok:false,field:'start'});
  for(const end of ['2027-02-04T07:59',start,'2027-02-05T00:01','2027-02-30T10:00']){
    assert.deepEqual(reviewWarrantyServiceWindow(start,end),{ok:false,field:'end'});
  }
});
test('service window supports overnight work and the exact sixteen-hour limit',()=>{
  const result=reviewWarrantyServiceWindow('2027-02-04T14:00','2027-02-05T06:00');
  assert.equal(result.ok,true);
  if(result.ok)assert.equal(Date.parse(result.endsAt)-Date.parse(result.startsAt),16*3600000);
});
