import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed worker time-off request becomes one native conflict-reviewed draft, never an automatic block',async()=>{
 await ensureSchemaReady();const app=fastify(),people:Awaited<ReturnType<typeof createTestUser>>[]=[];
 const create=async()=>{const u=await createTestUser();people.push(u);return u;};let moduleId:string|undefined;
 try{
  const manager=await create(),worker=await create(),other=await create(),secondManager=await create(),foreign=await create();
  const tenant=manager.currentTenantId,mod=await createTestModule('pet-service-manager');moduleId=mod.id;
  await db.insert(tenantModules).values([{tenantId:tenant,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:false},{tenantId:foreign.currentTenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true}]);
  await db.insert(tenantUsers).values([{tenantId:tenant,userId:worker.id,role:'member'},{tenantId:tenant,userId:other.id,role:'member'},{tenantId:tenant,userId:secondManager.id,role:'member'}]);
  await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:manager.id,moduleId:mod.id,accessLevel:'manager'},{tenantId:tenant,userId:worker.id,moduleId:mod.id,accessLevel:'user'},
   {tenantId:tenant,userId:other.id,moduleId:mod.id,accessLevel:'user'},{tenantId:tenant,userId:secondManager.id,moduleId:mod.id,accessLevel:'manager'}]);
  await app.register(cookie);await registerIndustryOperationsRoutes(app);
  const ops='/v1/modules/pet-service-manager/industry-operations',endpoint=ops+'/worker-absence';
  const call=(method:'GET'|'POST'|'PATCH',url:string,a=manager,payload?:Record<string,unknown>,workspace=tenant)=>app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({userId:a.id,email:a.email,role:a.role,tokenVersion:a.tokenVersion,sessionType:'platform'})}});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await call('POST',ops,manager,{kind,title,data}),201);
  const ordinary=async()=>check(await call('GET',ops),200).records as any[];

  const today=new Date().toISOString().slice(0,10),tomorrow=new Date(Date.now()+86400000).toISOString().slice(0,10),later=new Date(Date.now()+86400000*3).toISOString().slice(0,10);
  const qual=await post('worker_qualification','Qualified worker',{workerId:worker.id,effectiveFrom:today,validThrough:later});
  const house=await post('household','PRIVATE household',{handoff:'PRIVATE note'}),pet=await post('pet_profile','PRIVATE pet',{householdId:house.id,species:'Dog',handling:'PRIVATE handling'});
  const visit=await post('service_booking','PRIVATE visit',{petId:pet.id,date:tomorrow,startTime:'09:00',duration:20,staff:worker.name,location:'PRIVATE address',instruction:'PRIVATE instruction',followUp:'',workerQualificationId:qual.id,serviceType:'walking'});
  const payload={action:'submit',commandId:randomUUID(),from:tomorrow,through:tomorrow,fromTime:'08:00',throughTime:'10:00',confirmed:true};
  const initial=await ordinary();check(await call('POST',endpoint,other,payload),404);
  const both=await Promise.all([call('POST',endpoint,worker,payload),call('POST',endpoint,worker,payload)]);
  const r=check(both[0],200).request;assert.deepEqual(check(both[1],200).request,r);assert.equal(r.status,'pending');
  assert.deepEqual(await ordinary(),initial);assert.doesNotMatch(JSON.stringify(r),/PRIVATE/);
  assert.equal(check(await call('GET',endpoint+'?commandId='+payload.commandId,worker),200).requests[0].id,r.id);
  check(await call('GET',endpoint+'?requestId='+r.id,other),404);
  check(await call('GET',endpoint+'?requestId='+r.id,foreign,undefined,foreign.currentTenantId),404);
  const review={action:'prepare',requestId:r.id,expectedVersion:r.version,confirmed:true};
  check(await call('POST',endpoint,worker,review),404);check(await call('POST',endpoint,other,review),404);
  const prepared=check(await call('POST',endpoint,manager,review),200).request;
  assert.equal(prepared.nativeStatus,'draft');assert.ok(prepared.nativeDraftId);
  assert.equal(check(await call('POST',endpoint,manager,review),200).request.nativeDraftId,prepared.nativeDraftId);
  const active=(await ordinary()).find(row=>row.id===prepared.nativeDraftId);assert.equal(active.status,'draft');assert.equal(active.data.reviewCount,1);
  assert.deepEqual((await ordinary()).find(row=>row.id===visit.id),visit);
  check(await call('PATCH',ops+'/'+active.id,manager,{expectedVersion:active.version,status:'active'}),409);
  const workerView=check(await call('GET',endpoint+'?requestId='+r.id,worker),200).requests[0];assert.equal(workerView.nativeStatus,'draft');assert.equal(workerView.nativeDraftId,null);assert.doesNotMatch(JSON.stringify(workerView),/PRIVATE/);
  check(await call('PATCH',ops+'/'+visit.id,manager,{expectedVersion:visit.version,status:'cancelled'}),200);
  check(await call('PATCH',ops+'/'+active.id,manager,{expectedVersion:active.version,status:'active'}),200);
  const activeView=check(await call('GET',endpoint+'?requestId='+r.id,worker),200).requests[0];assert.equal(activeView.nativeStatus,'active');assert.equal(activeView.canAcknowledge,true);
  const ack={action:'acknowledge',requestId:r.id,expectedVersion:prepared.version,nativeVersion:activeView.nativeVersion,confirmed:true};
  check(await call('POST',endpoint,manager,ack),404);check(await call('POST',endpoint,worker,{...ack,nativeVersion:1}),409);
  const recorded=check(await call('POST',endpoint,worker,ack),200).request;assert.ok(recorded.acknowledgedAt);assert.equal(recorded.canAcknowledge,false);
  assert.deepEqual(check(await call('POST',endpoint,worker,ack),200).request,recorded);
  const managerView=check(await call('GET',endpoint+'?requestId='+r.id,manager),200).requests[0];assert.equal(managerView.acknowledgedAt,recorded.acknowledgedAt);
  check(await call('POST',endpoint,worker,{...payload,commandId:randomUUID()}),409);
  const release={action:'request_release',requestId:r.id,expectedVersion:prepared.version,nativeVersion:activeView.nativeVersion,confirmed:true};
  assert.equal(managerView.canRequestRelease,false);assert.equal(recorded.canRequestRelease,true);
  check(await call('POST',endpoint,manager,release),404);check(await call('POST',endpoint,worker,{...release,nativeVersion:1}),409);
  const releaseRequests=await Promise.all([call('POST',endpoint,worker,release),call('POST',endpoint,worker,release)]);
  const requested=check(releaseRequests[0],200).request;assert.deepEqual(check(releaseRequests[1],200).request,requested);
  assert.equal(requested.release.status,'pending');assert.equal(requested.nativeStatus,'active');assert.equal(requested.acknowledgedAt,recorded.acknowledgedAt);
  const waiting=check(await call('GET',endpoint+'?queue=pending',manager),200).requests.find((row:any)=>row.id===r.id);
  assert.ok(waiting);assert.equal(waiting.canReviewRelease,true);
  const approve={action:'approve_release',requestId:r.id,expectedVersion:prepared.version,releaseId:requested.release.id,nativeVersion:activeView.nativeVersion,confirmed:true};
  check(await call('POST',endpoint,worker,approve),404);check(await call('POST',endpoint,manager,{...approve,releaseId:randomUUID()}),409);
  assert.equal((await ordinary()).find(row=>row.id===active.id).status,'active');
  const approved=await Promise.all([call('POST',endpoint,manager,approve),call('POST',endpoint,manager,approve)]);
  const released=check(approved[0],200).request;assert.deepEqual(check(approved[1],200).request,released);
  assert.equal(released.release.status,'approved');assert.equal(released.nativeStatus,'withdrawn');assert.equal(released.acknowledgedAt,recorded.acknowledgedAt);
  assert.equal((await ordinary()).find(row=>row.id===active.id).status,'withdrawn');assert.equal((await ordinary()).find(row=>row.id===visit.id).status,'cancelled');
  check(await call('POST',endpoint,manager,{...approve,action:'decline_release'}),409);
  const next=check(await call('POST',endpoint,worker,{...payload,commandId:randomUUID(),from:later,through:later}),200).request;
  const withdraw={action:'withdraw',requestId:next.id,expectedVersion:next.version,confirmed:true};
  assert.equal(check(await call('POST',endpoint,worker,withdraw),200).request.status,'withdrawn');
  check(await call('POST',endpoint,manager,{...withdraw,action:'prepare'}),409);
  // Worker can replace their own exact unreviewed dates atomically; no native
  // block is created, and a manager cannot approve the obsolete revision.
  const correctionSource=check(await call('POST',endpoint,worker,{...payload,commandId:randomUUID(),from:later,through:later}),200).request;
  const competing=check(await call('POST',endpoint,worker,{...payload,commandId:randomUUID()}),200).request;
  assert.equal(correctionSource.canAmend,true);
  const amend={...payload,action:'amend',commandId:randomUUID(),requestId:correctionSource.id,expectedVersion:correctionSource.version};
  check(await call('POST',endpoint,manager,amend),404);
  check(await call('POST',endpoint,other,amend),404);
  check(await call('POST',endpoint,worker,amend),409);
  assert.equal(check(await call('GET',endpoint+'?requestId='+correctionSource.id,worker),200).requests[0].status,'pending');
  check(await call('POST',endpoint,worker,{action:'withdraw',requestId:competing.id,expectedVersion:competing.version,confirmed:true}),200);
  const replacement=check(await call('POST',endpoint,worker,amend),200).request;
  assert.notEqual(replacement.id,correctionSource.id);assert.equal(replacement.status,'pending');assert.equal(replacement.supersedesRequestId,correctionSource.id);assert.equal(replacement.canAmend,false);
  assert.deepEqual(check(await call('POST',endpoint,worker,amend),200).request,replacement);
  assert.equal(check(await call('GET',endpoint+'?commandId='+amend.commandId,worker),200).requests[0].id,replacement.id);
  assert.equal(check(await call('GET',endpoint+'?requestId='+correctionSource.id,worker),200).requests[0].status,'withdrawn');
  check(await call('POST',endpoint,manager,{action:'prepare',requestId:correctionSource.id,expectedVersion:correctionSource.version,confirmed:true}),409);
  check(await call('POST',endpoint,worker,{...amend,commandId:randomUUID(),requestId:replacement.id,expectedVersion:replacement.version,from:later,through:later}),409);
  const pendingCorrected=check(await call('GET',endpoint+'?queue=pending'),200).requests;
  assert.ok(pendingCorrected.some((r:any)=>r.id===replacement.id));assert.ok(!pendingCorrected.some((r:any)=>r.id===correctionSource.id));
  assert.equal((await ordinary()).filter(row=>row.kind==='worker_time_off').length,1);
  assert.equal((await ordinary()).some(row=>row.kind==='private_worker_absence_request'),false);
 }finally{
  await app.close();const ids=people.map(p=>p.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
   if(moduleId){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,moduleId)));await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});
