import test from 'node:test';
import assert from 'node:assert/strict';
import {churchFollowOnResourceRequest} from '../src/components/industry/church-resource-follow-on.ts';
test('follow-on resource request retains overnight phase offsets only and revalidates the exact new campus dates',()=>{
  const tenantId='church';
  const campus={id:'campus',tenantId,kind:'church_campus',status:'active',data:{timeZone:'America/New_York'}};
  const resource={id:'room',tenantId,kind:'church_resource',status:'active',data:{campusId:campus.id,campusTimeZone:campus.data.timeZone}};
  const source={id:'old',tenantId,kind:'resource_reservation',title:'Concert',status:'approved',version:6,
    data:{resourceId:resource.id,date:'2027-10-23',setupStart:'23:30',useStart:'00:05',useDate:'2027-10-24',useEnd:'01:15',
      useEndDate:'2027-10-24',resetEnd:'02:30',resetDate:'2027-10-24',approvalRef:'PRIVATE'}};
  const args={tenantId,campus,resource,source,today:'2027-10-23',targetDate:'2027-10-30'};
  const immutable=structuredClone(source);
  assert.deepEqual(churchFollowOnResourceRequest(args),{kind:'resource_reservation',status:'requested',title:'Concert',data:{
    resourceId:'room',date:'2027-10-30',setupStart:'23:30',useStart:'00:05',useDate:'2027-10-31',useEnd:'01:15',
    useEndDate:'2027-10-31',resetEnd:'02:30',resetDate:'2027-10-31'}});
  assert.deepEqual(source,immutable);
  assert.throws(()=>churchFollowOnResourceRequest({...args,targetDate:'2027-11-06'}),/repeats in the campus clock/);
  assert.throws(()=>churchFollowOnResourceRequest({...args,targetDate:'2027-10-23'}),/different valid booking date/);
  assert.throws(()=>churchFollowOnResourceRequest({...args,targetDate:'2027-10-21'}),/not in the past/);
  assert.throws(()=>churchFollowOnResourceRequest({...args,campus:{...campus,tenantId:'foreign'}}),/campus clock could not be verified/);
  assert.throws(()=>churchFollowOnResourceRequest({...args,resource:{...resource,status:'retired'}}),/exact reservation and active resource/);
  assert.throws(()=>churchFollowOnResourceRequest({...args,source:{...source,status:'cancelled'}}),/exact reservation and active resource/);
});
