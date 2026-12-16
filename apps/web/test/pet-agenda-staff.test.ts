import assert from 'node:assert/strict';
import test from 'node:test';
import {buildPetAgendaStaff} from '../src/components/industry/pet-agenda-staff.js';

const qualification=(id:string,workerId:string)=>({id,data:{workerId}});
const visit=(staff:string,workerQualificationId?:string)=>({data:{staff,workerQualificationId}});

test('qualified agenda filters track exact worker identity across renewals without merging namesakes or legacy entries',()=>{
  const first = visit('Morgan Lee','q-first');
  const renewed = visit('M. Lee','q-renewed');
  const second = visit('Morgan Lee','q-second');
  const legacy = visit('  MORGAN  Lee ');
  const unmapped = visit('Morgan Lee','q-unmapped');
  const result = buildPetAgendaStaff([first,renewed,second,legacy,unmapped],[
    qualification('q-first','worker-a'),qualification('q-renewed','worker-a'),qualification('q-second','worker-b'),
  ]);
  assert.equal(result.options.length,4);
  assert.equal(result.keyFor(first),result.keyFor(renewed));
  assert.equal(new Set([first,second,legacy,unmapped].map(result.keyFor)).size,4);
  assert.equal(result.keyFor(legacy),result.keyFor(visit('morgan lee')));
  assert.match(result.options.find(option=>option.key===result.keyFor(legacy))!.label,/name only/);
  assert.match(result.options.find(option=>option.key===result.keyFor(unmapped))!.label,/assignment unverified/);
  assert.equal(new Set(result.options.map(option=>option.label)).size,4);
  assert.deepEqual([first,renewed,second,legacy,unmapped].filter(row=>result.keyFor(row)===result.keyFor(first)),[first,renewed]);
});

test('staff without a name are not falsely associated with a legacy name filter',()=>{
  const unnamed = visit('');
  const linked = visit('','q-unmapped');
  const result = buildPetAgendaStaff([unnamed,linked],[]);
  assert.equal(result.keyFor(unnamed),'');
  assert.notEqual(result.keyFor(linked),'');
  assert.equal(result.options.length,1);
});
