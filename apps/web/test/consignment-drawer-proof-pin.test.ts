import test from 'node:test';
import assert from 'node:assert/strict';
import {sameSealedDrawer} from '../src/components/industry/consignment-drawer-proof-pin.ts';
const pin={id:'original',version:3,shiftOn:'2026-12-12',closedOn:'2026-12-13',expectedCents:2500,countedCents:2499,
  varianceCents:-1,receiptCount:5,receiptDigest:'a'.repeat(64)};
const result={id:pin.id,version:pin.version,archive:{...pin}};
test('variance review accepts only the exact sealed archive, not matching identifiers with different facts',()=>{
 assert.equal(sameSealedDrawer(pin,result),true);
 assert.equal(sameSealedDrawer(pin,{...result,id:'other'}),false);
 assert.equal(sameSealedDrawer(pin,{...result,version:2}),false);
 assert.equal(sameSealedDrawer(pin,{...result,archive:null}),false);
 for(const change of [{expectedCents:2501},{countedCents:2500},{varianceCents:0},{receiptCount:4},
  {receiptDigest:'b'.repeat(64)},{shiftOn:'2026-12-11'},{closedOn:'2026-12-14'}])
   assert.equal(sameSealedDrawer(pin,{...result,archive:{...result.archive,...change}}),false);
 assert.equal(sameSealedDrawer({...pin,receiptDigest:'bad'},{...result,archive:{...result.archive,receiptDigest:'bad'}}),false);
});
