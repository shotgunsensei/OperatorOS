import {randomUUID} from 'node:crypto';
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

test('signed household recipient corrects exact unreviewed new visit preference once; old digest cannot book and native booking only follows manager review',async()=>{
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

  const correctedDate=new Date(Date.now()+4*86400000).toISOString().slice(0,10);
  const correct={...pin(first),commandId:randomUUID(),serviceType:'training',preferredDate:correctedDate,preferredTime:'13:00',confirmed:true};
  check(await call('POST',path+'/correct',neighbor,correct),404);
  check(await call('POST',path+'/correct',manager,correct),404);
  check(await call('POST',path+'/correct',owner,{...correct,requestDigest:'0'.repeat(64)}),409);
  const simultaneous=await Promise.all([call('POST',path+'/correct',owner,correct),call('POST',path+'/correct',owner,correct)]);
  const saved=check(simultaneous[0],200);assert.deepEqual(check(simultaneous[1],200),saved);const req=saved.request;
  assert.equal(req.id,first.requestId);assert.equal(req.state,'pending');assert.notEqual(req.digest,first.requestDigest);
  assert.equal(req.correction.previousDigest,first.requestDigest);assert.equal(req.correction.previousTime,'09:00');assert.equal(req.correction.commandId,correct.commandId);
  assert.equal(req.preferredDate,correctedDate);assert.equal(req.preferredTime,'13:00');
  const current=await mine();assert.deepEqual(current.grants.find((x:any)=>x.grantId===first.grantId).request,req);assert.doesNotMatch(JSON.stringify(current),/PRIVATE|membershipId|accessId|createdByUserId|householdId|petId|visitId/);
  assert.deepEqual((await mine(neighbor)).grants,[]);
  assert.equal((await source(pets[0])).request.digest,req.digest);
  check(await call('POST',path+'/admin',manager,{action:'review',...pin(first),confirmed:true}),409);
  check(await call('POST',path+'/correct',owner,{...correct,commandId:randomUUID(),preferredTime:'14:00'}),409);
  const draft=await review(second);check(await call('POST',path+'/correct',owner,{...correct,...pin(second),commandId:randomUUID()}),409);
  const currentPin={grantId:first.grantId,requestId:first.requestId,requestDigest:req.digest};
  const reviewNew=check(await call('POST',path+'/admin',manager,{action:'review',...currentPin,confirmed:true}),200).review;
  const records=check(await call('GET',base),200).records as any[];assert.equal(records.filter(r=>r.kind==='service_booking').length,0);
  const bookData={petId:pets[0].id,serviceType:'training',date:correctedDate,startTime:'13:00',duration:30,staff:'Synthetic manager',location:'Synthetic site',instruction:'',followUp:''};
  check(await call('POST',path+'/admin/book',manager,{...pin(first),reviewId:reviewNew.id,commandNonce:randomUUID(),confirmed:true,title:'Synthetic old visit',data:bookData}),409);
  const booked=check(await call('POST',path+'/admin/book',manager,{...currentPin,reviewId:reviewNew.id,commandNonce:randomUUID(),confirmed:true,title:'Synthetic corrected visit',data:bookData}),200);
  assert.equal(booked.booking.state,'booked_as_requested');
  const thirdCorrection={...correct,...pin(third),commandId:randomUUID(),preferredTime:'15:00'};
  const thirdSaved=check(await call('POST',path+'/correct',owner,thirdCorrection),200).request;
  check(await call('POST',path+'/withdraw',owner,{...pin(third),reviewId:null,confirmed:true}),409);
  const withdrawn=check(await call('POST',path+'/withdraw',owner,{grantId:third.grantId,requestId:third.requestId,requestDigest:thirdSaved.digest,reviewId:null,confirmed:true}),200);
  assert.equal(withdrawn.request.state,'withdrawn');assert.equal(withdrawn.request.correction.commandId,thirdCorrection.commandId);
  const stored=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,tenant));
  assert.equal(stored.find(r=>r.id===third.requestId)?.version,3);
  assert.equal(stored.filter(r=>r.itemType==='industry_v1:private_owner_new_visit_correction').length,2);
  assert.equal(stored.filter(r=>r.itemType==='industry_v1:service_booking').length,1);
  assert.equal(stored.filter(r=>r.itemType==='industry_v1:visit_package').length,0);
  await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,owner.id)));
  check(await call('POST',path+'/correct',owner,correct),404);
 }finally{
  delete process.env.OPERATOROS_PET_NEW_VISIT_ENABLED;delete process.env.OPERATOROS_PET_NEW_VISIT_PILOT_TENANT_ID;
  await app.close();const ids=people.map(p=>p.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
   if(moduleId){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,moduleId)));
    await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});