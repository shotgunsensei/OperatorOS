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

test('signed pending intake contact correction keeps exact cohort gated until fresh acknowledgement and retains receipt',async()=>{
 await ensureSchemaReady();const app=fastify(),people:Awaited<ReturnType<typeof createTestUser>>[]=[];
 const create=async()=>{const u=await createTestUser();people.push(u);return u;};let moduleId:string|undefined;
 try{
  const manager=await create(),secondManager=await create(),worker=await create(),foreign=await create();
  const tenant=manager.currentTenantId,mod=await createTestModule('pet-service-manager');moduleId=mod.id;
  await db.insert(tenantModules).values([{tenantId:tenant,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:false},{tenantId:foreign.currentTenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true}]);
  await db.insert(tenantUsers).values([{tenantId:tenant,userId:secondManager.id,role:'member'},{tenantId:tenant,userId:worker.id,role:'member'}]);
  await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:manager.id,moduleId:mod.id,accessLevel:'manager'},{tenantId:tenant,userId:secondManager.id,moduleId:mod.id,accessLevel:'manager'},{tenantId:tenant,userId:worker.id,moduleId:mod.id,accessLevel:'user'}]);
  await app.register(cookie);await registerIndustryOperationsRoutes(app);
  const ops='/v1/modules/pet-service-manager/industry-operations',endpoint=ops+'/intake-correction';
  const call=(method:'GET'|'POST'|'PATCH',url:string,a=manager,payload?:Record<string,unknown>,workspace=tenant)=>app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({userId:a.id,email:a.email,role:a.role,tokenVersion:a.tokenVersion,sessionType:'platform'})}});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await call('POST',ops,manager,{kind,title,data}),201);
  const date=(days:number)=>new Date(Date.now()+days*86400000).toISOString().slice(0,10);

  const waiver=await post('waiver_edition','Current terms',{revision:1,terms:'Synthetic agreed training terms.'});
  const house=await post('household','Test home',{handoff:'PRIVATE household details'});
  const makePet=(title:string)=>post('pet_profile',title,{householdId:house.id,species:'Dog',handling:'PRIVATE handling'});
  const pet=await makePet('Moss'),other=await makePet('Fern'),third=await makePet('Oak');
  const intake=(pets:any[])=>post('household_intake','Pending intake',{householdId:house.id,waiverId:waiver.id,petIds:JSON.stringify(pets.map(p=>p.id).sort()),service:'training',
   contactName:'PRIVATE original contact',contactPhone:'+12025550101',privateNote:'PRIVATE original note'});
  const source=await intake([pet,other]),later=await intake([third]);
  const current=async(id:string)=>(await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,id)))[0];
  const session=await post('group_class','Recall class',{classLabel:'Recall class',date:date(5),startTime:'10:00',duration:30,capacity:3});
  const book=(p:any)=>call('POST',ops,manager,{kind:'class_enrollment',title:'Reservation',data:{classId:session.id,petId:p.id}});
  check(await book(pet),409);check(await book(other),409);
  const cmd={intakeId:source.id,intakeVersion:source.version,waiverId:waiver.id,waiverVersion:waiver.version,commandId:randomUUID(),
   contactName:'PRIVATE corrected contact',contactPhone:'+12025550102',privateNote:'PRIVATE corrected note',confirmed:true};
  check(await call('POST',endpoint,worker,cmd),404);
  check(await call('POST',endpoint,foreign,cmd,foreign.currentTenantId),404);
  check(await call('POST',endpoint,manager,{...cmd,waiverVersion:2}),409);
  check(await call('POST',endpoint,manager,{...cmd,contactPhone:'not a phone'}),400);
  check(await call('POST',endpoint,manager,{...cmd,confirmed:false}),400);
  assert.equal((await current(source.id)).status,'pending');
  const both=await Promise.all([call('POST',endpoint,manager,cmd),call('POST',endpoint,manager,cmd)]);
  const result=check(both[0],200);assert.deepEqual(check(both[1],200),result);
  const receipt=result.receipt;assert.equal(receipt.petCount,2);assert.equal(receipt.currentReplacementStatus,'pending');
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|1202555010|petIds|contactName|contactPhone/);
  const original=await current(source.id),replacement=await current(receipt.newIntakeId);
  assert.equal(original.status,'voided');assert.equal(original.data.contactPhone,'+12025550101');
  assert.equal(replacement.status,'pending');assert.equal(replacement.data.contactPhone,'+12025550102');
  for(const field of ['householdId','waiverId','petIds','service'])assert.equal(replacement.data[field],original.data[field]);
  assert.equal(replacement.data.acknowledger,undefined);
  check(await book(pet),409);check(await book(other),409);
  check(await call('POST',endpoint,manager,{...cmd,contactPhone:'+12025550103'}),409);
  check(await call('POST',endpoint,secondManager,cmd),409);
  const url=endpoint+'/receipt?intakeId='+source.id;assert.deepEqual(check(await call('GET',url),200).receipt,receipt);
  assert.equal(check(await call('GET',url,foreign,undefined,foreign.currentTenantId),200).receipt,null);
  check(await call('GET',url,secondManager),409);
  check(await call('PATCH',ops+'/'+replacement.id,manager,{expectedVersion:replacement.version,status:'acknowledged',data:{acknowledger:'Synthetic guardian',ackSource:'in_person',ackReference:'Synthetic evidence'}}),200);
  check(await book(pet),201);check(await book(other),201);
  assert.equal(check(await call('GET',url),200).receipt.currentReplacementStatus,'acknowledged');
  const listed=check(await call('GET',ops),200).records;assert.equal(listed.some((r:any)=>r.kind==='private_intake_contact_correction'),false);
  const fourth=await makePet('Maple'),fifth=await makePet('Birch'),cohortSource=await intake([fourth]);
  const cohortCmd={...cmd,intakeId:cohortSource.id,intakeVersion:cohortSource.version,commandId:randomUUID(),pets:[{id:fourth.id,version:fourth.version},{id:fifth.id,version:fifth.version}]};
  check(await call('POST',endpoint,manager,{...cohortCmd,pets:[{id:fourth.id,version:fourth.version},{id:fifth.id,version:fifth.version+1}]}),409);
  check(await call('POST',endpoint,manager,{...cohortCmd,pets:[{id:fourth.id,version:fourth.version},{id:third.id,version:third.version}]}),409);
  check(await call('POST',endpoint,manager,{...cohortCmd,pets:[{id:fifth.id,version:fifth.version}]}),409);
  assert.equal((await current(cohortSource.id)).status,'pending');
  const corrected=check(await call('POST',endpoint,manager,cohortCmd),200).receipt;
  assert.deepEqual(corrected.selectedPets,[...cohortCmd.pets].sort((a,b)=>a.id.localeCompare(b.id)));assert.equal(corrected.previousPetCount,1);
  assert.deepEqual(check(await call('POST',endpoint,manager,cohortCmd),200).receipt,corrected);
  check(await call('POST',endpoint,manager,{...cohortCmd,pets:[{id:fourth.id,version:fourth.version}]}),409);
  const oldCohort=await current(cohortSource.id),newCohort=await current(corrected.newIntakeId);
  assert.equal(oldCohort.status,'voided');assert.equal(oldCohort.data.petIds,JSON.stringify([fourth.id]));
  assert.equal(newCohort.status,'pending');assert.equal(newCohort.data.petIds,JSON.stringify([fourth.id,fifth.id].sort()));assert.equal(newCohort.data.acknowledger,undefined);
  check(await book(fourth),409);check(await book(fifth),409);
  check(await call('PATCH',ops+'/'+newCohort.id,manager,{expectedVersion:newCohort.version,status:'acknowledged',data:{acknowledger:'Synthetic guardian',ackSource:'in_person',ackReference:'Synthetic evidence'}}),200);
  check(await book(fifth),201);
  await post('waiver_edition','New terms',{revision:2,terms:'Synthetic revised training terms.'});
  check(await call('POST',endpoint,manager,{...cmd,intakeId:later.id,intakeVersion:later.version,commandId:randomUUID()}),409);
  assert.equal((await current(later.id)).status,'pending');check(await book(third),409);
 }finally{
  await app.close();const ids=people.map(p=>p.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
   if(moduleId){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,moduleId)));await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});
