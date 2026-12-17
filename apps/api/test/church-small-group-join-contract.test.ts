import assert from 'node:assert/strict';
import test from 'node:test';
import { churchContract } from '../src/lib/industry/church.js';
test('small-group join requests default off and require an explicit opt-in',()=>{
  const group=churchContract.church_small_group,leaderUserId='8824fc51-05ea-4ebf-82ec-cab0ef92b9bc';
  assert.deepEqual(group.parse({leaderUserId}),{leaderUserId,joinRequests:'off'});
  assert.deepEqual(group.parse({leaderUserId,joinRequests:'on'}),{leaderUserId,joinRequests:'on'});
  assert.throws(()=>group.parse({leaderUserId,joinRequests:'public'}));
  assert.throws(()=>group.parse({leaderUserId,joinRequests:'on',phone:'not accepted'}));
  assert.equal(group.managerOnly,true);
});
