import {test} from 'node:test';
import assert from 'node:assert/strict';
import {foodVoidMarkerKey,readFoodVoidMarker,exactFoodVoidReceipt,currentFoodVoidOutcome} from '../src/components/industry/food-exact-ticket-void';

const basis={tenant:'synthetic',station:'truck',drawer:'drawer',orderId:'order',version:2,reasonDigest:'a'.repeat(64)};
const time='2026-12-20T12:00:00.000Z';
const receipt={orderId:'order',version:3,actorId:'cashier',reason:'Customer cancelled',voidedAt:time};
const order={id:'order',stationId:'truck',drawerId:'drawer',version:3,remainingCents:500,quote:{totalCents:500,lines:[{name:'Soup'}]},voidedAt:time};

test('void marker is exact to tenant, truck, drawer and version and does not retain plaintext reason',()=>{
 assert.deepEqual(readFoodVoidMarker(JSON.stringify({...basis,reason:'private'}),'synthetic','truck','drawer'),basis);
 assert.throws(()=>readFoodVoidMarker(JSON.stringify(basis),'other','truck','drawer'));
 assert.throws(()=>readFoodVoidMarker(JSON.stringify(basis),'synthetic','truck','other'));
 assert.throws(()=>readFoodVoidMarker(JSON.stringify({...basis,reasonDigest:'plaintext'}),'synthetic','truck','drawer'));
 assert.throws(()=>readFoodVoidMarker(JSON.stringify({...basis,version:2_147_483_647}),'synthetic','truck','drawer'));
 assert.notEqual(foodVoidMarkerKey('synthetic','a:b','c'),foodVoidMarkerKey('synthetic','a','b:c'));
 assert.equal(readFoodVoidMarker(null,'synthetic','truck','drawer'),null);
});
test('successful void response needs the exact original ticket, revision, reason, actor and valid time',()=>{
 assert.deepEqual(exactFoodVoidReceipt(receipt,basis,'Customer cancelled'),{voidedAt:time});
 for(const bad of [{orderId:'other'},{version:4},{reason:'Different'},{actorId:null},{voidedAt:'bad'}])
   assert.equal(exactFoodVoidReceipt({...receipt,...bad},basis,'Customer cancelled'),null);
});
test('read-only recovery only trusts the exact scoped, versioned order and distinguishes changed versus still unpaid',()=>{
 assert.equal(currentFoodVoidOutcome(order,basis),'voided');
 assert.equal(currentFoodVoidOutcome({...order,version:2,voidedAt:null},basis),'unchanged');
 assert.equal(currentFoodVoidOutcome({...order,version:3,voidedAt:null,remainingCents:250},basis),'changed');
 assert.equal(currentFoodVoidOutcome({...order,version:4,voidedAt:null,remainingCents:0},basis),'changed');
 for(const bad of [{id:'other'},{drawerId:'other'},{stationId:'other'},{version:2},{voidedAt:'bad'},{remainingCents:250},{quote:null}])
   assert.equal(currentFoodVoidOutcome({...order,...bad},basis),'unknown');
});
