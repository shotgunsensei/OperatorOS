import {test} from 'node:test';
import assert from 'node:assert/strict';
import {responsibleOfficerKey,officerFilterOptions,officerFilterMatches} from '../src/components/industry/hoa-board-officer-filter.ts';
const officers=[{id:'first-abc123',name:'Alex'},{id:'second-def456',name:'Alex'},{id:'third-ghi789',name:'Jordan'}];
test('current assignment takes precedence, including absent or removed officers',()=>{
  const action={sourceOwnerId:officers[0].id,followthrough:null};
  assert.equal(responsibleOfficerKey(action,officers),'officer:first-abc123');
  assert.equal(responsibleOfficerKey({...action,followthrough:{officerId:officers[1].id}},officers),'officer:second-def456');
  assert.equal(responsibleOfficerKey({...action,followthrough:{officerId:'removed'}},officers),'unverified');
  assert.equal(responsibleOfficerKey({...action,followthrough:{officerId:null}},officers),'unverified');
  assert.equal(responsibleOfficerKey({...action,sourceOwnerId:'old'},officers),'unverified');
});
test('same-name officers retain distinct exact selections and unsupported selection cannot broaden',()=>{
  const options=officerFilterOptions(officers);
  assert.deepEqual(options.map(x=>x.key),officers.map(x=>'officer:'+x.id));
  assert.deepEqual(options.map(x=>x.label),['Alex · abc123','Alex · def456','Jordan']);
  const action={sourceOwnerId:officers[0].id,followthrough:{officerId:officers[1].id}};
  assert.equal(officerFilterMatches(action,officers,'officer:first-abc123'),false);
  assert.equal(officerFilterMatches(action,officers,'officer:second-def456'),true);
  assert.equal(officerFilterMatches(action,officers,'officer:removed'),false);
  assert.equal(officerFilterMatches(action,officers,'all'),true);
  assert.equal(officerFilterMatches({...action,followthrough:{officerId:'removed'}},officers,'unverified'),true);
});
