import assert from 'node:assert/strict';
import test from 'node:test';
import { churchContract } from '../src/lib/industry/church.js';

const serviceId='97e994c7-293e-40e9-b9d9-6d29c919a4fc';
const blocker=churchContract.service_blocker;
const open={status:'open',data:blocker.parse({serviceId,owner:'AV',due:'2026-12-19',detail:'Verify rack power',decision:''})};
test('a readiness blocker requires a real due date and an explicit closing decision',()=>{
  assert.throws(()=>blocker.parse({...open.data,due:'2026-02-29'}));
  assert.throws(()=>blocker.validateState({...open,status:'resolved'},open),/decision note/);
  assert.doesNotThrow(()=>blocker.validateState({...open,status:'resolved',data:{...open.data,decision:'Power on and verified'}},open));
});
test('cannot change reviewed blocker evidence or overwrite a locked exception',()=>{
  const signed={status:'exception',data:{...open.data,decision:'Use separate supervised power source'}};
  assert.throws(()=>blocker.validateState({...signed,data:{...signed.data,detail:'Different evidence'}},open),/latest blocker/);
  assert.doesNotThrow(()=>blocker.validateState(signed,open));
  assert.throws(()=>blocker.validateState({...signed,data:{...signed.data,decision:'Overwrite'}},signed),/locked/);
});
test('after-action records are manager-authored and immutable',()=>{
  const packet=churchContract.service_after_action;
  const record={status:'recorded',data:packet.parse({serviceId,summary:'Held with supervised power',followUp:'Replace rack outlet'})};
  assert.equal(packet.managerWriteOnly,true);
  assert.doesNotThrow(()=>packet.validateState(record));
  assert.throws(()=>packet.validateState({...record,data:{...record.data,summary:'Modified'}},record),/locked/);
});
