import test from 'node:test';
import assert from 'node:assert/strict';
import { getChurchRunOfShow, type ChurchCue } from './church-run-of-show.js';
const ref = { id: 'service-one', tenantId: 'church-one', status: 'planned' };
const cue = (id: string, time: string, status = 'waiting', changes: Partial<ChurchCue> = {}): ChurchCue => ({
  id, tenantId: ref.tenantId, title: id, status, kind: 'service_cue', data: { serviceId: ref.id, time }, ...changes,
});
test('uses persisted order with a stable tie break and excludes unrelated/private tenant records', () => {
  const first = cue('z', '09:00', 'done');
  const current = cue('a', '09:05');
  const after = cue('b', '09:05');
  const run = getChurchRunOfShow(ref, [after, first, current, cue('before', '08:00', 'waiting', {tenantId:'other'}),
    cue('other-service','07:00','waiting',{data:{serviceId:'another',time:'07:00'}}),
    cue('other-kind','06:00','waiting',{kind:'coverage'}),
    cue('unexpected','05:00','unknown')]);
  assert.deepEqual(run.cues.map(r => r.id), ['z','a','b']);
  assert.equal(run.completed, 1);
  assert.equal(run.current?.id, 'a');
  assert.equal(run.next?.id, 'b');
});
test('completing advances, reopening restores order, and terminal plans offer no current action', () => {
  const one = cue('one','09:00'), two = cue('two','09:15');
  assert.equal(getChurchRunOfShow(ref,[{...one,status:'done'},two]).current?.id,'two');
  assert.equal(getChurchRunOfShow(ref,[one,{...two,status:'done'}]).current?.id,'one');
  assert.equal(getChurchRunOfShow(ref,[{...one,status:'done'}]).current,undefined);
  assert.equal(getChurchRunOfShow(ref,[]).next,undefined);
  for (const status of ['cancelled','completed']) {
    const ended = getChurchRunOfShow({...ref,status},[one,two]);
    assert.equal(ended.current,undefined);
    assert.equal(ended.next,undefined);
    assert.equal(ended.cues.length,2);
  }
});

test('A skipped program item is retained and never counted as completed',()=>{
  const run=getChurchRunOfShow(ref,[cue('one','09:00','skipped'),cue('two','09:15','waiting'),cue('three','09:30','done')]);
  assert.equal(run.cues.length,3);assert.equal(run.completed,1);assert.equal(run.skipped,1);assert.equal(run.current?.id,'two');
});
