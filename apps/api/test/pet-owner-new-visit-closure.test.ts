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

test('exact unbooked new visit request may be declined or withdrawn with immutable receipt and no native booking',async()=>{
 await ensureSchemaReady();const app=fastify(),people:Awaited<ReturnType<typeof createTestUser>>[]=[];
 const create=async()=>{const user=await createTestUser();people.push(user);return user;};
 let moduleId:string|undefined;
 try{
  const manager=await create(),owner=await create(),neighbor=await create(),otherManager=await create();
  const tenant=manager.currentTenantId;const mod=await createTestModule('pet-service-manager');moduleId=mod.id;
  await db.insert(tenantModules).values([{tenantId:tenant,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:false},
   {tenantId:otherManager.currentTenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true}]);
  await db.insert(tenantUsers).values([{tenantId:tenant,userId:owner.id,role:'viewer'},{tenantId:tenant,userId:neighbor.id,role:'viewer'},{tenantId:tenant,userId:otherManager.id,role:'member'}]);
  await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:manager.id,moduleId:mod.id,accessLevel:'manager'},
   {tenantId:tenant,userId:owner.id,moduleId:mod.id,accessLevel:'none'},{tenantId:tenant,userId:neighbor.id,moduleId:mod.id,accessLevel:'none'},{tenantId:tenant,userId:otherManager.id,moduleId:mod.id,accessLevel:'manager'}]);
  process.env.OPERATOROS_PET_NEW_VISIT_ENABLED='1';process.env.OPERATOROS_PET_NEW_VISIT_PILOT_TENANT_ID=tenant;
  await app.register(cookie);await registerIndustryOperationsRoutes(app);
  const base='/v1/modules/pet-service-manager/industry-operations',path=base+'/owner-new-visit';
  const call=(method:'GET'|'POST'|'PATCH',url:string,a=manager,payload?:Record<string,unknown>,workspace=tenant)=>
    app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({userId:a.id,email:a.email,role:a.role,tokenVersion:a.tokenVersion,sessionType:'platform'})}});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await call('POST',base,manager,{kind,title,data}),201);
  const house=await post('household','Synthetic household',{handoff:'PRIVATE household note'});
  const makePet=(title:string)=>post('pet_profile',title,{householdId:house.id,species:'Dog',handling:'PRIVATE behavior'});
  const pets=await Promise.all(['Decline','Withdraw','Book'].map(makePet));
  const date=new Date(Date.now()+3*86400000).toISOString().slice(0,10);
  const query=(p:Record<string,unknown>)=>'?'+new URLSearchParams(Object.entries(p).map(([k,v])=>[k,String(v)]));
  const pair=(p:any)=>({householdId:house.id,householdVersion:house.version,petId:p.id,petVersion:p.version,recipientId:owner.id});
  const mine=async(a=owner)=>check(await call('GET',path,a),200);
  const source=async(p:any)=>check(await call('GET',path+'/admin'+query(pair(p))),200);
  const makeRequest=async(p:any,time:string)=>{
   const reviewed=await source(p);
   const grant=check(await call('POST',path+'/admin',manager,{action:'grant',...pair(p),membershipId:reviewed.recipient.membershipId,accessId:reviewed.recipient.accessId,sourceDigest:reviewed.sourceDigest,confirmed:true}),200);
   const preference={grantId:grant.grantId,serviceType:'walking',preferredDate:date,preferredTime:time,confirmed:true};
   const r=check(await call('POST',path,owner,preference),200).request;
   return {grantId:grant.grantId,requestId:r.id,requestDigest:r.digest,preference};
  };
  const first=await makeRequest(pets[0],'09:00'),second=await makeRequest(pets[1],'10:00'),third=await makeRequest(pets[2],'11:00');
  const pin=(r:typeof first)=>({grantId:r.grantId,requestId:r.requestId,requestDigest:r.requestDigest});
  const review=async(r:typeof first)=>check(await call('POST',path+'/admin',manager,{action:'review',...pin(r),confirmed:true}),200).review;
  const draft=await review(second),bookReview=await review(third);
  const decline={action:'decline',...pin(first),reviewId:null,reason:'schedule_unavailable',confirmed:true};
  const withdraw={...pin(second),reviewId:draft.id,confirmed:true};
  const staleWithdraw={...withdraw,reviewId:null};
  check(await call('POST',path+'/withdraw',owner,staleWithdraw),409);
  check(await call('POST',path+'/withdraw',neighbor,withdraw),404);
  check(await call('POST',path+'/admin',owner,decline),403);
  check(await call('POST',path+'/admin',manager,{...decline,requestDigest:'0'.repeat(64)}),409);
  check(await call('POST',path+'/admin',otherManager,decline,otherManager.currentTenantId),404);
  const declined=check(await call('POST',path+'/admin',manager,decline),200);
  assert.equal(declined.request.state,'declined');assert.equal(declined.request.closure.reason,'schedule_unavailable');
  assert.deepEqual(check(await call('POST',path+'/admin',manager,decline),200),declined);
  const declineRead=path+'/admin/closure-receipt'+query({...pin(first),reviewId:'',reason:'schedule_unavailable'});
  assert.deepEqual(check(await call('GET',declineRead),200).closure,declined.request.closure);
  check(await call('GET',declineRead,otherManager),409);
  check(await call('GET',declineRead,owner),403);
  check(await call('POST',path+'/admin',otherManager,decline),409);
  check(await call('POST',path+'/admin',manager,{...decline,reason:'service_unavailable'}),409);
  check(await call('POST',path+'/admin',manager,{action:'review',...pin(first),confirmed:true}),409);
  const withdrawn=check(await call('POST',path+'/withdraw',owner,withdraw),200);
  assert.equal(withdrawn.request.state,'withdrawn');assert.equal(withdrawn.request.closure.reason,'owner_withdrew');
  assert.deepEqual(check(await call('POST',path+'/withdraw',owner,withdraw),200),withdrawn);
  check(await call('GET',path+'/admin/draft'+query({...pin(second),reviewId:draft.id})),409);
  const bookingData={petId:pets[2].id,serviceType:'walking',date,startTime:'11:00',duration:30,staff:'Synthetic manager',location:'Synthetic site',instruction:'',followUp:''};
  const attempt=(r:typeof first,reviewId:string,data:Record<string,unknown>)=>({ ...pin(r),reviewId,commandNonce:'00000000-0000-4000-8000-000000000123',confirmed:true,title:'Synthetic visit',data });
  check(await call('POST',path+'/admin/book',manager,attempt(second,draft.id,{...bookingData,petId:pets[1].id,startTime:'10:00'})),409);
  const book=check(await call('POST',path+'/admin/book',manager,attempt(third,bookReview.id,bookingData)),200);
  assert.equal(book.booking.state,'booked_as_requested');
  check(await call('POST',path+'/withdraw',owner,{...pin(third),reviewId:bookReview.id,confirmed:true}),409);
  check(await call('POST',path+'/admin',manager,{...decline,...pin(third),reviewId:bookReview.id}),409);
  const got=await mine();assert.equal(got.grants.find((x:any)=>x.grantId===first.grantId).request.closure.id,declined.request.closure.id);
  assert.equal(got.grants.find((x:any)=>x.grantId===second.grantId).request.closure.id,withdrawn.request.closure.id);
  assert.doesNotMatch(JSON.stringify(got),/PRIVATE|membershipId|accessId|createdByUserId|householdId|petId|visitId/);
  assert.deepEqual((await mine(neighbor)).grants,[]);
  const records=check(await call('GET',base),200).records as any[];
  assert.equal(records.filter(r=>r.kind==='service_booking').length,1);
  assert.equal(records.some(r=>/private_owner|credit|payment/.test(r.kind)),false);
  const stored=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,tenant));
  const terminal=stored.filter(r=>[first.requestId,second.requestId].includes(r.id));
  assert.deepEqual(terminal.map(r=>r.status).sort(),['declined','withdrawn']);
  assert.ok(terminal.every(r=>r.version===2&&typeof r.data.requestDigest==='string'));
  const receipts=stored.filter(r=>r.itemType==='industry_v1:private_owner_new_visit_closure_receipt');
  assert.equal(receipts.length,2);assert.equal(receipts.find(r=>r.data.requestId===first.requestId)?.createdByUserId,manager.id);
  assert.equal(receipts.find(r=>r.data.requestId===second.requestId)?.createdByUserId,owner.id);
  await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,owner.id)));
  check(await call('GET',path,owner),404);
  await db.insert(tenantUsers).values({tenantId:tenant,userId:owner.id,role:'viewer'});
  assert.deepEqual((await mine()).grants,[]);
  check(await call('POST',path+'/withdraw',owner,withdraw),404);
 }finally{
  delete process.env.OPERATOROS_PET_NEW_VISIT_ENABLED;delete process.env.OPERATOROS_PET_NEW_VISIT_PILOT_TENANT_ID;
  await app.close();const ids=people.map(p=>p.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
   if(moduleId){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,moduleId)));
    await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});