import assert from 'node:assert/strict';
import test from 'node:test';
import { churchContract } from '../src/lib/industry/church.js';

test('free event capacity is bounded and published slot is not editable',()=>{
  const event=churchContract.church_free_event;
  const draft={status:'draft',data:event.parse({date:'2027-12-05',time:'09:00',location:'Hall',capacity:'1'})};
  const open={...draft,status:'open'};
  assert.equal(event.managerOnly,true);
  assert.deepEqual(event.transitions.open,['closed']);
  assert.throws(()=>event.parse({...draft.data,capacity:'201'}));
  assert.throws(()=>event.parse({...draft.data,amount:'1000'}));
  assert.doesNotThrow(()=>event.validateState(open,draft));
  assert.throws(()=>event.validateState({status:'closed',data:{...open.data,capacity:'2'}},open),/locked/);
  const closed={...open,status:'closed'};
  assert.doesNotThrow(()=>event.validateState(closed,open));
  assert.throws(()=>event.validateState(open,closed),/locked/);
});
