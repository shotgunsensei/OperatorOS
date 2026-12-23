import {test} from 'node:test';
import assert from 'node:assert/strict';
import {crewAssigneeKey,crewAssigneeOptions,crewAssigneeMatches} from '../src/components/industry/permit-crew-assignee-filter.ts';
test('recorded labels are exact, not normalized identity claims; null and blank are unverified',()=>{
  assert.equal(crewAssigneeKey('Crew A'),'label:Crew A');
  assert.equal(crewAssigneeKey('crew a'),'label:crew a');
  assert.equal(crewAssigneeKey(null),'unverified');
  assert.equal(crewAssigneeKey(' '),'unverified');
  assert.equal(crewAssigneeKey('unverified'),'label:unverified');
  assert.equal(crewAssigneeMatches('Crew A','label:Crew A'),true);
  assert.equal(crewAssigneeMatches('crew a','label:Crew A'),false);
  assert.equal(crewAssigneeMatches(null,'all'),true);
  assert.equal(crewAssigneeMatches(null,'unverified'),true);
  assert.equal(crewAssigneeMatches('Crew A','label:Removed crew'),false);
});
test('options deduplicate only identical recorded labels, never join similar names',()=>{
  const result=crewAssigneeOptions(['Crew A','Crew A','Crew B','crew a',null,' ']);
  assert.equal(result.length,3);
  assert.deepEqual(new Set(result.map(x=>x.key)),new Set(['label:Crew A','label:Crew B','label:crew a']));
});
