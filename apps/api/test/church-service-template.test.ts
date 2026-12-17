import assert from 'node:assert/strict';
import test from 'node:test';
import { churchContract } from '../src/lib/industry/church.js';

const fields={serviceName:' Sunday Service ',time:'09:15',location:'Main campus'};
test('service templates are manager-write defaults, not dated services or volunteer records',()=>{
  const template=churchContract.service_template;
  assert.equal(template.initial,'active');
  assert.equal(template.managerWriteOnly,true);
  assert.deepEqual(template.parse(fields),{serviceName:'Sunday Service',time:'09:15',location:'Main campus'});
  for(const data of [{...fields,time:'24:00'},{...fields,serviceName:'x'},
    {...fields,date:'2027-01-10'},{...fields,handoff:'Keep private'},{...fields,volunteerId:'secret'},
    {...fields,cues:'Earlier service'},{...fields,tenantId:'other'}]) assert.throws(()=>template.parse(data));
});
test('manager can retire a defaults record; historical templates reject all further updates',()=>{
  const template=churchContract.service_template;
  const data=template.parse(fields);
  assert.deepEqual(template.transitions,{active:['retired'],retired:[]});
  template.validateState({status:'retired',data},{status:'active',data});
  assert.throws(()=>template.validateState({status:'retired',data},{status:'retired',data}),/retired/i);
  assert.throws(()=>template.validateState({status:'active',data},{status:'retired',data}),/retired/i);
});

test('weekly template weekday is opt-in; unknown or inappropriate settings are rejected',()=>{
  const template=churchContract.service_template;
  assert.deepEqual(template.parse({...fields,weeklyDay:'0'}),{serviceName:'Sunday Service',time:'09:15',location:'Main campus',weeklyDay:'0'});
  assert.deepEqual(template.parse({...fields,weeklyDay:''}),template.parse(fields));
  for(const weeklyDay of ['7','Sunday',0]) assert.throws(()=>template.parse({...fields,weeklyDay}));
});
