import assert from 'node:assert/strict';
import test from 'node:test';
import type { TenantContext } from '../src/lib/tenant-auth.js';
import {
  FOOD_PICKUP_PILOT_TENANT_ENV,foodPickupPilotTenant,pickupPilotAuthority,validPickupPilotTenant,
} from '../src/lib/industry/food-register-pickup-pilot.js';

const selected='bbeb5ced-55f2-4059-b8b1-5ac38a422045';
const other='f022871b-5be7-4d82-9dca-63ed468a5426';
const context:TenantContext={tenantId:selected,tenantSlug:'pilot-synthetic',tenantType:'company',
  role:'member',membershipRole:'member',viaPlatformRole:false,status:'active',suspended:false};

test('pickup startup selects exactly one canonical workspace or stays off',()=>{
  for(const value of [undefined,null,'',true,'true','1','*',selected.toUpperCase(),selected+'\n',' '+selected,selected+','+other]){
    assert.equal(validPickupPilotTenant(value),null);
  }
  assert.equal(foodPickupPilotTenant({}),null);
  assert.equal(foodPickupPilotTenant({[FOOD_PICKUP_PILOT_TENANT_ENV]:selected}),selected);
});

test('pickup discovery/direct routes depend on an active selected workspace and real effective staff write authority',()=>{
  assert.deepEqual(pickupPilotAuthority(context,'user',selected),{manager:false});
  assert.deepEqual(pickupPilotAuthority(context,'manager',selected),{manager:true});
  assert.deepEqual(pickupPilotAuthority({...context,role:'owner',membershipRole:'owner'},'user',selected),{manager:true});
  assert.equal(pickupPilotAuthority(context,'viewer',selected),null);
  assert.equal(pickupPilotAuthority(context,'manager',other),null);
  assert.equal(pickupPilotAuthority(context,'manager',null),null);
  assert.equal(pickupPilotAuthority({...context,membershipRole:null},'manager',selected),null);
  assert.equal(pickupPilotAuthority({...context,viaPlatformRole:true},'manager',selected),null);
  assert.equal(pickupPilotAuthority({...context,status:'suspended',suspended:true},'manager',selected),null);
});
