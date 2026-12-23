import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {and,eq} from 'drizzle-orm';
import type {FastifyInstance} from 'fastify';
import {databasePool,db} from '../../src/db.js';
import {tenantModules,tenantUsers,tenantUserModuleAccess} from '../../src/schema.js';
import {ensureChurchGivingLedgerSchema,verifyChurchGivingLedgerSchema} from '../../src/lib/industry/church-giving-ledger-schema.js';
import {mountChurchGivingLedgerIfEnabled} from '../../src/routes/church-giving-ledger-routes.js';
import {assertChurchGivingHardDeleteRetentionResolved,ChurchGivingRetentionDecisionRequired} from '../../src/lib/industry/church-giving-ledger-lifecycle.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from '../_setup.js';
type Fixture=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/giving-ledger';
test('signed private aggregate giving pilot preserves exact independently reviewed versions and replay receipts',async()=>{
 const target=new URL(databasePool.options.connectionString??'');
 assert.equal(process.env.PARITY_DATABASE_IS_DISPOSABLE,'1');
 assert.ok(['127.0.0.1','localhost','[::1]'].includes(target.hostname));
 assert.ok(!target.search&&!target.hash&&/(?:^|[-_])(?:test|disposable)(?:[-_]|$)/i.test(target.pathname.slice(1)));
 const safe=await databasePool.query<{safe:boolean}>(`
  select current_database()=$1 and (inet_server_addr()<<='127.0.0.0/8' or inet_server_addr()='::1') as safe
 `,[target.pathname.slice(1)]);
 assert.equal(safe.rows[0]?.safe,true);
 await ensureSchemaReady();
 await ensureChurchGivingLedgerSchema(databasePool);
 await ensureChurchGivingLedgerSchema(databasePool);
 await verifyChurchGivingLedgerSchema(databasePool);
 process.env.SESSION_SECRET||='church-giving-disposable-only';
 let app:FastifyInstance|undefined,moduleId:string|undefined;
 const users:Fixture[]=[];
 try{
  for(let i=0;i<5;i++)users.push(await createTestUser());
  const [admin,preparer,reviewer,ordinary,outsider]=users;
  const tenant=admin.currentTenantId,neighbor=outsider.currentTenantId,notAllowed=ordinary.currentTenantId;
  const module=await createTestModule(slug);moduleId=module.id;
  await db.insert(tenantUsers).values([preparer,reviewer,ordinary].map(u=>({tenantId:tenant,userId:u.id,role:'member' as const})));
  await db.insert(tenantModules).values([tenant,neighbor,notAllowed].map(tenantId=>({
   tenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
  await db.insert(tenantUserModuleAccess).values([preparer,reviewer,ordinary].map(u=>({tenantId:tenant,userId:u.id,moduleId:module.id,accessLevel:'user' as const})));
  const Fastify=(await import('fastify')).default;
  const cookie=(await import('@fastify/cookie')).default;
  const {signToken}=await import('../../src/lib/auth.js');
  app=Fastify();await app.register(cookie);
  assert.equal(await mountChurchGivingLedgerIfEnabled(app,{}),'disabled');
  assert.equal(await mountChurchGivingLedgerIfEnabled(app,{OPERATOROS_CHURCH_GIVING_LEDGER_PILOT_TENANT_IDS:tenant}),'disabled');
  for(const ids of [undefined,'*',tenant+','+tenant.toUpperCase(),tenant+',',tenant+',invalid']){
   assert.equal(await mountChurchGivingLedgerIfEnabled(app,{OPERATOROS_CHURCH_GIVING_LEDGER_PILOT_ENABLED:'1',
    OPERATOROS_CHURCH_GIVING_LEDGER_PILOT_TENANT_IDS:ids}),'scope_unavailable');
  }
  assert.equal(await mountChurchGivingLedgerIfEnabled(app,{OPERATOROS_CHURCH_GIVING_LEDGER_PILOT_ENABLED:'1',
   OPERATOROS_CHURCH_GIVING_LEDGER_PILOT_TENANT_IDS:tenant+','+neighbor}),'registered');
  await app.ready();const api=app;
  const headers=(u:Fixture,tenantId=tenant)=>({authorization:'Bearer '+signToken({userId:u.id,email:u.email,role:u.role,
   tokenVersion:u.tokenVersion,sessionType:'platform'}),'x-tenant-id':tenantId});
  const read=(path:string,u:Fixture,tenantId=tenant)=>api.inject({method:'GET',url:base+path,headers:headers(u,tenantId)});
  const put=(id:string,u:Fixture,payload:Record<string,unknown>,tenantId=tenant)=>api.inject({
   method:'PUT',url:base+'/commands/'+id,headers:headers(u,tenantId),payload});
  const grant=(u:Fixture,role:string)=>put(randomUUID(),admin,{kind:'grant',targetUserId:u.id,role});
  const ok=async(p:ReturnType<typeof put>,status=201)=>{const reply=await p;assert.equal(reply.statusCode,status,reply.body);return reply.json();};
  const fenced=await read('/access',ordinary,notAllowed);assert.equal(fenced.statusCode,404,fenced.body);
  assert.equal(fenced.headers['cache-control'],'no-store');
  assert.equal((await put(randomUUID(),ordinary,{kind:'grant',targetUserId:ordinary.id,role:'both'},notAllowed)).statusCode,404);
  const noGrant=await databasePool.query<{n:string}>('select count(*)::text as n from church_giving_finance_grants where tenant_id=$1',[notAllowed]);
  assert.equal(noGrant.rows[0].n,'0');
  assert.equal((await read('/access',admin)).headers['cache-control'],'no-store');
  assert.equal((await read('/batches',admin)).statusCode,403);
  assert.equal((await read('/members',ordinary)).statusCode,403);
  await ok(put(randomUUID(),admin,{kind:'fund',fundCode:'GENERAL'}));
  await ok(put(randomUUID(),admin,{kind:'fund',fundCode:'MISSIONS'}));
  const originalGrantId=randomUUID(),originalGrant={kind:'grant',targetUserId:preparer.id,role:'prepare'};
  await ok(put(originalGrantId,admin,originalGrant));await ok(grant(reviewer,'review'));
  const batchId=randomUUID(),creationId=randomUUID(),countId=randomUUID();
  const allocations=[{fundCode:'GENERAL',cashCents:2550,checkCents:2000},{fundCode:'MISSIONS',cashCents:450,checkCents:5000}];
  const draft={date:'2026-12-20',source:'aggregate-csv',allocations};
  const create={kind:'create',batchId,draft};
  assert.equal((await put(randomUUID(),ordinary,create)).statusCode,403);
  assert.equal((await put(randomUUID(),preparer,{...create,draft:{...draft,donorName:'not permitted'}})).statusCode,400);
  const race=await Promise.all([put(creationId,preparer,create),put(creationId,preparer,create)]);
  assert.deepEqual(race.map(x=>x.statusCode).sort(),[200,201]);
  const marker=await read('/commands/'+creationId,preparer);
  assert.equal(marker.statusCode,200);assert.equal(marker.json().commandId,creationId);
  assert.equal((await read('/commands/'+creationId,reviewer)).statusCode,404);
  assert.equal((await put(creationId,preparer,{...create,draft:{...draft,date:'2026-12-21'}})).statusCode,409);
  // Exercise the same scoped deletions as tenant member removal, then re-invite
  // the exact same account. The database grant FK must remove the old grant.
  const [priorMembership]=await db.select({id:tenantUsers.id}).from(tenantUsers)
   .where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,preparer.id)));
  assert.ok(priorMembership);
  await db.delete(tenantUserModuleAccess).where(and(eq(tenantUserModuleAccess.tenantId,tenant),eq(tenantUserModuleAccess.userId,preparer.id)));
  await db.delete(tenantUsers).where(eq(tenantUsers.id,priorMembership.id));
  const removedGrant=await databasePool.query<{n:string}>(
   'select count(*)::text as n from church_giving_finance_grants where tenant_id=$1 and user_id=$2',[tenant,preparer.id]);
  assert.equal(removedGrant.rows[0].n,'0');
  assert.equal((await read('/access',preparer)).statusCode,404);
  const [newMembership]=await db.insert(tenantUsers).values({tenantId:tenant,userId:preparer.id,role:'member'}).returning({id:tenantUsers.id});
  assert.notEqual(newMembership.id,priorMembership.id);
  await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:preparer.id,moduleId:module.id,accessLevel:'user'});
  assert.equal((await read('/access',preparer)).json().role,'none');
  // Historic exact grant replay acknowledges history; it cannot regrant.
  await ok(put(originalGrantId,admin,originalGrant),200);
  assert.equal((await read('/access',preparer)).json().role,'none');
  assert.equal((await read('/batches/'+batchId,preparer)).statusCode,403);
  // Model an unbound legacy grant left by the older pilot DDL. It remains
  // invisible as current authority until a fresh authorized explicit grant.
  await databasePool.query('insert into church_giving_finance_grants(tenant_id,user_id,role,membership_id) values($1,$2,$3,NULL)',
   [tenant,preparer.id,'prepare']);
  assert.equal((await read('/access',preparer)).json().role,'none');
  const memberRows=(await read('/members',admin)).json().members as {userId:string;financeRole:string}[];
  assert.equal(memberRows.find(m=>m.userId===preparer.id)?.financeRole,'none');
  await ok(grant(preparer,'both'));
  const bound=await databasePool.query<{membership_id:string}>(
   'select membership_id from church_giving_finance_grants where tenant_id=$1 and user_id=$2',[tenant,preparer.id]);
  assert.equal(bound.rows[0].membership_id,newMembership.id);
  assert.equal((await read('/batches/'+batchId,preparer)).json().revisions[0].preparedByYou,true);
  const count={kind:'review',batchId,expectedVersion:1,counted:allocations};
  assert.equal((await put(randomUUID(),preparer,count)).statusCode,409);
  await ok(put(countId,reviewer,count));
  assert.equal((await put(randomUUID(),reviewer,count)).statusCode,409);
  assert.equal((await put(randomUUID(),reviewer,{kind:'reconcile',batchId,expectedVersion:1,reviewEventId:randomUUID(),
   depositDate:'2026-12-21',depositCents:10000})).statusCode,409);
  await ok(put(randomUUID(),reviewer,{kind:'reconcile',batchId,expectedVersion:1,reviewEventId:countId,depositDate:'2026-12-21',depositCents:9999}));
  const prior=(await read('/batches/'+batchId,preparer)).json();
  assert.equal(prior.revisions[0].review.matches,true);
  assert.equal(prior.revisions[0].reconciliation.varianceCents,-1);
  const corrected={...draft,allocations:[allocations[0],{...allocations[1],checkCents:4999}]};
  await ok(put(randomUUID(),preparer,{kind:'correct',batchId,expectedVersion:1,reason:'allocation-error',draft:corrected}));
  assert.equal((await put(randomUUID(),reviewer,count)).statusCode,409);
  const current=(await read('/batches/'+batchId,preparer)).json();
  assert.deepEqual(current.revisions[0],prior.revisions[0]);assert.equal(current.revisions[1].review,undefined);
  const nextCount=randomUUID();
  await ok(put(nextCount,reviewer,{...count,expectedVersion:2,counted:corrected.allocations}));
  await ok(put(randomUUID(),reviewer,{kind:'reconcile',batchId,expectedVersion:2,reviewEventId:nextCount,
   depositDate:'2026-12-21',depositCents:9999}));
  await ok(put(randomUUID(),outsider,{kind:'fund',fundCode:'GENERAL'},neighbor));
  await ok(put(randomUUID(),outsider,{kind:'grant',targetUserId:outsider.id,role:'prepare'},neighbor));
  assert.equal((await read('/batches/'+batchId,outsider,neighbor)).statusCode,404);
  assert.equal((await read('/commands/'+creationId,outsider,neighbor)).statusCode,404);
  await ok(put(creationId,outsider,{...create,draft:{...draft,allocations:[allocations[0]]}},neighbor));
  assert.equal((await read('/batches/'+batchId,outsider,neighbor)).json().revisions.length,1);
  assert.equal((await read('/batches/'+batchId,preparer)).json().revisions.length,2);
  await ok(grant(preparer,'none'));
  assert.equal((await read('/batches/'+batchId,preparer)).statusCode,403);
  assert.equal((await read('/commands/'+creationId,preparer)).statusCode,403);
  assert.equal((await put(creationId,preparer,create)).statusCode,403);
  // An unrelated or never-granted target cannot manufacture a grant audit
  // reference. Its user-historical check is clean until an actual grant exists.
  const fakeRevoke=randomUUID();
  assert.equal((await put(fakeRevoke,admin,{kind:'grant',targetUserId:ordinary.id,role:'none'})).statusCode,409);
  const fakeAudit=await databasePool.query<{n:string}>(
   'select count(*)::text as n from church_giving_events where tenant_id=$1 and event_id=$2',[tenant,fakeRevoke]);
  assert.equal(fakeAudit.rows[0].n,'0');
  await db.transaction(tx=>assertChurchGivingHardDeleteRetentionResolved(tx,ordinary.id));
  await ok(grant(ordinary,'review'));
  await ok(grant(ordinary,'none'));
  // These are read-only retention decisions, not real account deletions:
  // an actor-only link and a grant-target-only link both survive revocation.
  await assert.rejects(db.transaction(tx=>assertChurchGivingHardDeleteRetentionResolved(tx,admin.id)),ChurchGivingRetentionDecisionRequired);
  await assert.rejects(db.transaction(tx=>assertChurchGivingHardDeleteRetentionResolved(tx,ordinary.id)),ChurchGivingRetentionDecisionRequired);
  await assert.rejects(db.transaction(tx=>assertChurchGivingHardDeleteRetentionResolved(tx,preparer.id)),ChurchGivingRetentionDecisionRequired);
  const countSaved=await databasePool.query<{n:string}>('select count(*)::text as n from church_giving_events where tenant_id=$1 and event_id=$2',
   [tenant,creationId]);assert.equal(countSaved.rows[0].n,'1');
 }finally{
  await app?.close();
  for(const user of users){
   // Exact synthetic tenant cleanup, never a table-wide deletion.
   await databasePool.query('delete from church_giving_events where tenant_id=$1',[user.currentTenantId]);
   await databasePool.query('delete from church_giving_finance_grants where tenant_id=$1',[user.currentTenantId]);
   await databasePool.query('delete from church_giving_funds where tenant_id=$1',[user.currentTenantId]);
  }
  if(moduleId){await db.delete(tenantUserModuleAccess).where(eq(tenantUserModuleAccess.moduleId,moduleId));
    await db.delete(tenantModules).where(eq(tenantModules.moduleId,moduleId));}
  for(const user of users)await cleanupUser(user.id);
  if(moduleId)await cleanupModule(moduleId);
 }
});
