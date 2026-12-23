import assert from 'node:assert/strict';
import test from 'node:test';
import {PgDialect} from 'drizzle-orm/pg-core';
import type {SQL} from 'drizzle-orm';
import {deletePropertyJournalTenantData,deletePropertyJournalUserData,PropertyJournalLifecycleHold} from '../src/lib/industry/property-journal-close-lifecycle.js';

const tenant='00000000-0000-4000-8000-000000000001',user='00000000-0000-4000-8000-000000000002';
const installed={members:true,periods:true,events:true,policy:true,purge_permits:true,unlink_permits:true,purge:true,unlink:true};
function executor(answers:Array<Record<string,unknown>[]|Error>){
 const calls:Array<{sql:string;params:unknown[]}>=[],dialect=new PgDialect();
 const e={execute:async(query:SQL)=>{
  const compiled=dialect.sqlToQuery(query);calls.push({sql:compiled.sql,params:compiled.params});
  const response=answers.shift();assert.ok(response,'unexpected SQL');
  if(response instanceof Error)throw response;
  return {rows:response};
 }};
 return {calls,exec:e as unknown as Parameters<typeof deletePropertyJournalTenantData>[0]};
}
test('uninstalled journal is no-op, partial installed lifecycle fails closed before any purge',async()=>{
 const absent=executor([[{present:false}]]);await deletePropertyJournalTenantData(absent.exec,tenant);assert.equal(absent.calls.length,1);
 const userAbsent=executor([[{present:false}]]);await deletePropertyJournalUserData(userAbsent.exec,user);assert.equal(userAbsent.calls.length,1);
 const partial=executor([[{present:true}],[{...installed,policy:false}]]);
 await assert.rejects(deletePropertyJournalTenantData(partial.exec,tenant),PropertyJournalLifecycleHold);assert.equal(partial.calls.length,2);
});
test('confirmed tenant scope invokes only the bound policy procedure; denied or unconfirmed context fails closed',async()=>{
 const denied=executor([[{present:true}],[installed],[{allowed:false}]]);
 await assert.rejects(deletePropertyJournalTenantData(denied.exec,tenant),PropertyJournalLifecycleHold);assert.equal(denied.calls.length,3);
 const held=executor([[{present:true}],[installed],[{allowed:true}],[],[{purged:false}]]);
 await assert.rejects(deletePropertyJournalTenantData(held.exec,tenant),PropertyJournalLifecycleHold);
 assert.deepEqual(held.calls[3].params,[tenant]);assert.deepEqual(held.calls[4].params,[tenant]);
 const success=executor([[{present:true}],[installed],[{allowed:true}],[],[{purged:true}],[]]);
 await deletePropertyJournalTenantData(success.exec,tenant);
 assert.deepEqual(success.calls[4].params,[tenant]);assert.match(success.calls[4].sql,/purge_tenant\(\$1::text\)/);
 assert.match(success.calls[5].sql,/purge_target','',true/);
 assert.equal(success.calls.some(c=>/DELETE\s+FROM/i.test(c.sql)),false,'no ordinary direct financial deletes');
 const clearFailed=executor([[{present:true}],[installed],[{allowed:true}],[],[{purged:true}],new Error('db failed')]);
 await assert.rejects(deletePropertyJournalTenantData(clearFailed.exec,tenant),/db failed/);
});
test('account hard-delete requires current soft deletion, exact user scope and approved mapping unlink',async()=>{
 const active=executor([[{present:true}],[installed],[]]);
 await assert.rejects(deletePropertyJournalUserData(active.exec,user),PropertyJournalLifecycleHold);
 const blocked=executor([[{present:true}],[installed],[{'?column?':1}],[],[{unlinked:false}]]);
 await assert.rejects(deletePropertyJournalUserData(blocked.exec,user),PropertyJournalLifecycleHold);
 assert.match(blocked.calls[2].sql,/status='deleted'.*deleted_at IS NOT NULL/);assert.equal(/FOR UPDATE/.test(blocked.calls[2].sql),false);
 assert.deepEqual(blocked.calls[4].params,[user]);
 const reactivated=executor([[{present:true}],[installed],[{'?column?':1}],[],[{unlinked:true}],[]]);
 await assert.rejects(deletePropertyJournalUserData(reactivated.exec,user),PropertyJournalLifecycleHold);
 assert.match(reactivated.calls[5].sql,/FOR UPDATE/);
 const ok=executor([[{present:true}],[installed],[{'?column?':1}],[],[{unlinked:true}],[{'?column?':1}],[]]);
 await deletePropertyJournalUserData(ok.exec,user);
 assert.match(ok.calls[4].sql,/unlink_user\(\$1::text\)/);assert.deepEqual(ok.calls[4].params,[user]);assert.match(ok.calls[5].sql,/FOR UPDATE/);
 assert.equal(ok.calls.some(c=>/DELETE\s+FROM/i.test(c.sql)),false);
});
