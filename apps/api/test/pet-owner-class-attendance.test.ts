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

test('completed class attendance is released independently to the exact household without new bookings or finance changes',async()=>{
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
  process.env.OPERATOROS_PET_OWNER_CLASS_ENABLED='1';process.env.OPERATOROS_PET_OWNER_CLASS_PILOT_TENANT_ID=tenant;
  await app.register(cookie);await registerIndustryOperationsRoutes(app);
  const base='/v1/modules/pet-service-manager/industry-operations',classPath=base+'/owner-class',path=classPath+'/attendance';
  const call=(method:'GET'|'POST'|'PATCH',url:string,a=manager,payload?:Record<string,unknown>,workspace=tenant)=>
   app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({userId:a.id,email:a.email,role:a.role,tokenVersion:a.tokenVersion,sessionType:'platform'})}});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await call('POST',base,manager,{kind,title,data}),201);
  const patch=async(row:any,payload:Record<string,unknown>)=>check(await call('PATCH',base+'/'+row.id,manager,{expectedVersion:row.version,...payload}),200);
  const ordinary=async()=>check(await call('GET',base),200).records as any[];
  const house=await post('household','Synthetic household',{handoff:'PRIVATE notes'});
  const pet=await post('pet_profile','First pet',{householdId:house.id,species:'Dog',handling:'PRIVATE behavior'});
  const otherPet=await post('pet_profile','Second pet',{householdId:house.id,species:'Dog',handling:'PRIVATE second behavior'});
  const date=new Date(Date.now()-3*86400000).toISOString().slice(0,10);
  const draft=await post('class_series','Published skills',{classLabel:'Published skills',startsOn:date,startTime:'09:00',duration:45,capacity:2,sessions:2,timeZone:'UTC'});
  await patch(draft,{status:'published'});
  const session=(await ordinary()).filter(r=>r.kind==='group_class'&&r.data.seriesId===draft.id).sort((a,b)=>a.data.date.localeCompare(b.data.date))[0];
  const seat=await post('class_enrollment','Native enrolled pet',{classId:session.id,petId:pet.id});
  const second=await post('class_enrollment','Native second pet',{classId:session.id,petId:otherPet.id});
  const pair=(s:any,p:any,e:any,recipientId=owner.id)=>({householdId:house.id,householdVersion:house.version,petId:p.id,petVersion:p.version,
   classId:s.id,classVersion:s.version,enrollmentId:e.id,enrollmentVersion:e.version,recipientId});
  const query=(p:Record<string,unknown>)=>'?'+new URLSearchParams(Object.entries(p).map(([k,v])=>[k,String(v)]));
  const mine=async(a=owner)=>check(await call('GET',path,a),200);
  assert.deepEqual((await mine()).reports,[]);
  check(await call('GET',path+'/admin'+query(pair(session,pet,seat))),404);
  const attended=await patch(seat,{status:'attended'}),absent=await patch(second,{status:'no_show'});
  const complete=await patch(session,{status:'completed'});
  const before=(await ordinary()).filter(r=>['class_enrollment','group_class','class_series','service_booking'].includes(r.kind)||/package|credit|payment/.test(r.kind));
  const p1=pair(complete,pet,attended),p2=pair(complete,otherPet,absent);
  const preview=async(p:any)=>check(await call('GET',path+'/admin'+query(p)),200);
  check(await call('GET',path+'/admin'+query({...p1,enrollmentId:absent.id,enrollmentVersion:absent.version})),404);
  check(await call('GET',path+'/admin'+query({...p1,classVersion:session.version})),404);
  check(await call('GET',path+'/admin'+query(p1),owner),403);
  check(await call('GET',path+'/admin'+query(p1),otherManager,undefined,otherManager.currentTenantId),404);
  const release=async(p:any)=>{
   const view=await preview(p);assert.equal(view.state,'available');
   const command={action:'grant',...p,membershipId:view.recipient.membershipId,accessId:view.recipient.accessId,sourceDigest:view.sourceDigest,confirmed:true};
   check(await call('POST',path+'/admin',manager,{...command,sourceDigest:'0'.repeat(64)}),409);
   const receipt=check(await call('POST',path+'/admin',manager,command),200);
   assert.deepEqual(check(await call('POST',path+'/admin',manager,command),200),receipt);
   return receipt.grantId;
  };
  const g1=await release(p1),g2=await release(p2);
  assert.deepEqual((await mine(neighbor)).reports,[]);
  const ownerRead=await call('GET',path,owner);assert.equal(ownerRead.headers['cache-control'],'private, no-store');
  const reports=check(ownerRead,200).reports as any[];
  assert.equal(reports.length,2);assert.equal(reports.find(r=>r.grantId===g1).preview.outcome,'attended');assert.equal(reports.find(r=>r.grantId===g2).preview.outcome,'no_show');
  assert.doesNotMatch(ownerRead.body,/PRIVATE|householdId|enrollmentId|classId|petId|membershipId|accessId|sourceDigest|createdByUserId/);
  assert.deepEqual(check(await call('GET',classPath+'?entry=1',owner),200),{tenantId:tenant,recipientId:owner.id,active:2,attention:0,pending:0});
  const revoke={action:'revoke',grantId:g1,enrollmentId:attended.id,recipientId:owner.id,expectedVersion:1,confirmed:true};
  check(await call('POST',path+'/admin',manager,revoke),200);
  assert.equal((await mine()).reports.some((r:any)=>r.grantId===g1),false);
  const revRead=path+'/admin/revocation'+query({grantId:g1,enrollmentId:attended.id,recipientId:owner.id,expectedVersion:1});
  assert.equal(check(await call('GET',revRead),200).state,'revoked');check(await call('GET',revRead,owner),403);
  // Native work is untouched, including the attendance outcome.
  assert.deepEqual((await ordinary()).filter(r=>['class_enrollment','group_class','class_series','service_booking'].includes(r.kind)||/package|credit|payment/.test(r.kind)),before);
  // Changed native evidence is withheld instead of exposing stale report data.
  await db.update(moduleWorkflowItems).set({version:absent.version+1}).where(eq(moduleWorkflowItems.id,absent.id));
  assert.equal((await mine()).reports.some((r:any)=>r.grantId===g2),false);
  assert.equal((await preview(pair(complete,otherPet,{...absent,version:absent.version+1}))).state,'stale');
  await db.update(moduleWorkflowItems).set({version:absent.version}).where(eq(moduleWorkflowItems.id,absent.id));
  assert.equal((await mine()).reports.some((r:any)=>r.grantId===g2),true);
  const [activeRelease]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,g2));
  await db.update(moduleWorkflowItems).set({data:{...activeRelease.data,issuedAt:new Date(Date.now()-8*86400000).toISOString(),expiresAt:new Date(Date.now()-86400000).toISOString()}}).where(eq(moduleWorkflowItems.id,g2));
  assert.deepEqual((await mine()).reports,[]);
  await db.update(moduleWorkflowItems).set({data:activeRelease.data}).where(eq(moduleWorkflowItems.id,g2));
  await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,owner.id)));
  check(await call('GET',path,owner),404);
  await db.insert(tenantUsers).values({tenantId:tenant,userId:owner.id,role:'viewer'});
  assert.deepEqual((await mine()).reports,[]);
  const stored=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,tenant));
  assert.equal(stored.filter(r=>r.itemType==='industry_v1:private_owner_class_attendance_release').length,2);
  assert.equal(stored.find(r=>r.id===g1)?.status,'revoked');
  assert.equal(stored.some(r=>r.itemType==='industry_v1:private_owner_class_grant'),false);
  assert.equal(stored.some(r=>r.itemType==='industry_v1:private_owner_class_request'),false);
  const standalone=await post('group_class','Standalone completed workshop',{classLabel:'Standalone completed workshop',date,startTime:'14:00',duration:45,capacity:2,timeZone:'UTC'});
  const standaloneSeat=await post('class_enrollment','Standalone reservation',{classId:standalone.id,petId:pet.id});
  const standaloneOutcome=await patch(standaloneSeat,{status:'attended'}),standaloneComplete=await patch(standalone,{status:'completed'});
  const standalonePair=pair(standaloneComplete,pet,standaloneOutcome),standaloneRelease=await release(standalonePair);
  assert.equal((await mine()).reports.find((r:any)=>r.grantId===standaloneRelease).preview.outcome,'attended');
  assert.deepEqual((await mine(neighbor)).reports,[]);
  await db.update(moduleWorkflowItems).set({version:standaloneComplete.version+1}).where(eq(moduleWorkflowItems.id,standaloneComplete.id));
  assert.deepEqual((await mine()).reports,[]);

 }finally{
  delete process.env.OPERATOROS_PET_OWNER_CLASS_ENABLED;delete process.env.OPERATOROS_PET_OWNER_CLASS_PILOT_TENANT_ID;
  await app.close();const ids=people.map(p=>p.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
   if(moduleId){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,moduleId)));
    await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});