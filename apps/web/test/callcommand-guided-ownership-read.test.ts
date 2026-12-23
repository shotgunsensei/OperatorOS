import assert from 'node:assert/strict';
import test from 'node:test';
import {exactSetupOwnershipReview} from '../src/components/module-shells/callcommand-exact-setup.ts';
test('ownership review proves only a read of the exact order, never live readiness',()=>{
 const order={id:'setup-1',phone:'+19105550601',tenantId:'tenant-1'};
 const receipt={tenantId:order.tenantId,setupOrderId:order.id,phone:order.phone,numberOrderId:'number-1',ownership:'confirmed',changed:false,readyForLiveCalls:false};
 assert.equal(exactSetupOwnershipReview(receipt,order,order.tenantId),'confirmed');
 for(const patch of [{tenantId:'other'},{setupOrderId:'other'},{phone:'+19105550602'},{numberOrderId:null},{changed:true},{readyForLiveCalls:true},{ownership:'ready'}]){
  assert.equal(exactSetupOwnershipReview({...receipt,...patch},order,order.tenantId),'unverified');
 }
 for(const ownership of ['unconfirmed','unavailable'])assert.equal(exactSetupOwnershipReview({...receipt,ownership},order,order.tenantId),ownership);
});
