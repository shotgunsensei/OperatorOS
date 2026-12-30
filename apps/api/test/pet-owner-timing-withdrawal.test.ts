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

test('exact pending booked-visit timing request can be withdrawn without altering the original appointment or credit',async()=>{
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
  process.env.OPERATOROS_PET_OWNER_TIMING_REQUEST_ENABLED='1';process.env.OPERATOROS_PET_OWNER_TIMING_PILOT_TENANT_ID=tenant;
  await app.register(cookie);await registerIndustryOperationsRoutes(app);
  const base='/v1/modules/pet-service-manager/industry-operations',path=base+'/owner-timing';
  const call=(method:'GET'|'POST'|'PATCH',url:string,a=manager,payload?:Record<string,unknown>,workspace=tenant)=>
    app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({userId:a.id,email:a.email,role:a.role,tokenVersion:a.tokenVersion,sessionType:'platform'})}});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await call('POST',base,manager,{kind,title,data}),201);

  const house=await post('household','Synthetic household',{handoff:'PRIVATE household note'});
  const pet=await post('pet_profile','Synthetic Moss',{householdId:house.id,species:'Dog',handling:'PRIVATE behavior'});
  const today=new Date().toISOString().slice(0,10),date=new Date(Date.now()+3*86400000).toISOString().slice(0,10);
  const worker=await post('worker_qualification',manager.name,{workerId:manager.id,effectiveFrom:today,validThrough:date});
  const pack=await post('visit_package','Existing credits',{petId:pet.id,credits:4,noShowPolicy:'release'});
  const visits=[];
  for(const startTime of ['09:00','10:00','11:00','12:00'])visits.push(await post('service_booking','Synthetic visit '+startTime,
   {petId:pet.id,serviceType:'walking',date,startTime,duration:30,staff:manager.name,location:'PRIVATE visit site',
    instruction:'PRIVATE staff note',followUp:'',workerQualificationId:worker.id,packageId:pack.id}));
  const snapshot=()=>db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[pack.id,...visits.map(v=>v.id)])).orderBy(moduleWorkflowItems.id);
  const original=await snapshot();
  const pair=(v:any)=>({householdId:house.id,householdVersion:house.version,petId:pet.id,petVersion:pet.version,visitId:v.id,visitVersion:v.version,recipientId:owner.id});
  const query=(p:Record<string,unknown>)=>'?'+new URLSearchParams(Object.entries(p).map(([k,v])=>[k,String(v)]));
  const makeRequest=async(v:any)=>{
   const p=pair(v),reviewed=check(await call('GET',path+'/admin'+query(p)),200);
   const g=check(await call('POST',path+'/admin',manager,{action:'grant',...p,membershipId:reviewed.recipient.membershipId,
    accessId:reviewed.recipient.accessId,sourceDigest:reviewed.sourceDigest,confirmed:true}),200);
   const preference={grantId:g.grantId,preferredDate:date,preferredWindow:'afternoon',confirmed:true};
   const request=check(await call('POST',path,owner,preference),200).request;
   return {grantId:g.grantId,requestId:request.id,requestDigest:request.digest,confirmed:true,preference};
  };
  const [first,second,third,fourth]=[await makeRequest(visits[0]),await makeRequest(visits[1]),await makeRequest(visits[2]),await makeRequest(visits[3])];
  const pin=({preference:_preference,...value}:typeof first)=>value;
  const verify=(value:typeof first)=>({action:'verify',...pin(value)});
  check(await call('POST',path+'/withdraw',neighbor,pin(first)),404);
  check(await call('POST',path+'/withdraw',manager,pin(first)),404);
  check(await call('POST',path+'/withdraw',owner,{...pin(first),requestDigest:'0'.repeat(64)}),409);
  check(await call('POST',path+'/withdraw',owner,{...pin(first),confirmed:false}),400);
  const correction={...pin(first),preferredDate:date,preferredWindow:'evening'};
  check(await call('POST',path+'/correct',neighbor,correction),404);
  check(await call('POST',path+'/correct',manager,correction),404);
  check(await call('POST',path+'/correct',owner,{...correction,preferredWindow:'afternoon'}),409);
  const both=await Promise.all([call('POST',path+'/correct',owner,correction),call('POST',path+'/correct',owner,correction)]);
  const corrected=check(both[0],200);assert.deepEqual(check(both[1],200),corrected);
  assert.equal(corrected.request.id,first.requestId);assert.notEqual(corrected.request.digest,first.requestDigest);assert.equal(corrected.request.correction.priorWindow,'afternoon');assert.equal(corrected.request.preferredWindow,'evening');
  check(await call('POST',path+'/admin',manager,verify(first)),409);
  check(await call('POST',path+'/withdraw',owner,pin(first)),409);
  const correctedFirst={...first,requestDigest:corrected.request.digest};
  check(await call('POST',path+'/correct',owner,{...pin(correctedFirst),preferredDate:date,preferredWindow:'morning'}),409);
  const saved=check(await call('POST',path+'/withdraw',owner,pin(correctedFirst)),200);
  assert.equal(saved.request.state,'withdrawn');assert.ok(saved.request.withdrawal.id);
  assert.deepEqual(check(await call('POST',path+'/withdraw',owner,pin(correctedFirst)),200),saved);
  check(await call('POST',path,owner,first.preference),409);
  check(await call('POST',path+'/admin',manager,verify(first)),409);
  const managerView=check(await call('GET',path+'/admin'+query(pair(visits[0]))),200);
  assert.deepEqual(managerView.request,saved.request);
  const changedSecond=check(await call('POST',path+'/correct',owner,{...pin(second),preferredDate:date,preferredWindow:'morning'}),200);
  const correctedSecond={...second,requestDigest:changedSecond.request.digest};
  check(await call('POST',path+'/admin',manager,verify(second)),409);
  const verifiedSecond=check(await call('POST',path+'/admin',manager,verify(correctedSecond)),200);
  check(await call('POST',path+'/correct',owner,{...pin(correctedSecond),preferredDate:date,preferredWindow:'evening'}),409);
  const [staffSecond]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,verifiedSecond.staffIntakeId));assert.equal(staffSecond.data.preferredWindow,'morning');

  check(await call('POST',path+'/withdraw',owner,pin(correctedSecond)),409);
  const [w,v]=await Promise.all([call('POST',path+'/withdraw',owner,pin(third)),call('POST',path+'/admin',manager,verify(third))]);
  assert.deepEqual([w.statusCode,v.statusCode].sort(),[200,409]);
  const fourthCorrection=check(await call('POST',path+'/correct',owner,{...pin(fourth),preferredDate:date,preferredWindow:'evening'}),200);
  const correctedFourth={...fourth,requestDigest:fourthCorrection.request.digest};
  const decline={action:'decline',...pin(correctedFourth),reason:'requested_window_unavailable'};
  assert.ok([403,404].includes((await call('POST',path+'/admin',owner,decline)).statusCode));
  check(await call('POST',path+'/admin',manager,{...decline,requestDigest:fourth.requestDigest}),409);
  check(await call('POST',path+'/admin',manager,{...decline,reason:'arbitrary customer note'}),400);
  const declined=check(await call('POST',path+'/admin',manager,decline),200);
  assert.equal(declined.request.state,'declined');assert.equal(declined.request.decline.reason,'requested_window_unavailable');assert.ok(declined.request.correction);
  assert.deepEqual(check(await call('POST',path+'/admin',manager,decline),200),declined);
  check(await call('POST',path+'/admin',manager,{...decline,reason:'original_visit_needed'}),409);
  check(await call('POST',path+'/admin',manager,verify(correctedFourth)),409);
  check(await call('POST',path+'/withdraw',owner,pin(correctedFourth)),409);
  check(await call('POST',path+'/correct',owner,{...pin(correctedFourth),preferredDate:date,preferredWindow:'morning'}),409);
  check(await call('POST',path,owner,{...fourth.preference,preferredWindow:'evening'}),409);
  assert.deepEqual(check(await call('GET',path+'/admin'+query(pair(visits[3]))),200).request,declined.request);
  const ownerView=check(await call('GET',path,owner),200);
  assert.deepEqual(ownerView.grants.find((g:any)=>g.grantId===first.grantId).request,saved.request);
  assert.deepEqual(ownerView.grants.find((g:any)=>g.grantId===fourth.grantId).request,declined.request);
  assert.doesNotMatch(JSON.stringify(ownerView),/PRIVATE|membershipId|accessId|staffIntakeId|householdId|visitId/);
  assert.deepEqual(check(await call('GET',path,neighbor),200).grants,[]);
  const all=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,tenant));
  const receipts=all.filter(r=>r.itemType==='industry_v1:private_owner_timing_withdrawal');
  assert.equal(receipts.length,w.statusCode===200?2:1);
  const receipt=receipts.find(r=>r.data.requestId===first.requestId)!;
  assert.equal(receipt.id,saved.request.withdrawal.id);assert.equal(receipt.createdByUserId,owner.id);
  assert.equal(all.find(r=>r.id===first.requestId)?.status,'withdrawn');assert.equal(all.find(r=>r.id===first.requestId)?.version,3);assert.equal(all.filter(r=>r.itemType==='industry_v1:private_owner_timing_correction').length,3);assert.equal(all.filter(r=>r.itemType==='industry_v1:private_owner_timing_decline').length,1);assert.equal(all.find(r=>r.id===fourth.requestId)?.status,'declined');
  assert.equal(all.filter(r=>r.itemType==='industry_v1:staff_request_intake').length,v.statusCode===200?2:1);
  assert.deepEqual(await snapshot(),original);
  const native=check(await call('GET',base),200);
  assert.doesNotMatch(JSON.stringify(native),/private_owner_timing_withdrawal/);
  await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,owner.id)));
  check(await call('GET',path,owner),404);
  await db.insert(tenantUsers).values({tenantId:tenant,userId:owner.id,role:'viewer'});
  assert.deepEqual(check(await call('GET',path,owner),200).grants,[]);
  check(await call('POST',path+'/withdraw',owner,pin(first)),404);
 }finally{
  delete process.env.OPERATOROS_PET_OWNER_TIMING_REQUEST_ENABLED;delete process.env.OPERATOROS_PET_OWNER_TIMING_PILOT_TENANT_ID;
  await app.close();const ids=people.map(p=>p.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
   if(moduleId){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,moduleId)));
    await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});