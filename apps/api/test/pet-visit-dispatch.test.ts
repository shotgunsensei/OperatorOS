import assert from 'node:assert/strict';
import {test} from 'node:test';
import {petContract} from '../src/lib/industry/pet.js';

const id='77777777-7777-4777-8777-777777777777';
test('late/missed dispatch records are manager private and retain original incident on resolution',()=>{
  const spec=petContract.visit_dispatch;
  assert.equal(spec.managerOnly,true);
  const incident={visitId:id,incident:'late',incidentNote:'First worker has not arrived.'};
  const data=spec.parse(incident);
  assert.deepEqual(spec.parse({...incident,expectedVisitVersion:7}),{...data,expectedVisitVersion:7});
  for(const value of [0,1.5,'7',Infinity])assert.throws(()=>spec.parse({...incident,expectedVisitVersion:value}),/PET_DISPATCH_VERSION_INVALID/);
  assert.throws(()=>spec.parse({...incident,incident:'coverage_gap',expectedVisitVersion:7}),/PET_DISPATCH_VERSION_INVALID/);
  assert.throws(()=>spec.parse({...incident,incident:'not-supported'}),/PET_DISPATCH_INCIDENT_INVALID/);
  assert.throws(()=>spec.parse({...incident,resolutionNote:'Missing replacement field'}),/PET_RECORD_INVALID/);
  assert.throws(()=>spec.validateState({status:'reassigned',data},{status:'open',data}),/Document the decision/);
  const closed=spec.parse({...incident,resolutionNote:'Manager found coverage.',replacementQualificationId:id});
  assert.doesNotThrow(()=>spec.validateState({status:'reassigned',data:closed},{status:'open',data}));
  assert.throws(()=>spec.validateState({status:'reassigned',data:closed},{status:'reassigned',data:closed}),/cannot be amended/);
  assert.throws(()=>spec.validateState({status:'closed_no_change',data:closed},{status:'open',data}),/replacement/);
  assert.throws(()=>spec.validateState({status:'reassigned',data:{...closed,incident:'missed'}},{status:'open',data}),/incident cannot be changed/i);
});
