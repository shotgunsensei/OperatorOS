import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {Pool} from 'pg';
import {applyPropertyJournalClosePilotSchema} from '../../src/lib/industry/property-journal-close-pilot-schema.js';
import {propertyJournalClosePilot} from '../../src/lib/industry/property-journal-close-pilot.js';
import {journalDigest,type Scope} from '../../src/lib/industry/property-journal-close-pilot-core.js';

// Test-only role layout. The runtime cannot be a database/schema owner. Do not
// use these roles or passwords outside the dedicated disposable fixture.
// Runtime SQL remains trusted backend SQL, NOT a per-user RLS boundary.
const dbName='operatoros_hoa_privilege_test';
const port='55459';
const ns='hoa_journal_close_pilot';
const ownerRole='hoa_fixture_owner', runtimeRole='hoa_fixture_runtime', lifecycleRole='hoa_fixture_lifecycle';
const poolFor=(name:string,role:string)=>{
 const raw=process.env[name];assert.ok(raw,name);
 assert.equal(process.env.PARITY_DATABASE_IS_DISPOSABLE,'1');
 assert.equal(process.env.GITHUB_ACTIONS,'true');
 assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
 const url=new URL(raw);
 assert.equal(url.protocol,'postgresql:');
 assert.equal(url.hostname,'127.0.0.1');
 assert.equal(url.port,port);
 assert.equal(url.username,role);
 assert.equal(url.pathname,'/'+dbName);
 assert.equal(url.search,'');assert.equal(url.hash,'');
 return new Pool({connectionString:raw,max:2});
};
async function attest(pool:Pool,role:string){
 const {rows}=await pool.query(`SELECT current_user AS username,current_database() AS database,
 host(inet_server_addr()) AS host,current_setting('listen_addresses') AS listen,inet_server_port()::text AS port,
 (NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)) AS restricted,
 pg_has_role(current_user,'hoa_fixture_owner','MEMBER') AS can_owner,
 pg_has_role(current_user,'hoa_fixture_runtime','MEMBER') AS can_runtime,
 pg_has_role(current_user,'hoa_fixture_lifecycle','MEMBER') AS can_lifecycle
 FROM pg_roles WHERE rolname=current_user`);
 assert.deepEqual(rows,[{username:role,database:dbName,host:'127.0.0.1',listen:'127.0.0.1',port,
 restricted:true,can_owner:role===ownerRole,can_runtime:role===runtimeRole,can_lifecycle:role===lifecycleRole}]);
}
test('HOA journal restricted runtime can read/append, but only the separate lifecycle role may execute an explicitly approved unlink/purge',async()=>{
 const owner=poolFor('HOA_ROLE_OWNER_URL',ownerRole);
 const runtime=poolFor('HOA_ROLE_RUNTIME_URL',runtimeRole);
 const lifecycle=poolFor('HOA_ROLE_LIFECYCLE_URL',lifecycleRole);
 const target=randomUUID(),neighbor=randomUUID(),prep=randomUUID(),reviewer=randomUUID(),other=randomUUID();
 const prepMembership=randomUUID(),reviewMember=randomUUID(),neighborMember=randomUUID();
 const scope:Scope={tenantId:target,fund:'operating',period:'2026-12'};
 const sibling:Scope={...scope,tenantId:neighbor};
 const actor={tenantId:target,actorId:prep},review={tenantId:target,actorId:reviewer};
 const opening={type:'open',chartVersion:1,policyDigest:journalDigest('synthetic approved chart'),
 openingSourceDigest:journalDigest('synthetic statement'),
 accounts:[{id:'bank',kind:'asset',bank:true,openingCents:1000},{id:'capital',kind:'equity',bank:false,openingCents:-1000}]};
 const denied=(sql:string,args:unknown[]=[])=>assert.rejects(runtime.query(sql,args),{code:'42501'});
 const lifecycleCall=async(method:'unlink_user'|'purge_tenant',id:string)=>{
  const client=await lifecycle.connect();
  try{
   await client.query('BEGIN');
   if(method==='unlink_user')await client.query("SELECT set_config('operatoros.hoa_journal_user_erase',$1,true)",[id]);
   else {
    await client.query("SELECT set_config('operatoros.tenant_hard_delete','on',true)");
    await client.query("SELECT set_config('operatoros.hoa_journal_purge_target',$1,true)",[id]);
   }
   const result=await client.query<{allowed:boolean}>(`SELECT ${ns}.${method}($1) AS allowed`,[id]);
   await client.query('COMMIT');return result.rows[0].allowed;
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
 };
 try{
  await attest(owner,ownerRole);await attest(runtime,runtimeRole);await attest(lifecycle,lifecycleRole);
  const client=await owner.connect();
  try{await applyPropertyJournalClosePilotSchema(client);await applyPropertyJournalClosePilotSchema(client);}
  finally{client.release();}
  await owner.query(`
   REVOKE ALL ON SCHEMA hoa_journal_close_pilot FROM PUBLIC;
   REVOKE ALL ON ALL TABLES IN SCHEMA hoa_journal_close_pilot FROM PUBLIC;
   REVOKE ALL ON ALL FUNCTIONS IN SCHEMA hoa_journal_close_pilot FROM PUBLIC;
   GRANT USAGE ON SCHEMA hoa_journal_close_pilot TO hoa_fixture_runtime,hoa_fixture_lifecycle;
   GRANT SELECT ON hoa_journal_close_pilot.members TO hoa_fixture_runtime;
   GRANT SELECT,INSERT ON hoa_journal_close_pilot.periods,hoa_journal_close_pilot.events TO hoa_fixture_runtime;
   -- PostgreSQL row locks require UPDATE privilege on at least one column.
   -- Only the immutable tenant key is granted; the existing triggers reject
   -- changes to it, including for the identity mapping. No role/actor grant.
   GRANT UPDATE(tenant_id) ON hoa_journal_close_pilot.members,hoa_journal_close_pilot.periods TO hoa_fixture_runtime;
   GRANT EXECUTE ON FUNCTION hoa_journal_close_pilot.purge_tenant(text),hoa_journal_close_pilot.unlink_user(text) TO hoa_fixture_lifecycle;
  `);
  // Explicitly bind tenant/role grants with immutable membership IDs using
  // the administrative owner, never from the runtime or lifecycle connection.
  await owner.query(`INSERT INTO ${ns}.members(tenant_id,user_id,role,membership_id)
   VALUES($1,$2,'preparer',$4),($1,$3,'reviewer',$5),($6,$7,'preparer',$8)`,
   [target,prep,reviewer,prepMembership,reviewMember,neighbor,other,neighborMember]);
  const membership=new Map([[prep,prepMembership],[reviewer,reviewMember],[other,neighborMember]]);
  const service=propertyJournalClosePilot(runtime,async(_db,a,role,bound)=>
   membership.get(a.actorId)===bound&&((a.tenantId===target&&a.actorId===(role==='preparer'?prep:reviewer))||
   (a.tenantId===neighbor&&a.actorId===other&&role==='preparer')));
  assert.equal(await service.read(actor,sibling),null);
  assert.equal(await service.read({tenantId:target,actorId:other},scope),null);
  assert.deepEqual(await service.read(actor,scope),{role:'preparer',report:null});
  const req=randomUUID(),open=await service.execute(actor,scope,req,opening);
  assert.ok(open);
  assert.deepEqual((await service.execute(actor,scope,req,opening))?.receipt,open.receipt);
  assert.deepEqual((await service.readRequest(actor,scope,req))?.receipt,open.receipt);
  assert.equal(await service.readRequest(review,scope,req),null);
  assert.equal(await service.execute(actor,scope,randomUUID(),{type:'review-opening',openingDigest:open.report.openingDigest}),null);
  const reviewed=await service.execute(review,scope,randomUUID(),{type:'review-opening',openingDigest:open.report.openingDigest});
  assert.ok(reviewed);
  const updated=await service.read(actor,scope);assert.deepEqual(updated?.report,reviewed.report);
  membership.set(prep,randomUUID());
  assert.equal(await service.read(actor,scope),null);
  assert.equal(await service.readRequest(actor,scope,req),null);
  membership.set(prep,prepMembership);
  assert.ok(await service.execute({tenantId:neighbor,actorId:other},sibling,randomUUID(),opening));
  // Security proofs use a genuinely distinct login; not SET ROLE as owner.
  const before=(await owner.query(`SELECT tenant_id,seq,actor_ref::text,event_digest FROM ${ns}.events ORDER BY tenant_id,seq`)).rows;
  assert.equal(before.length,3);
  await denied('SET ROLE hoa_fixture_owner');
  await denied('SET ROLE hoa_fixture_lifecycle');
  await denied(`SELECT * FROM ${ns}.retention_policy`);
  await denied(`INSERT INTO ${ns}.retention_policy(tenant_id,legal_hold) VALUES($1,false)`,[target]);
  await denied(`UPDATE ${ns}.retention_policy SET legal_hold=false WHERE tenant_id=$1`,[target]);
  await denied(`DELETE FROM ${ns}.retention_policy WHERE tenant_id=$1`,[target]);
  await denied(`INSERT INTO ${ns}.purge_permits(tenant_id,transaction_id,snapshot_digest) VALUES($1,txid_current(),$2)`,[target,journalDigest('forged')]);
  await denied(`INSERT INTO ${ns}.unlink_permits(user_id,transaction_id) VALUES($1,txid_current())`,[prep]);
  await denied(`SELECT ${ns}.purge_tenant($1)`,[target]);
  await denied(`SELECT ${ns}.unlink_user($1)`,[prep]);
  await denied(`SELECT ${ns}.tenant_snapshot($1)`,[target]);
  await denied(`UPDATE ${ns}.events SET event_digest=$1 WHERE tenant_id=$2`,[journalDigest('forged'),target]);
  await denied(`DELETE FROM ${ns}.events WHERE tenant_id=$1`,[target]);
  await denied(`TRUNCATE TABLE ${ns}.events`);
  await denied(`ALTER TABLE ${ns}.events DISABLE TRIGGER ALL`);
  await denied(`ALTER SCHEMA ${ns} RENAME TO invalid_schema`);
  await denied(`CREATE TABLE ${ns}.intrusion(id int)`);
  await denied(`INSERT INTO ${ns}.members(tenant_id,user_id,role,membership_id) VALUES($1,$2,'reviewer',$3)`,[target,other,neighborMember]);
  await denied(`UPDATE ${ns}.members SET role='reviewer' WHERE tenant_id=$1 AND user_id=$2`,[target,prep]);
  await denied(`UPDATE ${ns}.members SET membership_id=$1 WHERE tenant_id=$2 AND user_id=$3`,[reviewMember,target,prep]);
  await assert.rejects(runtime.query(`UPDATE ${ns}.members SET tenant_id=$1 WHERE tenant_id=$2 AND user_id=$3`,[neighbor,target,prep]),{code:'55000'});
  await assert.rejects(runtime.query(`UPDATE ${ns}.periods SET tenant_id=$1 WHERE tenant_id=$2`,[neighbor,target]),{code:'55000'});
  assert.deepEqual((await owner.query(`SELECT tenant_id,seq,actor_ref::text,event_digest FROM ${ns}.events ORDER BY tenant_id,seq`)).rows,before);
  // Lifecycle login has no raw DML or policy administration rights, and cannot
  // call successfully without an affirmative exact, unexpired approval.
  await assert.rejects(lifecycle.query(`UPDATE ${ns}.retention_policy SET legal_hold=false WHERE tenant_id=$1`,[target]),{code:'42501'});
  await assert.rejects(lifecycle.query(`DELETE FROM ${ns}.events WHERE tenant_id=$1`,[target]),{code:'42501'});
  await assert.rejects(lifecycle.query(`INSERT INTO ${ns}.unlink_permits(user_id,transaction_id) VALUES($1,txid_current())`,[prep]),{code:'42501'});
  assert.equal(await lifecycleCall('unlink_user',prep),false);
  assert.equal(await lifecycleCall('purge_tenant',target),false);
  await owner.query(`INSERT INTO ${ns}.retention_policy(tenant_id,legal_hold,unlink_approval_digest,unlink_valid_until)
   VALUES($1,true,$2,now()+interval '1 hour')`,[target,journalDigest('synthetic unlink approval')]);
  assert.equal(await lifecycleCall('unlink_user',prep),false);
  await owner.query(`UPDATE ${ns}.retention_policy SET legal_hold=false WHERE tenant_id=$1`,[target]);
  assert.equal(await lifecycleCall('unlink_user',prep),true);
  assert.equal(await service.read(actor,scope),null);
  assert.deepEqual((await owner.query(`SELECT tenant_id,seq,actor_ref::text,event_digest FROM ${ns}.events ORDER BY tenant_id,seq`)).rows,before);
  assert.equal(await lifecycleCall('purge_tenant',target),false);
  const snapshot=(await owner.query<{digest:string}>(`SELECT ${ns}.tenant_snapshot($1) AS digest`,[target])).rows[0].digest;
  await owner.query(`UPDATE ${ns}.retention_policy SET purge_approval_digest=$2,purge_snapshot_digest=$3,purge_valid_until=now()+interval '1 hour' WHERE tenant_id=$1`,
   [target,journalDigest('synthetic exact purge approval'),snapshot]);
  assert.equal(await lifecycleCall('purge_tenant',target),true);
  assert.deepEqual((await owner.query(`SELECT tenant_id,seq,actor_ref::text,event_digest FROM ${ns}.events ORDER BY tenant_id,seq`)).rows,before.filter(row=>row.tenant_id===neighbor));
  assert.equal((await owner.query(`SELECT count(*)::int n FROM ${ns}.purge_permits`)).rows[0].n,0);
  assert.equal((await owner.query(`SELECT count(*)::int n FROM ${ns}.unlink_permits`)).rows[0].n,0);
 }finally{await Promise.all([owner.end(),runtime.end(),lifecycle.end()]);}
});
