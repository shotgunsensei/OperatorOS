import test from 'node:test';
import assert from 'node:assert/strict';
import {churchLoadedApprovalConflict} from '../src/components/industry/church-resource-approval-preview.ts';
test('preview finds exactly one manager-loaded overnight approved hold during reset, not adjacent or other resources',()=>{
  const tenantId='test-tenant',zone='America/New_York';
  const resource={id:'room',tenantId,kind:'church_resource',status:'active',data:{campusId:'campus',campusTimeZone:zone}};
  const campus={id:'campus',tenantId,kind:'church_campus',status:'active',data:{timeZone:zone}};
  const request={id:'request',tenantId,version:2,kind:'resource_reservation',status:'requested',
    data:{resourceId:'room',date:'2027-12-05',setupStart:'00:20',useStart:'00:30',useEnd:'01:00',resetEnd:'01:10'}};
  const held={id:'verified-hold',tenantId,version:7,kind:'resource_reservation',status:'approved',
    data:{resourceId:'room',date:'2027-12-04',setupStart:'22:30',useStart:'23:00',useEnd:'23:50',resetDate:'2027-12-05',resetEnd:'00:30'}};
  const notHeld=[{...held,id:'other-tenant',tenantId:'outside'},{...held,id:'neighbor-room',data:{...held.data,resourceId:'else'}},
    {...held,id:'old',status:'completed'},{...held,id:'other-request',status:'requested'}];
  const lookup=(rows,chosen=request)=>churchLoadedApprovalConflict(tenantId,chosen,resource,rows);
  assert.equal(lookup([campus,...notHeld]),null);
  assert.deepEqual(lookup([campus,held,...notHeld]),{id:'verified-hold',version:7,setupDate:'2027-12-04',setupStart:'22:30',
    resetDate:'2027-12-05',resetEnd:'00:30'});
  assert.equal(lookup([campus,held],{...request,data:{...request.data,setupStart:'00:30'}}),null);
  assert.equal(lookup([held]),null);
  assert.equal(lookup([campus,held,{...held,version:8}]),null);
  assert.equal(lookup([campus,{...held,data:{...held.data,resetEnd:'n/a'}}]),null);
  assert.equal(lookup([campus,held],{...request,tenantId:'outside'}),null);
});
