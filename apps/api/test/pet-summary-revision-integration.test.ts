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

test('signed completing worker proposes exact owner summary, independent manager approves and separately releases only to existing verified owner, exact receipt and withdrawal',async()=>{
 await ensureSchemaReady();const app=fastify(),people:Awaited<ReturnType<typeof createTestUser>>[]=[];
 const create=async()=>{const u=await createTestUser();people.push(u);return u;};let moduleId:string|undefined;
 try{
  const manager=await create(),worker=await create(),other=await create(),owner=await create(),neighbor=await create(),foreign=await create();
  const tenant=manager.currentTenantId,mod=await createTestModule('pet-service-manager');moduleId=mod.id;
  await db.insert(tenantModules).values([{tenantId:tenant,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:false},{tenantId:foreign.currentTenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true}]);
  await db.insert(tenantUsers).values([{tenantId:tenant,userId:worker.id,role:'member'},{tenantId:tenant,userId:other.id,role:'member'},{tenantId:tenant,userId:owner.id,role:'viewer'},{tenantId:tenant,userId:neighbor.id,role:'viewer'}]);
  await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:manager.id,moduleId:mod.id,accessLevel:'manager'},{tenantId:tenant,userId:worker.id,moduleId:mod.id,accessLevel:'user'},
   {tenantId:tenant,userId:other.id,moduleId:mod.id,accessLevel:'user'},{tenantId:tenant,userId:owner.id,moduleId:mod.id,accessLevel:'none'},{tenantId:tenant,userId:neighbor.id,moduleId:mod.id,accessLevel:'none'}]);
  const ops='/v1/modules/pet-service-manager/industry-operations',staff=ops+'/summary-revision',report=ops+'/owner-reports',ownerPath=report+'/summary-revision',admin=report+'/admin/summary-revision';
  const disabled=fastify();await disabled.register(cookie);await registerIndustryOperationsRoutes(disabled);assert.equal(disabled.hasRoute({method:'GET',url:ownerPath}),false);await disabled.close();
  process.env.OPERATOROS_PET_OWNER_REPORT_PORTAL_ENABLED='1';process.env.OPERATOROS_PET_OWNER_REPORT_PILOT_TENANT_ID=tenant;
  await app.register(cookie);await registerIndustryOperationsRoutes(app);
  const call=(method:'GET'|'POST'|'PATCH',url:string,a=manager,payload?:Record<string,unknown>,workspace=tenant)=>app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({userId:a.id,email:a.email,role:a.role,tokenVersion:a.tokenVersion,sessionType:'platform'})}});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await call('POST',ops,manager,{kind,title,data}),201);
  const patch=async(row:any,status:string,data?:Record<string,unknown>,a=manager)=>check(await call('PATCH',ops+'/'+row.id,a,{expectedVersion:row.version,status,...(data?{data}:{})}),200);
  const q=(p:Record<string,unknown>)=>'?'+new URLSearchParams(Object.entries(p).map(([k,v])=>[k,String(v)]));
  const house=await post('household','Synthetic household',{handoff:'PRIVATE household note'}),pet=await post('pet_profile','Moss',{householdId:house.id,species:'Dog',handling:'PRIVATE handling'});
  const today=new Date().toISOString().slice(0,10),through=new Date(Date.now()+86400000).toISOString().slice(0,10);
  const qual=await post('worker_qualification','Assigned worker',{workerId:worker.id,effectiveFrom:today,validThrough:through});
  const booked=await post('service_booking','Synthetic visit',{petId:pet.id,date:today,startTime:'09:00',duration:30,staff:worker.name,location:'PRIVATE address',instruction:'PRIVATE staff instruction',followUp:'',workerQualificationId:qual.id,serviceType:'training'});
  const arrived=await patch(booked,'arrived',undefined,worker),original='We practiced three calm recalls.',corrected='We practiced two calm recalls.';
  const done=await patch(arrived,'completed',{...arrived.data,followUp:'PRIVATE follow-up',careOutcome:'as_planned',ownerSummary:original},worker);
  const pair={householdId:house.id,householdVersion:house.version,petId:pet.id,petVersion:pet.version,visitId:done.id,visitVersion:done.version,recipientId:owner.id};
  const preview=check(await call('GET',report+'/admin'+q(pair)),200);
  const originalRelease=check(await call('POST',report+'/admin',manager,{action:'release',...pair,membershipId:preview.recipient.membershipId,accessId:preview.recipient.accessId,reportDigest:preview.reportDigest,confirmed:true}),200);
  const ownerKey={releaseId:originalRelease.releaseId,reportDigest:preview.reportDigest},ownerQuery=q(ownerKey);
  const key={visitId:done.id,visitVersion:done.version},staffQuery=q(key);
  assert.equal(check(await call('GET',ownerPath+ownerQuery,owner),200).state,'none');
  check(await call('GET',staff+staffQuery,other),404);assert.ok([403,404].includes((await call('GET',staff+staffQuery,owner)).statusCode));check(await call('GET',staff+staffQuery,foreign,undefined,foreign.currentTenantId),404);
  const workerView=check(await call('GET',staff+staffQuery,worker),200);assert.equal(workerView.canPropose,true);assert.equal(workerView.original.summary,original);assert.doesNotMatch(JSON.stringify(workerView),/PRIVATE/);
  const proposal={...key,action:'propose',sourceDigest:workerView.sourceDigest,summary:corrected,confirmed:true};
  check(await call('POST',staff,worker,{...proposal,sourceDigest:'0'.repeat(64)}),409);
  check(await call('POST',staff,manager,proposal),409);
  const proposed=check(await call('POST',staff,worker,proposal),201);assert.equal(proposed.state,'pending');
  assert.deepEqual(check(await call('POST',staff,worker,proposal),200).proposal,proposed.proposal);
  assert.equal(check(await call('GET',ownerPath+ownerQuery,owner),200).state,'none');
  const decision={...key,action:'decide',proposalId:proposed.proposal.id,proposalDigest:proposed.proposal.digest,outcome:'approved',confirmed:true};
  check(await call('POST',staff,worker,decision),404);check(await call('POST',staff,other,decision),404);
  const approved=check(await call('POST',staff,manager,decision),201);assert.equal(approved.state,'approved');
  assert.equal(check(await call('GET',ownerPath+ownerQuery,owner),200).state,'none');
  const release=check(await call('GET',admin+ownerQuery),200);assert.equal(release.state,'available');assert.deepEqual(release.content,{date:today,petName:'Moss',summary:corrected});
  check(await call('POST',admin,manager,{...ownerKey,action:'release',revisionDigest:'0'.repeat(64),confirmed:true}),409);
  const releaseCmd={...ownerKey,action:'release',revisionDigest:release.revisionDigest,confirmed:true};
  const shared=check(await call('POST',admin,manager,releaseCmd),200);assert.equal(shared.state,'released');
  assert.deepEqual(check(await call('POST',admin,manager,releaseCmd),200),shared);
  check(await call('GET',ownerPath+ownerQuery,neighbor),404);check(await call('GET',ownerPath+ownerQuery,foreign,undefined,foreign.currentTenantId),404);
  const ownerView=check(await call('GET',ownerPath+ownerQuery,owner),200);assert.deepEqual(ownerView.content,release.content);assert.doesNotMatch(JSON.stringify(ownerView),/PRIVATE|workerId|membershipId|accessId|visitId|proposalId|decisionId/);
  const ack={...ownerKey,revisionId:shared.revisionId,revisionDigest:shared.revisionDigest,confirmed:true};
  const acknowledged=check(await call('POST',ownerPath,owner,ack),200);assert.ok(acknowledged.receipt);
  assert.deepEqual(check(await call('POST',ownerPath,owner,ack),200),acknowledged);assert.deepEqual(check(await call('GET',ownerPath+ownerQuery,owner),200),acknowledged);
  const unchanged=check(await call('GET',report,owner),200).reports[0];assert.equal(unchanged.report.summary,original);assert.equal(unchanged.receipt,null);
  const [native]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,done.id));assert.deepEqual(native.data,done.data);assert.equal(native.version,done.version);
  check(await call('POST',admin,manager,{...ownerKey,action:'withdraw',revisionId:shared.revisionId,revisionDigest:shared.revisionDigest,confirmed:true}),200);
  assert.equal(check(await call('GET',ownerPath+ownerQuery,owner),200).state,'none');check(await call('POST',ownerPath,owner,ack),404);
  assert.equal(check(await call('GET',report,owner),200).reports[0].report.summary,original);
  const ordinary=check(await call('GET',ops),200).records;assert.equal(ordinary.some((r:any)=>r.kind.startsWith('private_owner_summary_revision')),false);assert.equal(ordinary.filter((r:any)=>r.kind==='visit_package').length,0);
 }finally{
  delete process.env.OPERATOROS_PET_OWNER_REPORT_PORTAL_ENABLED;delete process.env.OPERATOROS_PET_OWNER_REPORT_PILOT_TENANT_ID;await app.close();const ids=people.map(p=>p.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
   if(moduleId){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,moduleId)));await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});
