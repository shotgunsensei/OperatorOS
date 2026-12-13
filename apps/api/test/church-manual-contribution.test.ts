import assert from 'node:assert/strict';
import test from 'node:test';
import { validateChurchContributionBatch,buildChurchContributionReversal,parseChurchContributionPilot,
  parseStoredChurchContributionBatch } from '../src/lib/industry/church-manual-contribution.js';

const source={batchRef:'BATCH-ABC123',entries:[{entryRef:'ENTRY-ABC123',occurredOn:'2027-12-01',grossCents:1043,feeCents:43,
  netCents:1000,allocations:[{code:'GENERAL',cents:1000},{code:'PROGRAM',cents:43}]}]};
const today='2027-12-05';
test('manual historical contribution reconciles exact USD cents per entry and full batch',()=>{
  const good=validateChurchContributionBatch(source,today);
  assert.deepEqual(good.totals,{grossCents:1043,feeCents:43,netCents:1000,allocatedCents:1043});
  assert.equal(good.currency,'USD');
  assert.throws(()=>validateChurchContributionBatch({...source,entries:[{...source.entries[0],netCents:1001}]},today));
  assert.throws(()=>validateChurchContributionBatch({...source,entries:[{...source.entries[0],grossCents:1043.5}]},today));
  assert.throws(()=>validateChurchContributionBatch({...source,entries:[{...source.entries[0],occurredOn:today}]},today));
});
test('opaque historical references are unique, with no donor identity fields',()=>{
  assert.throws(()=>validateChurchContributionBatch({...source,entries:[{...source.entries[0],donorEmail:'fixture@example.test'}]},today));
  assert.throws(()=>validateChurchContributionBatch({...source,entries:[source.entries[0],source.entries[0]]},today));
  assert.throws(()=>validateChurchContributionBatch({...source,entries:[{...source.entries[0],allocations:
    [{code:'GENERAL',cents:1000},{code:'GENERAL',cents:43}]}]},today));
});
test('correction reverses exact previous cents without editing original and fails closed on corrupt storage',()=>{
  const original=validateChurchContributionBatch(source,today);
  const reversed=buildChurchContributionReversal(original);
  assert.deepEqual(reversed.totals,{grossCents:-1043,feeCents:-43,netCents:-1000,allocatedCents:-1043});
  assert.equal(reversed.entries[0].allocations[1].cents,-43);
  assert.equal(original.totals.grossCents,1043);
  assert.deepEqual(parseStoredChurchContributionBatch(JSON.stringify(original),today,false),original);
  assert.deepEqual(parseStoredChurchContributionBatch(JSON.stringify(reversed),today,true),reversed);
  assert.throws(()=>parseStoredChurchContributionBatch('{',today,false));
  assert.throws(()=>parseStoredChurchContributionBatch(JSON.stringify({...original,totals:reversed.totals}),today,false));
});
test('the pilot defaults off and accepts only nonoverlapping named finance principals in one tenant',()=>{
  const tenantId='af590cde-7f76-47db-98c6-3739cc5a05af',a='ca3145cc-3919-4c33-8956-972a37cb4eca',b='97cb745b-8126-47da-947d-78352c6fa306';
  assert.equal(parseChurchContributionPilot(undefined),null);
  assert.equal(parseChurchContributionPilot('{}'),null);
  assert.equal(parseChurchContributionPilot(JSON.stringify({tenantId,recorders:[a],reviewers:[a]})),null);
  assert.equal(parseChurchContributionPilot(JSON.stringify({tenantId,recorders:['*'],reviewers:[b]})),null);
  assert.deepEqual(parseChurchContributionPilot(JSON.stringify({tenantId,recorders:[a],reviewers:[b]})),{tenantId,recorders:[a],reviewers:[b]});
});
