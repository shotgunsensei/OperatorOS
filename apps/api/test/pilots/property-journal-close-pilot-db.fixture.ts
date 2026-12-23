import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {Pool} from 'pg';
import {applyPropertyJournalClosePilotSchema} from '../../src/lib/industry/property-journal-close-pilot-schema.js';
import {propertyJournalClosePilot} from '../../src/lib/industry/property-journal-close-pilot.js';
import {journalDigest,type Scope} from '../../src/lib/industry/property-journal-close-pilot-core.js';

// Explicit fixture, deliberately not part of the required API glob until the
// root integrates a provisioned disposable schema. No production database use.
test('disposable journal closes one reviewed period, retries exact original receipt and prevents post-close edits',async()=>{
 const url=process.env.HOA_CLOSE_FIXTURE_DATABASE_URL;
 assert.ok(url,'Provide the dedicated disposable HOA_CLOSE_FIXTURE_DATABASE_URL');
 assert.equal(process.env.PARITY_DATABASE_IS_DISPOSABLE,'1');
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');
 assert.equal(parsed.username,'church_fixture');assert.equal(parsed.pathname,'/operatoros_hoa_journal_close_test');
 const pool=new Pool({connectionString:url});const tenantId=randomUUID(),prep=randomUUID(),reviewer=randomUUID(),neighbor=randomUUID();
 const prepMembership=randomUUID(),reviewerMembership=randomUUID(),neighborMembership=randomUUID();
 const currentMembership=new Map([[prep,prepMembership],[reviewer,reviewerMembership]]);
 const scope:Scope={tenantId,fund:'operating',period:'2026-12'};
 const actor={tenantId,actorId:prep},review={tenantId,actorId:reviewer};
 try{
  const db=await pool.connect();
  try{await applyPropertyJournalClosePilotSchema(db);await applyPropertyJournalClosePilotSchema(db);
   await db.query(`INSERT INTO hoa_journal_close_pilot.members(tenant_id,user_id,role,membership_id) VALUES($1,$2,'preparer',$5),($1,$3,'reviewer',$6),($4,$3,'reviewer',$7)`,[tenantId,prep,reviewer,neighbor,prepMembership,reviewerMembership,neighborMembership]);
  }finally{db.release();}
  // This fixture has no platform users/tenants; the real optional route
  // separately locks current module/tenant authority inside the transaction.
  const service=propertyJournalClosePilot(pool,async(_db,a,role,grantMembership)=>a.tenantId===tenantId&&a.actorId===(role==='preparer'?prep:reviewer)&&currentMembership.get(a.actorId)===grantMembership);
  const opening={type:'open',chartVersion:1,policyDigest:journalDigest('approved fixture policy'),openingSourceDigest:journalDigest('opening statement'),
   accounts:[{id:'bank',kind:'asset',bank:true,openingCents:1000},{id:'capital',kind:'equity',bank:false,openingCents:-1000},
   {id:'income',kind:'income',bank:false,openingCents:0}]};
  assert.deepEqual(await service.read(actor,scope),{role:'preparer',report:null});
  assert.equal(await service.read({tenantId:neighbor,actorId:reviewer},{...scope,tenantId:neighbor}),null);
  const requestId=randomUUID();
  const [first,duplicate]=await Promise.all([service.execute(actor,scope,requestId,opening),service.execute(actor,scope,requestId,opening)]);
  assert.ok(first);assert.ok(duplicate);assert.deepEqual(first.receipt,duplicate.receipt);
  const ref=(await pool.query('SELECT actor_ref::text FROM hoa_journal_close_pilot.members WHERE tenant_id=$1 AND user_id=$2',[tenantId,prep])).rows[0].actor_ref;
  assert.notEqual(ref,prep);assert.equal((await pool.query('SELECT actor_ref::text FROM hoa_journal_close_pilot.events WHERE tenant_id=$1',[tenantId])).rows[0].actor_ref,ref);
  assert.equal(await service.execute(actor,scope,requestId,{...opening,chartVersion:2}),null);
  assert.deepEqual((await service.readRequest(actor,scope,requestId))?.receipt,first.receipt);
  assert.equal(await service.readRequest(review,scope,requestId),null);
  // Ordinary tenant membership deletion then re-invite must not reactivate either grant.
  currentMembership.delete(prep);assert.equal(await service.read(actor,scope),null);
  const rejoined=randomUUID();currentMembership.set(prep,rejoined);
  assert.equal(await service.read(actor,scope),null);
  assert.equal(await service.readRequest(actor,scope,requestId),null);
  assert.equal(await service.execute(actor,scope,requestId,opening),null);
  // Explicit regrant to exact new membership retains the same actor reference.
  await pool.query('UPDATE hoa_journal_close_pilot.members SET membership_id=$3 WHERE tenant_id=$1 AND user_id=$2',[tenantId,prep,rejoined]);
  assert.equal((await pool.query('SELECT actor_ref::text FROM hoa_journal_close_pilot.members WHERE tenant_id=$1 AND user_id=$2',[tenantId,prep])).rows[0].actor_ref,ref);
  assert.deepEqual((await service.readRequest(actor,scope,requestId))?.receipt,first.receipt);
  // Even an explicitly reapproved role change cannot review one's own history.
  await pool.query("UPDATE hoa_journal_close_pilot.members SET role='reviewer' WHERE tenant_id=$1 AND user_id=$2",[tenantId,prep]);
  const roleChangeService=propertyJournalClosePilot(pool,async(_db,a,role,bound)=>
   a.tenantId===tenantId&&a.actorId===prep&&role==='reviewer'&&bound===rejoined);
  assert.equal(await roleChangeService.execute(actor,scope,randomUUID(),{type:'review-opening',openingDigest:first.report.openingDigest}),null);
  await pool.query("UPDATE hoa_journal_close_pilot.members SET role='preparer' WHERE tenant_id=$1 AND user_id=$2",[tenantId,prep]);
  currentMembership.delete(reviewer);currentMembership.set(reviewer,randomUUID());
  assert.equal(await service.execute(review,scope,randomUUID(),{type:'review-opening',openingDigest:first.report.openingDigest}),null);
  await pool.query('UPDATE hoa_journal_close_pilot.members SET membership_id=$3 WHERE tenant_id=$1 AND user_id=$2',[tenantId,reviewer,currentMembership.get(reviewer)]);
  const openReview=await service.execute(review,scope,randomUUID(),{type:'review-opening',openingDigest:first.report.openingDigest});assert.ok(openReview);
  const accepted=await service.execute(actor,scope,randomUUID(),{type:'entry',sourceDigest:journalDigest('deposit'),
   lines:[{accountId:'bank',side:'debit',cents:250},{accountId:'income',side:'credit',cents:250}]});
  assert.ok(accepted);const entry=accepted.report.entries[0];assert.equal(accepted.report.pendingEntries,1);
  assert.equal(await service.execute(actor,scope,randomUUID(),{type:'review-entry',entryId:entry.id,entryDigest:entry.digest}),null);
  assert.equal(await service.read({tenantId:neighbor,actorId:reviewer},{...scope,tenantId:neighbor}),null);
  assert.ok(await service.execute(review,scope,randomUUID(),{type:'review-entry',entryId:entry.id,entryDigest:entry.digest}));
  const reconciliation=await service.execute(actor,scope,randomUUID(),{type:'reconcile',accountId:'bank',
   statementDigest:journalDigest('statement'),statementEndingCents:1250,adjustments:[]});
  assert.ok(reconciliation?.report.snapshotDigest);
  const prepared=await service.execute(actor,scope,randomUUID(),{type:'prepare-close',snapshotDigest:reconciliation.report.snapshotDigest});
  assert.ok(prepared?.report.closeProposal);
  const close={type:'review-close',proposalId:prepared.report.closeProposal.id,snapshotDigest:prepared.report.closeProposal.snapshotDigest};
  const closeRequestId=randomUUID(),closed=await service.execute(review,scope,closeRequestId,close);
  assert.ok(closed);assert.equal(closed.report.status,'sealed-preview');assert.equal(closed.report.assets,1250);
  assert.deepEqual((await service.execute(review,scope,closeRequestId,close))?.receipt,closed.receipt);
  assert.equal(await service.execute(actor,scope,randomUUID(),{type:'entry',sourceDigest:journalDigest('late'),lines:entry.lines}),null);
  assert.deepEqual((await service.read(actor,scope))?.report,closed.report);
  assert.equal((await pool.query('SELECT count(*)::int n FROM hoa_journal_close_pilot.events WHERE tenant_id=$1',[tenantId])).rows[0].n,7);
  await assert.rejects(pool.query('UPDATE hoa_journal_close_pilot.events SET seq=1 WHERE tenant_id=$1',[tenantId]),{code:'55000'});
  await pool.query('UPDATE hoa_journal_close_pilot.members SET active=false WHERE tenant_id=$1 AND user_id=$2',[tenantId,prep]);
  assert.equal(await service.read(actor,scope),null);assert.equal(await service.readRequest(actor,scope,requestId),null);assert.equal(await service.execute(actor,scope,requestId,opening),null);
 }finally{await pool.end();}
});

test('approved lifecycle policy separates actor unlink from immutable financial evidence and exact tenant purge',async()=>{
 const url=process.env.HOA_CLOSE_FIXTURE_DATABASE_URL;assert.ok(url);assert.equal(process.env.PARITY_DATABASE_IS_DISPOSABLE,'1');
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.equal(parsed.username,'church_fixture');assert.equal(parsed.pathname,'/operatoros_hoa_journal_close_test');
 const pool=new Pool({connectionString:url});const target=randomUUID(),neighbor=randomUUID(),prep=randomUUID(),reviewer=randomUUID();
 const selection=(tenantId:string):Scope=>({tenantId,fund:'reserve',period:'2026-12'});
 const actor=(tenantId:string,actorId:string)=>({tenantId,actorId});
 async function invoke(type:'purge'|'unlink',id:string,permit=true){
  const db=await pool.connect();
  try{
   await db.query('BEGIN');
   if(permit&&type==='purge'){
    await db.query("SELECT set_config('operatoros.tenant_hard_delete','on',true)");
    await db.query("SELECT set_config('operatoros.hoa_journal_purge_target',$1,true)",[id]);
   }
   if(permit&&type==='unlink')await db.query("SELECT set_config('operatoros.hoa_journal_user_erase',$1,true)",[id]);
   const result=type==='purge'?await db.query('SELECT hoa_journal_close_pilot.purge_tenant($1) AS allowed',[id]):await db.query('SELECT hoa_journal_close_pilot.unlink_user($1) AS allowed',[id]);
   await db.query('COMMIT');return result.rows[0].allowed;
  }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
 }
 const opening={type:'open',chartVersion:1,policyDigest:journalDigest('synthetic policy'),openingSourceDigest:journalDigest('synthetic opening'),
   accounts:[{id:'bank',kind:'asset',bank:true,openingCents:1000},{id:'capital',kind:'equity',bank:false,openingCents:-1000}]};
 const source=(tenantId:string)=>pool.query('SELECT actor_ref::text,event_digest FROM hoa_journal_close_pilot.events WHERE tenant_id=$1 ORDER BY seq',[tenantId]).then(r=>r.rows);
 const snapshot=(tenantId:string)=>pool.query('SELECT hoa_journal_close_pilot.tenant_snapshot($1) AS digest',[tenantId]).then(r=>r.rows[0].digest as string);
 const approveUnlink=async(tenantId:string)=>{
  await pool.query(`INSERT INTO hoa_journal_close_pilot.retention_policy(tenant_id,legal_hold,unlink_approval_digest,unlink_valid_until)
   VALUES($1,false,$2,now()+interval '1 hour') ON CONFLICT(tenant_id) DO UPDATE SET legal_hold=false,
   unlink_approval_digest=EXCLUDED.unlink_approval_digest,unlink_valid_until=EXCLUDED.unlink_valid_until`,[tenantId,journalDigest('fixture-only controller approval')]);
 };
 const approvePurge=async(tenantId:string,digest:string)=>{
  await pool.query(`INSERT INTO hoa_journal_close_pilot.retention_policy(tenant_id,legal_hold,purge_approval_digest,purge_snapshot_digest,purge_valid_until)
   VALUES($1,false,$2,$3,now()+interval '1 hour') ON CONFLICT(tenant_id) DO UPDATE SET legal_hold=false,purge_approval_digest=EXCLUDED.purge_approval_digest,
   purge_snapshot_digest=EXCLUDED.purge_snapshot_digest,purge_valid_until=EXCLUDED.purge_valid_until`,[tenantId,journalDigest('fixture-only tenant disposition approval'),digest]);
 };
 try{
  const db=await pool.connect();try{await applyPropertyJournalClosePilotSchema(db);await applyPropertyJournalClosePilotSchema(db);
   for(const tenant of [target,neighbor])await db.query(`INSERT INTO hoa_journal_close_pilot.members(tenant_id,user_id,role,membership_id) VALUES($1,$2,'preparer',$4),($1,$3,'reviewer',$5)`,[tenant,prep,reviewer,randomUUID(),randomUUID()]);
  }finally{db.release();}
  const service=propertyJournalClosePilot(pool,async(_db,a,role)=>[target,neighbor].includes(a.tenantId)&&a.actorId===(role==='preparer'?prep:reviewer));
  const commands=new Map<string,string>();
  for(const tenant of [target,neighbor]){
   const id=randomUUID();commands.set(tenant,id);
   const opened=await service.execute(actor(tenant,prep),selection(tenant),id,opening);assert.ok(opened);
   assert.ok(await service.execute(actor(tenant,reviewer),selection(tenant),randomUUID(),{type:'review-opening',openingDigest:opened.report.openingDigest}));
  }
  const original=await source(target),other=await source(neighbor);
  assert.equal(original.length,2);assert.equal(other.length,2);
  assert.notEqual(original[0].actor_ref,prep);assert.notEqual(original[1].actor_ref,reviewer);
  assert.notEqual(original[0].actor_ref,other[0].actor_ref);assert.notEqual(original[1].actor_ref,other[1].actor_ref);
  const requestedRef=randomUUID(),newUser=randomUUID();
  const allocated=(await pool.query(`INSERT INTO hoa_journal_close_pilot.members(tenant_id,user_id,role,actor_ref)
   VALUES($1,$2,'reviewer',$3) RETURNING actor_ref::text`,[target,newUser,requestedRef])).rows[0].actor_ref;
  assert.notEqual(allocated,requestedRef,'caller cannot select an actor reference');
  await assert.rejects(pool.query('UPDATE hoa_journal_close_pilot.members SET actor_ref=gen_random_uuid() WHERE tenant_id=$1 AND user_id=$2',[target,prep]),{code:'55000'});
  await assert.rejects(pool.query('DELETE FROM hoa_journal_close_pilot.members WHERE tenant_id=$1 AND user_id=$2',[target,prep]),{code:'55000'});
  await assert.rejects(pool.query('DELETE FROM hoa_journal_close_pilot.events WHERE tenant_id=$1',[target]),{code:'55000'});
  await assert.rejects(pool.query('TRUNCATE hoa_journal_close_pilot.events'),{code:'55000'});
  assert.equal(await invoke('purge',target,false),false);
  assert.equal(await invoke('unlink',prep,false),false);
  assert.equal(await invoke('purge',target),false);
  assert.equal(await invoke('unlink',prep),false);
  await approveUnlink(target);
  assert.equal(await invoke('unlink',prep),false,'neighbor has no unlink approval, no partial unlink permitted');
  assert.equal((await pool.query('SELECT count(*)::int n FROM hoa_journal_close_pilot.members WHERE tenant_id IN($1,$2) AND user_id=$3',[target,neighbor,prep])).rows[0].n,2);
  await approveUnlink(neighbor);
  await pool.query('UPDATE hoa_journal_close_pilot.retention_policy SET legal_hold=true WHERE tenant_id=$1',[neighbor]);
  assert.equal(await invoke('unlink',prep),false,'legal hold blocks even an approved unlink');
  await approveUnlink(neighbor);
  await approvePurge(target,await snapshot(target));
  // A generic hard-delete flag and even an exact target without a validated
  // procedure permit do not let ordinary SQL delete an event.
  const client=await pool.connect();try{
   await client.query('BEGIN');await client.query("SELECT set_config('operatoros.tenant_hard_delete','on',true)");
   await client.query("SELECT set_config('operatoros.hoa_journal_purge_target',$1,true)",[target]);
   await assert.rejects(client.query('DELETE FROM hoa_journal_close_pilot.events WHERE tenant_id=$1',[target]),{code:'55000'});
  }finally{await client.query('ROLLBACK');client.release();}
  assert.equal(await invoke('unlink',prep),true);
  assert.equal((await pool.query('SELECT count(*)::int n FROM hoa_journal_close_pilot.members WHERE tenant_id IN($1,$2) AND user_id=$3',[target,neighbor,prep])).rows[0].n,0);
  assert.deepEqual(await source(target),original);assert.deepEqual(await source(neighbor),other);
  assert.equal(await service.readRequest(actor(target,prep),selection(target),commands.get(target)!),null);
  assert.equal(await service.read(actor(target,prep),selection(target)),null);
  assert.equal((await service.read(actor(target,reviewer),selection(target)))?.report?.openingReviewed,true);
  assert.equal(await invoke('purge',target),false,'prior purge snapshot stale after approved actor unlink');
  await approvePurge(target,await snapshot(target));
  await pool.query("UPDATE hoa_journal_close_pilot.retention_policy SET purge_valid_until=now()-interval '1 second' WHERE tenant_id=$1",[target]);
  assert.equal(await invoke('purge',target),false,'expired approval is not authority');
  await approvePurge(target,await snapshot(target));
  await pool.query('UPDATE hoa_journal_close_pilot.retention_policy SET legal_hold=true WHERE tenant_id=$1',[target]);
  assert.equal(await invoke('purge',target),false,'hold overrides purge approval');
  await approvePurge(target,await snapshot(target));
  assert.equal(await invoke('purge',target),true);
  for(const table of ['events','periods','members','retention_policy','purge_permits']){
   assert.equal((await pool.query('SELECT count(*)::int AS n FROM hoa_journal_close_pilot.'+table+' WHERE tenant_id=$1',[target])).rows[0].n,0);
  }
  assert.deepEqual(await source(neighbor),other);
  assert.equal((await service.read(actor(neighbor,reviewer),selection(neighbor)))?.report?.openingReviewed,true);
 }finally{await pool.end();}
});
