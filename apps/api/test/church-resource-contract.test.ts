import assert from 'node:assert/strict';
import test from 'node:test';
import { churchContract } from '../src/lib/industry/church.js';
const reservation=()=>churchContract.resource_reservation;
const data={resourceId:'344c3742-f73c-4d33-82a5-1f317460da78',
  date:'2028-02-29',setupStart:'08:30',useStart:'09:00',useEnd:'10:00',resetEnd:'10:15'};

test('resource codes are bounded and permanently identify manager-maintained room/equipment records',()=>{
  const contract=churchContract.church_resource;
  const input={code:'ROOM-01',category:'room',location:'Main campus'};
  assert.equal(contract.managerWriteOnly,true);
  assert.deepEqual(contract.parse(input),input);
  assert.throws(()=>contract.parse({...input,code:'room01'}));
  assert.throws(()=>contract.parse({...input,category:'vehicle'}));
  assert.throws(()=>contract.validateState({status:'retired',data:{...input,code:'ROOM-02'}},{status:'active',data:input}),/permanent/i);
});
test('reservations contain a same-day setup/use/reset window and only typed resource references',()=>{
  const contract=reservation();
  assert.equal(contract.initial,'requested');
  assert.deepEqual(contract.parent,{kind:'church_resource',field:'resourceId'});
  assert.deepEqual(contract.parse(data),data);
  assert.throws(()=>contract.parse({...data,date:'2027-02-29'}));
  assert.throws(()=>contract.parse({...data,resetEnd:'24:00'}));
  assert.throws(()=>contract.parse({...data,ownerId:data.resourceId}));
  contract.validateState({status:'requested',data},undefined);
  for(const candidate of [{...data,setupStart:'09:05'},{...data,useEnd:'09:00'},
    {...data,useStart:'23:00',useEnd:'01:00'},{...data,resetEnd:'09:59'}])
    assert.throws(()=>contract.validateState({status:'requested',data:candidate},undefined),/same day/i);
});
test('a reviewed reservation cannot change its date/window or reopen a completed record',()=>{
  const contract=reservation();
  const current={status:'requested',data};
  assert.deepEqual(contract.transitions,{requested:['approved','rejected','cancelled'],approved:['completed','cancelled'],
    rejected:[],cancelled:[],completed:[]});
  contract.validateState({status:'approved',data},current);
  assert.throws(()=>contract.validateState({status:'approved',data:{...data,resetEnd:'11:00'}},current),/cannot be changed/i);
  assert.throws(()=>contract.validateState({status:'completed',data},{status:'completed',data}),/closed/i);
});
