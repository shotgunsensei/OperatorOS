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

test('signed readiness release rechecks current policy block and preserves native waitlist and other seats',async()=>{
 await ensureSchemaReady();const app=fastify(),people:Awaited<ReturnType<typeof createTestUser>>[]=[];
 const create=async()=>{const u=await createTestUser();people.push(u);return u;};let moduleId:string|undefined;
 try{
  const manager=await create(),secondManager=await create(),worker=await create(),foreign=await create();
  const tenant=manager.currentTenantId,mod=await createTestModule('pet-service-manager');moduleId=mod.id;
  await db.insert(tenantModules).values([{tenantId:tenant,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:false},{tenantId:foreign.currentTenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true}]);
  await db.insert(tenantUsers).values([{tenantId:tenant,userId:secondManager.id,role:'member'},{tenantId:tenant,userId:worker.id,role:'member'}]);
  await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:manager.id,moduleId:mod.id,accessLevel:'manager'},{tenantId:tenant,userId:secondManager.id,moduleId:mod.id,accessLevel:'manager'},{tenantId:tenant,userId:worker.id,moduleId:mod.id,accessLevel:'user'}]);
  await app.register(cookie);await registerIndustryOperationsRoutes(app);
  const ops='/v1/modules/pet-service-manager/industry-operations',endpoint=ops+'/class-readiness-release';
  const call=(method:'GET'|'POST'|'PATCH',url:string,a=manager,payload?:Record<string,unknown>,workspace=tenant)=>app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({userId:a.id,email:a.email,role:a.role,tokenVersion:a.tokenVersion,sessionType:'platform'})}});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await call('POST',ops,manager,{kind,title,data}),201);
  const patch=async(row:any,status:string)=>check(await call('PATCH',ops+'/'+row.id,manager,{expectedVersion:row.version,status}),200);
  const date=(days:number)=>new Date(Date.now()+days*86400000).toISOString().slice(0,10);

  const house=await post('household','Test home',{handoff:'PRIVATE household details'});
  const makePet=(title:string)=>post('pet_profile',title,{householdId:house.id,species:'Dog',handling:'PRIVATE handling'});
  const pet=await makePet('Moss'),other=await makePet('Fern'),third=await makePet('Oak');
  const session=await post('group_class','Recall class',{classLabel:'Recall class',date:date(5),startTime:'10:00',duration:30,capacity:2});
  const seat=(p:any)=>post('class_enrollment','Class reservation',{classId:session.id,petId:p.id});
  const original=await seat(pet),kept=await seat(other);
  const queued=await post('class_waitlist','Waitlist entry',{classId:session.id,petId:third.id});
  const pin={classId:session.id,classVersion:session.version,reservationId:original.id,reservationVersion:original.version};
  const current=async(id:string)=>(await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,id)))[0];
  const snapshot=()=>db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[kept.id,queued.id,session.id])).orderBy(moduleWorkflowItems.id);
  const initial=await snapshot();
  check(await call('POST',endpoint+'/preview',worker,pin),404);
  check(await call('POST',endpoint+'/preview',foreign,pin,foreign.currentTenantId),404);
  check(await call('POST',endpoint+'/preview',manager,pin),409);
  const hold=(day:number)=>post('eligibility_review','Hold',{petId:pet.id,decision:'hold',effectiveFrom:date(day),validThrough:null,reviewNote:'PRIVATE hold detail'});
  await hold(0);
  const preview=check(await call('POST',endpoint+'/preview',manager,pin),200);
  assert.deepEqual(preview.reasons,['eligibility_not_clear']);assert.doesNotMatch(JSON.stringify(preview),/PRIVATE|householdId/);
  const cmd={...pin,reviewDigest:preview.reviewDigest,confirmed:true};
  await post('eligibility_review','Clear',{petId:pet.id,decision:'cleared',effectiveFrom:date(1),validThrough:date(30),reviewNote:'PRIVATE cleared evidence'});
  check(await call('POST',endpoint+'/commit',manager,cmd),409);assert.equal((await current(original.id)).status,'reserved');
  await hold(2);
  const fresh=check(await call('POST',endpoint+'/preview',manager,pin),200);
  assert.notEqual(fresh.reviewDigest,preview.reviewDigest);
  const complete={...pin,reviewDigest:fresh.reviewDigest,confirmed:true};
  check(await call('POST',endpoint+'/commit',secondManager,complete),409);
  check(await call('POST',endpoint+'/commit',manager,cmd),409);
  const both=await Promise.all([call('POST',endpoint+'/commit',manager,complete),call('POST',endpoint+'/commit',manager,complete)]);
  const result=check(both[0],200);assert.deepEqual(check(both[1],200),result);
  const receipt=result.receipt;assert.equal(receipt.releasedVersion,2);assert.deepEqual(receipt.reasons,['eligibility_not_clear']);
  assert.equal((await current(original.id)).status,'cancelled');assert.equal((await current(original.id)).version,2);
  assert.deepEqual(await snapshot(),initial);
  const url=endpoint+'/receipt?reservationId='+original.id;assert.deepEqual(check(await call('GET',url),200).receipt,receipt);
  check(await call('GET',url,secondManager),409);assert.equal(check(await call('GET',url,foreign,undefined,foreign.currentTenantId),200).receipt,null);
  const listed=check(await call('GET',ops),200).records;assert.equal(listed.some((r:any)=>r.kind==='private_class_readiness_release'),false);
  assert.equal(listed.filter((r:any)=>r.kind==='class_enrollment'&&r.status==='reserved').length,1);
  assert.equal(listed.filter((r:any)=>r.kind==='class_waitlist'&&r.status==='queued').length,1);
  assert.equal(listed.filter((r:any)=>r.kind==='class_waitlist'&&r.status==='offered').length,0);
  assert.equal(listed.filter((r:any)=>r.kind==='visit_package'||r.kind==='package_adjustment').length,0);
  // Only the existing explicit manager offer can consume the freed place.
  const offered=await patch(queued,'offered');assert.equal(offered.status,'offered');
 }finally{
  await app.close();const ids=people.map(p=>p.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
   if(moduleId){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,moduleId)));await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});
