import assert from 'node:assert/strict';
import test from 'node:test';
import { churchContract } from '../src/lib/industry/church.js';

const groupId='8824fc51-05ea-4ebf-82ec-cab0ef92b9bc';
const volunteerId='a5c04d47-2fd0-4112-859a-16be91dbb9c2';
test('small group contracts limit coordinator access and require explicit removal',()=>{
  const group=churchContract.church_small_group, member=churchContract.church_small_group_member;
  assert.equal(group.managerOnly,true);assert.equal(member.managerOnly,true);
  const state={status:'active',data:group.parse({leaderUserId:volunteerId})};
  assert.throws(()=>group.validateState({...state,data:{leaderUserId:groupId}},state),/reassigning/);
  const assignment={status:'assigned',data:member.parse({groupId,volunteerId})};
  assert.doesNotThrow(()=>member.validateState({...assignment,status:'removed'},assignment));
  assert.throws(()=>member.validateState(assignment,{...assignment,status:'removed'}),/exact existing/);
});
test('coordinator meeting record has a civil date and cannot bypass scoped close',()=>{
  const meeting=churchContract.church_group_meeting;
  assert.equal(meeting.managerOnly,true);
  const date={groupId,date:'2027-12-05',time:'09:00'};
  assert.throws(()=>meeting.parse({...date,date:'2027-02-29'}));
  const state={status:'planned',data:meeting.parse(date)};
  assert.doesNotThrow(()=>meeting.validateState(state));
  assert.throws(()=>meeting.validateState(state,state),/scoped leader/);
});
