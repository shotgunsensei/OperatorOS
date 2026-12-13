import assert from 'node:assert/strict';
import test from 'node:test';
import { churchScheduleConflicts } from './church-availability.js';
const service={id:'current',tenantId:'t',kind:'service',status:'planned',data:{date:'2028-03-01',time:'09:00'}};
const other={...service,id:'parallel'};
const sample={id:'b',tenantId:'t',kind:'volunteer_blackout',status:'blocked',
  data:{volunteerId:'one',from:'2028-02-29',through:'2028-03-01'}};
const coverage={id:'c',tenantId:'t',kind:'coverage',status:'assigned',data:{serviceId:other.id,volunteerId:'two'}};
test('does not surface out of scope, withdrawn, other time or same-plan rows',()=>{
  const records=[sample,other,coverage,{...sample,id:'foreign',tenantId:'x',data:{...sample.data,volunteerId:'three'}},
    {...sample,id:'withdrawn',status:'withdrawn',data:{...sample.data,volunteerId:'four'}},
    {...coverage,id:'same',data:{serviceId:service.id,volunteerId:'five'}},
    {...other,id:'later',data:{...service.data,time:'10:00'}},
    {...coverage,id:'later-c',data:{serviceId:'later',volunteerId:'six'}}];
  assert.deepEqual([...churchScheduleConflicts(service,records)], [['one','unavailable'],['two','same_start']]);
  assert.equal(churchScheduleConflicts({...service,status:'completed'},records).size,0);
});
test('inclusive availability dates take priority independent of input order and cancelled plans do not block',()=>{
  assert.equal(churchScheduleConflicts(service,[other,sample,{...coverage,data:{...coverage.data,volunteerId:'one'}}]).get('one'),'unavailable');
  assert.equal(churchScheduleConflicts(service,[{...other,status:'cancelled'},coverage]).size,0);
  assert.equal(churchScheduleConflicts({...service,data:{...service.data,date:'2028-03-02'}},[sample]).size,0);
});
