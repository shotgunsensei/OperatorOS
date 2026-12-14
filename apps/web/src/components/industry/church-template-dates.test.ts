import assert from 'node:assert/strict';
import test from 'node:test';
import { churchTemplateDates } from './church-template-dates.js';

const schedule={tenantId:'one',title:'Sunday Worship',time:'09:15',location:'Main campus',weeklyDay:'0'};
const sample={kind:'service',title:'Sunday Worship',tenantId:'one',status:'planned',
  data:{date:'2027-03-14',time:'09:15',location:'Main Campus'}};
test('uses four civil Sundays through DST without moving the local time or hiding another campus',()=>{
  const picks=churchTemplateDates('2027-03-07',schedule,[sample,{...sample,tenantId:'two',data:{...sample.data,date:'2027-03-07'}},
    {...sample,data:{...sample.data,date:'2027-03-21',location:'North campus'}},
    {...sample,status:'cancelled',data:{...sample.data,date:'2027-03-28'}}]);
  assert.deepEqual(picks,[{date:'2027-03-07',occupied:false},{date:'2027-03-14',occupied:true},
    {date:'2027-03-21',occupied:false},{date:'2027-03-28',occupied:false}]);
  assert.equal(schedule.time,'09:15');
});
test('falls back to manual for legacy or invalid input and advances across year boundary',()=>{
  assert.deepEqual(churchTemplateDates('2027-02-29',schedule,[]),[]);
  assert.deepEqual(churchTemplateDates('2027-03-07',{...schedule,weeklyDay:''},[]),[]);
  assert.deepEqual(churchTemplateDates('2026-12-28',schedule,[]).map(x=>x.date),
    ['2027-01-03','2027-01-10','2027-01-17','2027-01-24']);
});
