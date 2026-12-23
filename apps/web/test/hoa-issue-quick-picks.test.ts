import {test} from 'node:test';
import assert from 'node:assert/strict';
import {issueStarter,issueDueDay,matchesWorkQueue,activeIssueUnit} from '../src/components/industry/hoa-issue-quick-picks.ts';
test('quick starters retain custom titles and explicitly chosen categories',()=>{
  assert.deepEqual(issueStarter('','other',false,'Water leak','plumbing'),{title:'Water leak',category:'plumbing'});
  assert.deepEqual(issueStarter('Custom repair','other',true,'Water leak','plumbing'),{title:'Custom repair',category:'other'});
  assert.deepEqual(issueStarter('','electrical',false,'Water leak','plumbing'),{title:'Water leak',category:'electrical'});
});
test('due shortcuts use calendar days including year boundaries',()=>{
  assert.equal(issueDueDay('2026-12-31',1),'2027-01-01');
  assert.equal(issueDueDay('2026-12-31',7),'2027-01-07');
  assert.equal(issueDueDay('2026-02-29',1),null);
});
test('urgent queue distinguishes priority from deadline and phase',()=>{
  assert.equal(matchesWorkQueue('urgent','reported','urgent',false),true);
  assert.equal(matchesWorkQueue('urgent','scheduled','standard',true),false);
  assert.equal(matchesWorkQueue('due','assigned','standard',true),true);
  assert.equal(matchesWorkQueue('urgent','accepted','urgent',true),false);
});
test('intake rejects inactive, foreign, and other-kind records',()=>{
  const unit={id:'u',tenantId:'t',status:'active',kind:'unit'};
  assert.equal(activeIssueUnit(unit,'t'),true);
  assert.equal(activeIssueUnit({...unit,status:'retired'},'t'),false);
  assert.equal(activeIssueUnit({...unit,tenantId:'other'},'t'),false);
  assert.equal(activeIssueUnit({...unit,kind:'maintenance'},'t'),false);
});
