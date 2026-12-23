import assert from 'node:assert/strict';
import {test} from 'node:test';
import {PgDialect} from 'drizzle-orm/pg-core';
import type {SQL} from 'drizzle-orm';
import type {Pool} from 'pg';
import {verifyChurchGivingLedgerSchema,CHURCH_GIVING_LEDGER_DDL} from '../src/lib/industry/church-giving-ledger-schema.js';
import type {db} from '../src/db.js';
import {assertChurchGivingHardDeleteRetentionResolved,ChurchGivingRetentionDecisionRequired} from '../src/lib/industry/church-giving-ledger-lifecycle.js';
const id='fixture-user-id';
function fixture(responses:Record<string,unknown>[][]){
 const traces:{text:string;params:unknown[]}[]=[];
 const executor={execute:async(query:SQL)=>{
  const parsed=new PgDialect().sqlToQuery(query);
  traces.push({text:parsed.sql,params:parsed.params});
  const rows=responses.shift();if(!rows)throw Error('Unexpected query');
  return {rows};
 }} as unknown as Pick<typeof db,'execute'>;
 return {executor,traces};
}
test('hard-delete audit guard skips absent pilot table, checks surviving actor and grant-target links, and does not mutate evidence',async()=>{
 const absent=fixture([[{present:false}]]);
 await assertChurchGivingHardDeleteRetentionResolved(absent.executor,id);
 assert.equal(absent.traces.length,1);
 const clean=fixture([[{present:true}],[{id}],[{retained:false}]]);
 await assertChurchGivingHardDeleteRetentionResolved(clean.executor,id);
 assert.equal(clean.traces.length,3);
 assert.match(clean.traces[1].text,/FROM users WHERE id=\$1 FOR UPDATE/);
 assert.deepEqual(clean.traces[1].params,[id]);
 assert.match(clean.traces[2].text,/actor_id=\$1 OR \(kind='grant' AND command->>'targetUserId'=\$2\)/);
 assert.deepEqual(clean.traces[2].params,[id,id]);
 assert.ok(clean.traces.every(t=>/^\s*SELECT\b/i.test(t.text)));
 const linked=fixture([[{present:true}],[{id}],[{retained:true}]]);
 await assert.rejects(assertChurchGivingHardDeleteRetentionResolved(linked.executor,id),ChurchGivingRetentionDecisionRequired);
 assert.equal(linked.traces.length,3);
});
test('unverified table presence, exact user lock or history result fail closed without audit mutation',async()=>{
 for(const responses of [[[]],[[{present:true}],[]],[[{present:true}],[{id}],[]]]){
  const f=fixture(responses);
  await assert.rejects(assertChurchGivingHardDeleteRetentionResolved(f.executor,id));
  assert.ok(f.traces.every(t=>/^\s*SELECT\b/i.test(t.text)));
 }
});

test('membership binding schema refuses mount without validated exact cascade constraint and never silently backfills legacy grants',async()=>{
 const check=(bound:boolean)=>{
  const statements:string[]=[];
  const db={query:async(text:string)=>{
   statements.push(text);return {rows:text.includes('AS bound')?[{bound}]:[]};
  }} as unknown as Pick<Pool,'query'>;
  return {db,statements};
 };
 const wrong=check(false);
 await assert.rejects(verifyChurchGivingLedgerSchema(wrong.db),/membership binding is unavailable/);
 const right=check(true);await verifyChurchGivingLedgerSchema(right.db);
 assert.match(right.statements[1],/c\.confdeltype='c' AND c\.convalidated/);
 assert.match(right.statements[1],/c\.conkey=ARRAY\[a\.attnum\]/);
 assert.match(CHURCH_GIVING_LEDGER_DDL,/FOREIGN KEY\(membership_id\) REFERENCES tenant_users\(id\) ON DELETE CASCADE/);
 assert.doesNotMatch(CHURCH_GIVING_LEDGER_DDL,/UPDATE\s+church_giving_finance_grants\s+SET\s+membership_id/i);
});
