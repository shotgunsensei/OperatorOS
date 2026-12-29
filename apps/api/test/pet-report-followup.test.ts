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

test('exact report recipient requests native follow-up and manager independently reviews current queue',async()=>{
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
  const exact={releaseId:released.releaseId,reportDigest:review.reportDigest},path=report+'/follow-up',read=path+query(exact),managerPath=report+'/admin/follow-up',queue=managerPath+'/queue';
  assert.equal(check(await call('GET',read,owner),200).request,null);
  check(await call('GET',read,neighbor),404);
  assert.ok([403,404].includes((await call('GET',queue,owner)).statusCode));
  assert.equal(check(await call('GET',queue),200).entries.length,0);
  const command={...exact,topic:'report_clarification',confirmed:true};
  check(await call('POST',path,neighbor,command),404);
  check(await call('POST',path,owner,{...command,reportDigest:'0'.repeat(64)}),409);
  const before=await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[done.id,released.releaseId]));
  const request=check(await call('POST',path,owner,command),200);
  assert.equal(request.request.topic,'report_clarification');assert.equal(request.decision,null);
  assert.deepEqual(check(await call('POST',path,owner,command),200),request);
  check(await call('POST',path,owner,{...command,topic:'service_experience'}),409);
  const queued=check(await call('GET',queue),200);
  assert.equal(queued.entries.length,1);assert.equal(queued.entries[0].requestId,request.request.id);assert.equal(queued.entries[0].petName,pet.title);
  assert.doesNotMatch(JSON.stringify(queued),/PRIVATE|visitId|membershipId|accessId|recipientId/);
  const disposition={...exact,requestId:request.request.id,confirmed:true};
  assert.ok([403,404].includes((await call('POST',managerPath,worker,disposition)).statusCode));
  check(await call('POST',managerPath,manager,{...disposition,requestId:owner.id}),409);
  const reviewed=check(await call('POST',managerPath,manager,disposition),200);assert.equal(reviewed.decision.choice,'manager_reviewed');
  assert.deepEqual(check(await call('POST',managerPath,manager,disposition),200),reviewed);
  assert.deepEqual(check(await call('GET',read,owner),200),reviewed);
  check(await call('POST',path+'/withdraw',owner,disposition),409);
  assert.equal(check(await call('GET',queue),200).entries.length,0);
  assert.deepEqual(await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[done.id,released.releaseId])),before);
  assert.equal(check(await call('GET',ops),200).records.some((r:any)=>r.kind.includes('private_owner_report_followup')),false);
  check(await call('POST',report+'/admin',manager,{action:'revoke',releaseId:released.releaseId,visitId:done.id,recipientId:owner.id,expectedVersion:released.version}),200);
  check(await call('GET',read,owner),404);
  assert.equal(check(await call('GET',queue),200).entries.length,0);
 }finally{
  delete process.env.OPERATOROS_PET_OWNER_REPORT_PORTAL_ENABLED;delete process.env.OPERATOROS_PET_OWNER_REPORT_PILOT_TENANT_ID;
  await app.close();const ids=people.map(p=>p.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
   if(moduleId){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,moduleId)));
    await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});
