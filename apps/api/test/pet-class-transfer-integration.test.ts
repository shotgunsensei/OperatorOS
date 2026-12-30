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

test('signed ordinary group class seat transfer preserves original on full, queued, prerequisite or stale destination and commits exact replacement atomically',async()=>{
 await ensureSchemaReady();const app=fastify(),people:Awaited<ReturnType<typeof createTestUser>>[]=[];
 const create=async()=>{const u=await createTestUser();people.push(u);return u;};let moduleId:string|undefined;
 try{
  const manager=await create(),secondManager=await create(),worker=await create(),foreign=await create();
  const tenant=manager.currentTenantId,mod=await createTestModule('pet-service-manager');moduleId=mod.id;
  await db.insert(tenantModules).values([{tenantId:tenant,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:false},{tenantId:foreign.currentTenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true}]);
  await db.insert(tenantUsers).values([{tenantId:tenant,userId:secondManager.id,role:'member'},{tenantId:tenant,userId:worker.id,role:'member'}]);
  await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:manager.id,moduleId:mod.id,accessLevel:'manager'},{tenantId:tenant,userId:secondManager.id,moduleId:mod.id,accessLevel:'manager'},{tenantId:tenant,userId:worker.id,moduleId:mod.id,accessLevel:'user'}]);
  await app.register(cookie);await registerIndustryOperationsRoutes(app);
  const ops='/v1/modules/pet-service-manager/industry-operations',endpoint=ops+'/class-transfer';
  const call=(method:'GET'|'POST'|'PATCH',url:string,a=manager,payload?:Record<string,unknown>,workspace=tenant)=>app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({userId:a.id,email:a.email,role:a.role,tokenVersion:a.tokenVersion,sessionType:'platform'})}});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await call('POST',ops,manager,{kind,title,data}),201);
  const patch=async(row:any,status:string)=>check(await call('PATCH',ops+'/'+row.id,manager,{expectedVersion:row.version,status}),200);
  const date=(days:number)=>new Date(Date.now()+days*86400000).toISOString().slice(0,10);
  const house=await post('household','Test home',{handoff:'PRIVATE household details'});
  const makePet=(title:string)=>post('pet_profile',title,{householdId:house.id,species:'Dog',handling:'PRIVATE handling'});
  const pet=await makePet('Moss'),other=await makePet('Fern'),third=await makePet('Oak');
  const makeClass=(days:number,capacity=2,prerequisiteId?:string)=>post('group_class','Recall class',{classLabel:'Recall class',date:date(days),startTime:'10:00',duration:30,capacity,...(prerequisiteId?{prerequisiteId}:{})});
  const seat=(session:any,p:any)=>post('class_enrollment','Class reservation',{classId:session.id,petId:p.id});
  const source=await makeClass(3),target=await makeClass(5),full=await makeClass(6,1),queued=await makeClass(7),prior=await makeClass(-1);
  const original=await seat(source,pet),fullSeat=await seat(full,other);
  const attendance=await seat(prior,other);await patch(attendance,'attended');await patch(prior,'completed');
  const prerequisiteTarget=await makeClass(8,2,prior.id);
  await post('class_waitlist','Queue',{classId:queued.id,petId:third.id});
  const pin=(dest:any)=>({seatId:original.id,seatVersion:original.version,sourceClassId:source.id,sourceClassVersion:source.version,targetClassId:dest.id,targetClassVersion:dest.version});
  const current=async(id:string)=>(await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,id)))[0];
  check(await call('POST',endpoint+'/preview',worker,pin(target)),404);
  check(await call('POST',endpoint+'/preview',foreign,pin(target),foreign.currentTenantId),404);
  check(await call('POST',endpoint+'/preview',manager,pin(full)),409);check(await call('POST',endpoint+'/preview',manager,pin(queued)),409);
  check(await call('POST',endpoint+'/preview',manager,pin(prerequisiteTarget)),409);
  assert.equal((await current(original.id)).status,'reserved');assert.equal((await current(fullSeat.id)).status,'reserved');
  const p=check(await call('POST',endpoint+'/preview',manager,pin(target)),200);
  assert.equal(p.petId,pet.id);assert.equal(p.targetReserved,0);assert.equal(p.targetCapacity,2);assert.doesNotMatch(JSON.stringify(p),/PRIVATE/);
  const stale={...pin(target),commandId:randomUUID(),reviewDigest:p.reviewDigest,confirmed:true};
  await seat(target,other);
  check(await call('POST',endpoint+'/commit',manager,stale),409);assert.equal((await current(original.id)).status,'reserved');
  const fresh=check(await call('POST',endpoint+'/preview',manager,pin(target)),200);assert.equal(fresh.targetReserved,1);
  const cmd={...pin(target),commandId:randomUUID(),reviewDigest:fresh.reviewDigest,confirmed:true};
  check(await call('POST',endpoint+'/commit',secondManager,cmd),409);
  const both=await Promise.all([call('POST',endpoint+'/commit',manager,cmd),call('POST',endpoint+'/commit',manager,cmd)]);
  assert.deepEqual(both.map(r=>r.statusCode).sort(),[200,201]);const receipt=both[0].json().receipt;assert.deepEqual(receipt,both[1].json().receipt);
  assert.equal((await current(original.id)).status,'cancelled');assert.equal((await current(original.id)).version,2);
  const replacement=await current(receipt.replacementId);assert.equal(replacement.status,'reserved');assert.equal(replacement.data.classId,target.id);assert.equal(replacement.data.petId,pet.id);
  assert.equal((await current(source.id)).version,source.version);assert.equal((await current(target.id)).version,target.version);
  const url=endpoint+'/receipt?commandId='+cmd.commandId;assert.deepEqual(check(await call('GET',url),200).receipt,receipt);
  check(await call('GET',url,secondManager),409);check(await call('GET',url,foreign,undefined,foreign.currentTenantId),404);
  check(await call('POST',endpoint+'/commit',manager,{...cmd,targetClassId:full.id}),409);
  const listed=check(await call('GET',ops),200).records;assert.equal(listed.some((r:any)=>r.kind==='private_class_transfer_receipt'),false);
  assert.equal(listed.filter((r:any)=>r.kind==='class_enrollment'&&r.data.petId===pet.id&&r.status==='reserved').length,1);
  assert.equal(listed.filter((r:any)=>r.kind==='visit_package'||r.kind==='package_adjustment').length,0);
  // Historical transfer receipt remains exact if the destination later changes.
  const thirdDate=await makeClass(9),chainPin={seatId:replacement.id,seatVersion:replacement.version,sourceClassId:target.id,sourceClassVersion:target.version,targetClassId:thirdDate.id,targetClassVersion:thirdDate.version};
  const chainedPreview=check(await call('POST',endpoint+'/preview',manager,chainPin),200);
  const chained=check(await call('POST',endpoint+'/commit',manager,{...chainPin,commandId:randomUUID(),reviewDigest:chainedPreview.reviewDigest,confirmed:true}),201).receipt;
  assert.equal((await current(chained.replacementId)).status,'reserved');
  const historic=check(await call('GET',url),200).receipt;assert.equal(historic.currentReplacementStatus,'cancelled');assert.equal(historic.replacementId,receipt.replacementId);
  // Move a selected exact ordinary roster together without using the single-seat API loop.
  const groupSource=await makeClass(12,3),groupTarget=await makeClass(14,2),tooSmall=await makeClass(15,1);
  const groupSeatA=await seat(groupSource,pet),groupSeatB=await seat(groupSource,other),untouched=await seat(groupSource,third);
  const group=(d:any)=>({sourceClassId:groupSource.id,sourceClassVersion:groupSource.version,targetClassId:d.id,targetClassVersion:d.version,seats:[{seatId:groupSeatB.id,seatVersion:groupSeatB.version},{seatId:groupSeatA.id,seatVersion:groupSeatA.version}]});
  const cohort=endpoint+'/cohort';
  check(await call('POST',cohort+'/preview',worker,group(groupTarget)),404);
  check(await call('POST',cohort+'/preview',manager,group(tooSmall)),409);
  assert.equal((await current(groupSeatA.id)).status,'reserved');
  const gp=check(await call('POST',cohort+'/preview',manager,group(groupTarget)),200);
  const groupCmd={...group(groupTarget),commandId:randomUUID(),reviewDigest:gp.reviewDigest,confirmed:true};
  const competing=await seat(groupTarget,third);
  check(await call('POST',cohort+'/commit',manager,groupCmd),409);
  assert.equal((await current(groupSeatA.id)).status,'reserved');assert.equal((await current(groupSeatB.id)).status,'reserved');
  await patch(competing,'cancelled');
  const revised=check(await call('POST',cohort+'/preview',manager,group(groupTarget)),200);
  const exactGroup={...groupCmd,reviewDigest:revised.reviewDigest,commandId:randomUUID()};
  const gr=check(await call('POST',cohort+'/commit',manager,exactGroup),201).receipt;
  assert.equal(gr.receipts.length,2);assert.deepEqual(check(await call('POST',cohort+'/commit',manager,exactGroup),200).receipt,gr);
  assert.deepEqual(check(await call('GET',cohort+'/receipt?commandId='+exactGroup.commandId),200).receipt,gr);
  check(await call('GET',cohort+'/receipt?commandId='+exactGroup.commandId,secondManager),409);
  for(const r of gr.receipts){assert.equal((await current(r.seatId)).status,'cancelled');const added=await current(r.replacementId);assert.equal(added.status,'reserved');assert.equal(added.data.classId,groupTarget.id);}
  assert.equal((await current(untouched.id)).status,'reserved');
 }finally{
  await app.close();const ids=people.map(p=>p.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
   if(moduleId){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,moduleId)));await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});
