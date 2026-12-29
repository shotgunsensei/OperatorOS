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

test('signed new household and multiple pets with exact pending waiver intake and duplicate-safe receipt',async()=>{
 await ensureSchemaReady();const app=fastify(),people:Awaited<ReturnType<typeof createTestUser>>[]=[];
 const create=async()=>{const u=await createTestUser();people.push(u);return u;};let moduleId:string|undefined;
 try{
  const manager=await create(),secondManager=await create(),worker=await create(),foreign=await create();
  const tenant=manager.currentTenantId,mod=await createTestModule('pet-service-manager');moduleId=mod.id;
  await db.insert(tenantModules).values([{tenantId:tenant,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:false},{tenantId:foreign.currentTenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true}]);
  await db.insert(tenantUsers).values([{tenantId:tenant,userId:secondManager.id,role:'member'},{tenantId:tenant,userId:worker.id,role:'member'}]);
  await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:manager.id,moduleId:mod.id,accessLevel:'manager'},{tenantId:tenant,userId:secondManager.id,moduleId:mod.id,accessLevel:'manager'},{tenantId:tenant,userId:worker.id,moduleId:mod.id,accessLevel:'user'}]);
  await app.register(cookie);await registerIndustryOperationsRoutes(app);
  const ops='/v1/modules/pet-service-manager/industry-operations',endpoint=ops+'/prospect-intake';
  const call=(method:'GET'|'POST'|'PATCH',url:string,a=manager,payload?:Record<string,unknown>,workspace=tenant)=>app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({userId:a.id,email:a.email,role:a.role,tokenVersion:a.tokenVersion,sessionType:'platform'})}});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await call('POST',ops,manager,{kind,title,data}),201);
  const date=(days:number)=>new Date(Date.now()+days*86400000).toISOString().slice(0,10);


  const waiver=await post('waiver_edition','Waiver 1',{revision:1,terms:'Synthetic first terms'});
  const p={waiverId:waiver.id,waiverVersion:waiver.version,householdName:'Synthetic New Household',pets:[{name:'Moss',species:'Dog'},{name:'Fern',species:'Cat'}],service:'training',contactName:'PRIVATE name',contactPhone:'919-555-0107',privateNote:'PRIVATE note'};
  check(await call('POST',endpoint+'/preview',worker,p),404);check(await call('POST',endpoint+'/preview',foreign,p,foreign.currentTenantId),404);
  const first=check(await call('POST',endpoint+'/preview',manager,p),200);assert.equal(first.state,'pending');assert.doesNotMatch(JSON.stringify(first),/PRIVATE|919-555/);
  const nextWaiver=await post('waiver_edition','Waiver 2',{revision:2,terms:'Synthetic updated terms'});
  const stale={...p,commandId:randomUUID(),reviewDigest:first.reviewDigest,confirmed:true};
  check(await call('POST',endpoint,manager,stale),409);
  const createdNative=async()=>(await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,tenant))).filter(r=>['industry_v1:household','industry_v1:pet_profile','industry_v1:household_intake'].includes(r.itemType));
  assert.equal((await createdNative()).length,0);
  const updated={...p,waiverId:nextWaiver.id,waiverVersion:nextWaiver.version},fresh=check(await call('POST',endpoint+'/preview',manager,updated),200);
  check(await call('POST',endpoint+'/preview',manager,{...updated,pets:[{name:'Moss',species:'Dog'},{name:' moss ',species:'Cat'}]}),409);
  const cmd={...updated,commandId:randomUUID(),reviewDigest:fresh.reviewDigest,confirmed:true};
  check(await call('POST',endpoint,secondManager,cmd),409);
  const both=await Promise.all([call('POST',endpoint,manager,cmd),call('POST',endpoint,manager,cmd)]),r=check(both[0],200);
  assert.deepEqual(check(both[1],200),r);assert.deepEqual(check(await call('GET',endpoint+'/receipt?commandId='+cmd.commandId),200),r);
  assert.equal((await createdNative()).length,4);assert.equal(r.receipt.currentIntakeStatus,'pending');assert.doesNotMatch(JSON.stringify(r),/PRIVATE|919-555/);
  const intake=(await createdNative()).find(x=>x.itemType==='industry_v1:household_intake')!;
  assert.equal(intake.data.contactName,p.contactName);assert.equal(intake.data.contactPhone,p.contactPhone);assert.equal(intake.data.privateNote,p.privateNote);assert.equal(intake.data.ackActorId,undefined);assert.equal(intake.data.waiverId,nextWaiver.id);
  assert.equal(JSON.parse(String(intake.data.petIds)).length,2);check(await call('POST',endpoint+'/preview',manager,updated),409);
  check(await call('POST',endpoint+'/preview',manager,{...updated,householdName:'Different household'}),409);
  const originalNative=await createdNative(),home=originalNative.find(x=>x.id===r.receipt.householdId)!;
  const add={...updated,householdName:home.title,existingHousehold:{id:home.id,version:home.version},pets:[{name:'Ivy',species:'Dog'},{name:'Ash',species:'Cat'}]};
  check(await call('POST',endpoint+'/preview',manager,{...add,existingHousehold:{id:home.id,version:home.version+1}}),409);
  check(await call('POST',endpoint+'/preview',manager,{...add,pets:[{name:' MOSS ',species:'Dog'}]}),409);
  const addPreview=check(await call('POST',endpoint+'/preview',manager,add),200);assert.deepEqual(addPreview.existingHousehold,add.existingHousehold);
  const addCmd={...add,commandId:randomUUID(),reviewDigest:addPreview.reviewDigest,confirmed:true};
  const added=check(await call('POST',endpoint,manager,addCmd),200);
  assert.equal(added.receipt.householdId,home.id);assert.equal(added.receipt.pets.length,2);assert.equal(added.receipt.currentIntakeStatus,'pending');
  assert.deepEqual(check(await call('POST',endpoint,manager,addCmd),200),added);
  assert.doesNotMatch(JSON.stringify(added),/PRIVATE|919-555/);
  const nowNative=await createdNative();assert.equal(nowNative.length,7);for(const previous of originalNative)assert.deepEqual(nowNative.find(x=>x.id===previous.id),previous);
  check(await call('POST',endpoint+'/preview',manager,add),409);
  const existingPet=nowNative.find(x=>x.id===r.receipt.pets[0].petId)!;
  const otherHome=await post('household','Synthetic unrelated family',{handoff:''}),otherPet=await post('pet_profile','Unrelated pet',{householdId:otherHome.id,species:'Dog',handling:''});
  const mixed={...add,pets:[{name:'Maple',species:'Dog'}],existingPets:[{id:existingPet.id,version:existingPet.version}]};
  check(await call('POST',endpoint+'/preview',manager,{...mixed,existingPets:[{id:existingPet.id,version:existingPet.version+1}]}),409);
  check(await call('POST',endpoint+'/preview',manager,{...mixed,existingPets:[mixed.existingPets[0],mixed.existingPets[0]]}),409);
  check(await call('POST',endpoint+'/preview',manager,{...mixed,existingPets:[{id:otherPet.id,version:otherPet.version}]}),409);
  const beforeMixed=await createdNative(),mixedPreview=check(await call('POST',endpoint+'/preview',manager,mixed),200);
  assert.deepEqual(mixedPreview.existingPets,[{id:existingPet.id,version:existingPet.version,name:existingPet.title,species:existingPet.data.species}]);
  assert.doesNotMatch(JSON.stringify(mixedPreview),/PRIVATE|919-555/);
  const mixedCmd={...mixed,commandId:randomUUID(),reviewDigest:mixedPreview.reviewDigest,confirmed:true};
  const concurrentMixed=await Promise.all([call('POST',endpoint,manager,mixedCmd),call('POST',endpoint,manager,mixedCmd)]);
  const mixedResult=check(concurrentMixed[0],200);assert.deepEqual(check(concurrentMixed[1],200),mixedResult);
  assert.equal(mixedResult.receipt.pets.length,2);assert.equal(mixedResult.receipt.pets[1].petId,existingPet.id);assert.equal(mixedResult.receipt.pets[1].existingVersion,existingPet.version);
  assert.deepEqual(check(await call('GET',endpoint+'/receipt?commandId='+mixedCmd.commandId),200),mixedResult);
  const afterMixed=await createdNative();assert.equal(afterMixed.length,beforeMixed.length+2);
  for(const previous of beforeMixed)assert.deepEqual(afterMixed.find(x=>x.id===previous.id),previous);
  const mixedIntake=afterMixed.find(x=>x.id===mixedResult.receipt.intakeId)!;assert.equal(mixedIntake.status,'pending');assert.equal(mixedIntake.data.ackActorId,undefined);
  assert.deepEqual(JSON.parse(String(mixedIntake.data.petIds)),mixedResult.receipt.pets.map((x:any)=>x.petId).sort());

  const booking={petId:r.receipt.pets[0].petId,date:date(3),startTime:'10:00',duration:30,staff:'Staff',location:'Training',instruction:'',followUp:'',serviceType:'training'};
  check(await call('POST',ops,manager,{kind:'service_booking',title:'Attempt before acknowledgement',data:booking}),409);
  const listed=check(await call('GET',ops),200).records;assert.equal(listed.filter((x:any)=>x.kind==='private_prospect_intake_receipt').length,0);
 }finally{
  await app.close();const ids=people.map(p=>p.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
   if(moduleId){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,moduleId)));await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});
