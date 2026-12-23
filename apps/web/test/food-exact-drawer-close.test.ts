import assert from 'node:assert/strict';
import test from 'node:test';
import { readDrawerCloseMarker, exactDrawerCloseReceipt, drawerCloseMarkerKey } from '../src/components/industry/food-exact-drawer-close.ts';
const basis={tenant:'tenant-a',station:'station-a',drawerId:'original-drawer',openingFloatCents:1000,countedCents:1200};
const receipt={drawerId:basis.drawerId,openingFloatCents:1000,appliedCashCents:300,movementNetCents:-50,refundedCashCents:0,expectedCents:1250,countedCents:1200,varianceCents:-50,closedAt:'2026-12-14T00:00:00Z'};
test('closing marker is scoped and reopens original physical blind count',()=>{
 assert.deepEqual(readDrawerCloseMarker(JSON.stringify(basis),basis.tenant,basis.station),basis);
 assert.equal(readDrawerCloseMarker(null,basis.tenant,basis.station),null);
 assert.throws(()=>readDrawerCloseMarker(JSON.stringify(basis),'other',basis.station));
 assert.throws(()=>readDrawerCloseMarker(JSON.stringify({...basis,countedCents:-1}),basis.tenant,basis.station));
 assert.notEqual(drawerCloseMarkerKey('a:b','c'),drawerCloseMarkerKey('a','b:c'));
});
test('old drawer seal must match original identity, float, counted cents, and arithmetic exactly',()=>{
 assert.equal(exactDrawerCloseReceipt(receipt,basis),true);
 assert.equal(exactDrawerCloseReceipt({...receipt,drawerId:'new-drawer'},basis),false);
 assert.equal(exactDrawerCloseReceipt({...receipt,countedCents:1250},basis),false);
 assert.equal(exactDrawerCloseReceipt({...receipt,varianceCents:0},basis),false);
 assert.equal(exactDrawerCloseReceipt({...receipt,expectedCents:1200,varianceCents:0},basis),false);
});
