import assert from 'node:assert/strict';
import {test} from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('exact homework household release and acknowledgment remain separate from the original report and current membership',async()=>{
 await ensureSchemaReady();
 const app=fastify(),people:Awaited<ReturnType<typeof createTestUser>>[]=[];
 const create=async()=>{const u=await createTestUser();people.push(u);return u;};let moduleId:string|undefined;
 try{
  const manager=await create(),worker=await create(),owner=await create(),neighbor=await create(),foreign=await create();
  const tenant=manager.currentTenantId,mod=await createTestModule('pet-service-manager');moduleId=mod.id;
  await db.insert(tenantModules).values([{tenantId:tenant,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:false},
   {tenantId:foreign.currentTenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true}]);
  const [membership]=await db.insert(tenantUsers).values({tenantId:tenant,userId:owner.id,role:'viewer'}).returning();
  await db.insert(tenantUsers).values([{tenantId:tenant,userId:worker.id,role:'member'},{tenantId:tenant,userId:neighbor.id,role:'viewer'}]);
  await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:manager.id,moduleId:mod.id,accessLevel:'manager'},
   {tenantId:tenant,userId:worker.id,moduleId:mod.id,accessLevel:'user'},
   {tenantId:tenant,userId:owner.id,moduleId:mod.id,accessLevel:'none'},{tenantId:tenant,userId:neighbor.id,moduleId:mod.id,accessLevel:'none'}]);
  const ops='/v1/modules/pet-service-manager/industry-operations',report=ops+'/owner-reports',practice=report+'/practice',admin=report+'/admin/practice';
  const disabled=fastify();await disabled.register(cookie);await registerIndustryOperationsRoutes(disabled);
  assert.equal(disabled.hasRoute({method:'GET',url:practice}),false);await disabled.close();
  process.env.OPERATOROS_PET_OWNER_REPORT_PORTAL_ENABLED='1';process.env.OPERATOROS_PET_OWNER_REPORT_PILOT_TENANT_ID=tenant;
  await app.register(cookie);await registerIndustryOperationsRoutes(app);
  const call=(method:'GET'|'POST'|'PATCH',url:string,a=manager,payload?:Record<string,unknown>,workspace=tenant)=>
   app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({userId:a.id,email:a.email,role:a.role,tokenVersion:a.tokenVersion,sessionType:'platform'})}});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await call('POST',ops,manager,{kind,title,data}),201);
  const patch=async(row:any,status:string,data?:Record<string,unknown>,a=manager)=>check(await call('PATCH',ops+'/'+row.id,a,{expectedVersion:row.version,status,...(data?{data}:{})}),200);
  const query=(p:Record<string,unknown>)=>'?'+new URLSearchParams(Object.entries(p).map(([k,v])=>[k,String(v)]));
  const house=await post('household','Synthetic household',{handoff:'PRIVATE HOUSEHOLD NOTE'});
  const pet=await post('pet_profile','Synthetic pet',{householdId:house.id,species:'Dog',handling:'PRIVATE HANDLING'});
  const date=new Date().toISOString().slice(0,10),through=new Date(Date.now()+86400000).toISOString().slice(0,10);
  const qual=await post('worker_qualification','Assigned account',{workerId:worker.id,effectiveFrom:date,validThrough:through});
  const instructions='Try two short calm-settle sessions at home.',video='https://www.youtube.com/watch?v=abcDEF12345';
  const edition=await post('homework_edition','Approved edition',{topic:'calm-settle',label:'Calm settle practice',revision:1,instructions,video});
  const visit=await post('service_booking','Synthetic visit',{petId:pet.id,date,startTime:'09:00',duration:30,staff:worker.name,
   location:'PRIVATE STAFF ADDRESS',instruction:'PRIVATE STAFF INSTRUCTIONS',followUp:'',workerQualificationId:qual.id});
  const arrived=await patch(visit,'arrived',undefined,worker);
  const done=await patch(arrived,'completed',{...arrived.data,followUp:'PRIVATE FOLLOWUP',careOutcome:'as_planned',
   ownerSummary:'Practiced settling calmly today.',homeworkEditionId:edition.id},worker);
  const pair={householdId:house.id,householdVersion:house.version,petId:pet.id,petVersion:pet.version,visitId:done.id,visitVersion:done.version,recipientId:owner.id};
  const review=check(await call('GET',report+'/admin'+query(pair)),200);
  const released=check(await call('POST',report+'/admin',manager,{action:'release',...pair,membershipId:review.recipient.membershipId,
   accessId:review.recipient.accessId,reportDigest:review.reportDigest,confirmed:true}),200);
  const exact={releaseId:released.releaseId,reportDigest:review.reportDigest,purpose:'homework'},read=practice+query(exact),managerRead=admin+query(exact);
  assert.deepEqual(check(await call('GET',read,owner),200),{...exact,state:'none'});
  assert.equal(check(await call('GET',managerRead),200).state,'none');
  check(await call('GET',read,neighbor),404);check(await call('GET',read,foreign,undefined,foreign.currentTenantId),404);
  assert.deepEqual(check(await call('GET',practice+query({...exact,purpose:'progress'}),owner),200),{...exact,purpose:'progress',state:'none'});
  assert.ok([403,404].includes((await call('GET',ops,owner)).statusCode));
  const draft=await post('homework_handoff','Exact practice review',{visitId:done.id});
  assert.equal(check(await call('GET',managerRead),200).state,'none');
  const approved=await patch(draft,'acknowledged',draft.data);
  assert.equal(approved.data.acknowledgedBy,manager.id);
  assert.deepEqual(check(await call('GET',read,owner),200),{...exact,state:'none'});
  const available=check(await call('GET',managerRead),200);
  assert.equal(available.state,'available');assert.deepEqual(available.content,{label:'Calm settle practice',date,edition:1,instructions,publicVideo:video});
  const release={...exact,action:'release',sourceDigest:available.sourceDigest,confirmed:true};
  check(await call('POST',admin,manager,{...release,sourceDigest:'0'.repeat(64)}),409);
  assert.ok([403,404].includes((await call('POST',admin,owner,release)).statusCode));
  check(await call('POST',admin,manager,{...release,purpose:'progress'}),409);
  const grant=check(await call('POST',admin,manager,release),200);
  assert.equal(grant.state,'released');assert.equal(grant.receipt,null);
  assert.deepEqual(check(await call('POST',admin,manager,release),200),grant);
  const ownerView=await call('GET',read,owner);assert.equal(ownerView.headers['cache-control'],'private, no-store');
  assert.deepEqual(check(ownerView,200),grant);
  assert.doesNotMatch(ownerView.body,/PRIVATE|householdId|petId|visitId|membershipId|accessId|recipientId|workerId|goalLabel|successes/);
  const ack={...exact,grantId:grant.grantId,sourceDigest:grant.sourceDigest,confirmed:true};
  check(await call('POST',practice,owner,{...ack,sourceDigest:'0'.repeat(64)}),409);
  check(await call('POST',practice,neighbor,ack),404);
  // Synthetic expiry test preserves seven-day grant length and earlier source release date.
  const [originalRow]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,released.releaseId));
  const [grantRow]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,grant.grantId));
  const past=new Date(Date.now()-8*86400000).toISOString(),end=new Date(Date.now()-86400000).toISOString();
  await db.update(moduleWorkflowItems).set({data:{...originalRow.data,releasedAt:past}}).where(eq(moduleWorkflowItems.id,originalRow.id));
  await db.update(moduleWorkflowItems).set({data:{...grantRow.data,issuedAt:past,expiresAt:end}}).where(eq(moduleWorkflowItems.id,grantRow.id));
  check(await call('GET',read,owner),404);check(await call('POST',practice,owner,ack),404);
  const expired=check(await call('GET',managerRead),200);assert.equal(expired.state,'expired');assert.equal('content' in expired,false);
  await db.update(moduleWorkflowItems).set({data:originalRow.data}).where(eq(moduleWorkflowItems.id,originalRow.id));
  await db.update(moduleWorkflowItems).set({data:grantRow.data}).where(eq(moduleWorkflowItems.id,grantRow.id));
  const originalIds=[house.id,pet.id,qual.id,edition.id,done.id,approved.id,released.releaseId];
  const snapshots=async()=>(await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,originalIds))).sort((a,b)=>a.id.localeCompare(b.id));
  const before=await snapshots();
  const repeated=await Promise.all([call('POST',practice,owner,ack),call('POST',practice,owner,ack)]);
  const recorded=check(repeated[0],200);assert.deepEqual(check(repeated[1],200),recorded);assert.ok(recorded.receipt.id);
  assert.deepEqual(check(await call('GET',managerRead),200).receipt,recorded.receipt);
  assert.deepEqual(check(await call('GET',read,owner),200).receipt,recorded.receipt);
  assert.deepEqual(await snapshots(),before);
  const feedback=report+'/practice-feedback',feedbackAdmin=report+'/admin/practice-feedback';
  const feedbackPin={...exact,grantId:grant.grantId,sourceDigest:grant.sourceDigest};
  const today=check(await call('GET',feedback+query(feedbackPin),owner),200).today;
  const first=check(await call('POST',feedback,owner,{...feedbackPin,day:today,choice:'need_help',confirmed:true}),200).entries[0];
  const correction={...feedbackPin,feedbackId:first.id,feedbackDay:today,originalChoice:'need_help',choice:'practiced',confirmed:true};
  check(await call('POST',feedback+'/correct',neighbor,correction),404);
  const revised=check(await call('POST',feedback+'/correct',owner,correction),200);
  assert.equal(revised.entries.length,1);assert.equal(revised.entries[0].id,first.id);assert.equal(revised.entries[0].choice,'practiced');assert.equal(revised.entries[0].correction.originalChoice,'need_help');
  assert.deepEqual(check(await call('POST',feedback+'/correct',owner,correction),200),revised);
  check(await call('POST',feedback+'/correct',owner,{...correction,choice:'not_yet'}),409);
  const managerDisposition={...feedbackPin,feedbackId:first.id,feedbackDay:today,disposition:'reviewed',confirmed:true};
  check(await call('POST',feedbackAdmin,manager,managerDisposition),409);
  const confirmed=check(await call('POST',feedbackAdmin,manager,{...managerDisposition,correctionId:revised.entries[0].correction.id}),200);
  assert.equal(confirmed.entries[0].review.disposition,'reviewed');assert.equal(confirmed.entries[0].choice,'practiced');
  check(await call('POST',feedback+'/correct',owner,{...correction,choice:'not_yet'}),409);
  assert.doesNotMatch(JSON.stringify(confirmed),/PRIVATE|householdId|petId|visitId|membershipId|accessId|recipientId|workerId|goalLabel|successes/);
  assert.deepEqual(await snapshots(),before);
  // A genuinely replaced membership never inherits the old report/practice scope.
  await db.delete(tenantUsers).where(eq(tenantUsers.id,membership.id));
  check(await call('GET',read,owner),404);
  const [rejoined]=await db.insert(tenantUsers).values({tenantId:tenant,userId:owner.id,role:'viewer'}).returning();
  assert.notEqual(rejoined.id,membership.id);check(await call('GET',read,owner),404);check(await call('POST',practice,owner,ack),404);
  await db.delete(tenantUsers).where(eq(tenantUsers.id,rejoined.id));await db.insert(tenantUsers).values(membership);
  assert.deepEqual(check(await call('GET',read,owner),200).receipt,recorded.receipt);
  // Stale independent homework evidence cannot show old instructions.
  await post('homework_edition','Replacement edition',{topic:'calm-settle',label:'New calm settle practice',revision:2,instructions:'A new approved practice',video:''});
  check(await call('GET',read,owner),404);
  const stale=check(await call('GET',managerRead),200);assert.equal(stale.state,'stale');assert.equal('content' in stale,false);
  const revoke={...exact,action:'revoke',grantId:grant.grantId,sourceDigest:grant.sourceDigest,confirmed:true};
  const revoked=check(await call('POST',admin,manager,revoke),200);assert.equal(revoked.state,'revoked');assert.deepEqual(revoked.receipt,recorded.receipt);
  assert.equal('content' in revoked,false);check(await call('GET',read,owner),404);check(await call('POST',practice,owner,ack),404);
  const rows=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,tenant));
  const grants=rows.filter(r=>r.itemType==='industry_v1:private_owner_practice_release'),receipts=rows.filter(r=>r.itemType==='industry_v1:private_owner_practice_ack');
  assert.equal(grants.length,1);assert.equal(grants[0].status,'revoked');assert.equal(receipts.length,1);assert.equal(receipts[0].createdByUserId,owner.id);
  assert.doesNotMatch(JSON.stringify(grants.map(r=>r.data)),/PRIVATE|Try two|abcDEF12345/);
 }finally{
  delete process.env.OPERATOROS_PET_OWNER_REPORT_PORTAL_ENABLED;delete process.env.OPERATOROS_PET_OWNER_REPORT_PILOT_TENANT_ID;
  await app.close();const ids=people.map(p=>p.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
   if(moduleId){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,moduleId)));
    await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});
