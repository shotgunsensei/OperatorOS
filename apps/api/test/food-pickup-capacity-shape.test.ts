import assert from 'node:assert/strict';
import test from 'node:test';
import {pickupSlotPlan} from '../src/lib/industry/food-pickup-capacity-shape.js';

const input={date:'2090-10-19',stopVersion:1,baseRevision:0,paused:false,reviewed:true,timezone:'America/New_York',
  slots:[{start:'18:00',end:'18:30',limit:5},{start:'17:00',end:'17:30',limit:100}]};
test('canonical sorting and named service time zone',()=>{
  const plan=pickupSlotPlan.parse(input);assert.deepEqual(plan.slots,input.slots.slice().reverse());
  assert.equal(plan.timezone,'America/New_York');
  assert.equal(pickupSlotPlan.parse({...input,timezone:'UTC'}).timezone,'UTC');
});
test('overlap, wrong cap, backward time, invalid date/timezone and missing explicit review refused',()=>{
  for(const patch of [{slots:[input.slots[0],{start:'18:15',end:'18:45',limit:2}]},{slots:[{start:'00:01',end:'00:00',limit:2}]},
    {slots:[{...input.slots[0],limit:201}]},{timezone:'Foo/Bar'},{timezone:'-0500'},{reviewed:false},{date:'2090-02-29'}])
    assert.equal(pickupSlotPlan.safeParse({...input,...patch}).success,false);
  assert.equal(pickupSlotPlan.safeParse({...input,slots:[input.slots[0],{start:'18:30',end:'19:00',limit:2}]}).success,true);
});
