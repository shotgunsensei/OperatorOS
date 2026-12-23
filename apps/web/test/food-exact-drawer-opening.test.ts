import assert from 'node:assert/strict';
import test from 'node:test';
import {drawerOpeningMarkerKey,readDrawerOpeningMarker,exactDrawerOpeningReceipt} from '../src/components/industry/food-exact-drawer-opening.ts';
const basis={tenant:'tenant',station:'station',cashier:'cashier',drawerId:'44444444-4444-4444-8444-444444444444',floatCents:1000};
const receipt={id:basis.drawerId,stationId:basis.station,cashierId:basis.cashier,floatCents:1000,openedAt:'2026-12-23T13:00:00Z',closedAt:null};
test('opening marker is tenant scoped and cannot silently change cashier, station or cash',()=>{
 assert.deepEqual(readDrawerOpeningMarker(JSON.stringify(basis),basis.tenant),basis);
 assert.equal(readDrawerOpeningMarker(null,basis.tenant),null);
 for(const patch of [{tenant:'other'},{station:''},{cashier:''},{drawerId:'invalid'},{floatCents:-1},{floatCents:1.5}])assert.throws(()=>readDrawerOpeningMarker(JSON.stringify({...basis,...patch}),basis.tenant));
 assert.notEqual(drawerOpeningMarkerKey('tenant'),drawerOpeningMarkerKey('other'));
});
test('resume requires exact current open drawer, source station, cashier and amount',()=>{
 assert.equal(exactDrawerOpeningReceipt(receipt,basis),true);
 for(const patch of [{id:'wrong'},{stationId:'wrong'},{cashierId:'wrong'},{floatCents:1001},{openedAt:'invalid'},{closedAt:'2026-12-23T13:20:00Z'}])
  assert.equal(exactDrawerOpeningReceipt({...receipt,...patch},basis),false);
 assert.equal(exactDrawerOpeningReceipt(null,basis),false);
});
