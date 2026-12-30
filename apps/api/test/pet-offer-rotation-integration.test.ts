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

test('signed atomic elapsed offer rotation preserves FIFO, capacity and exact receipt',async()=>{
 await ensureSchemaReady();const app=fastify(),people:Awaited<ReturnType<typeof createTestUser>>[]=[];
 const create=async()=>{const u=await createTestUser();people.push(u);return u;};let moduleId:string|undefined;
 try{
  const manager=await create(),secondManager=await create(),worker=await create(),foreign=await create();
  const tenant=manager.currentTenantId,mod=await createTestModule('pet-service-manager');moduleId=mod.id;
  await db.insert(tenantModules).values([{tenantId:tenant,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:false},{tenantId:foreign.currentTenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true}]);
  await db.insert(tenantUsers).values([{tenantId:tenant,userId:secondManager.id,role:'member'},{tenantId:tenant,userId:worker.id,role:'member'}]);
  await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:manager.id,moduleId:mod.id,accessLevel:'manager'},{tenantId:tenant,userId:secondManager.id,moduleId:mod.id,accessLevel:'manager'},{tenantId:tenant,userId:worker.id,moduleId:mod.id,accessLevel:'user'}]);
  await app.register(cookie);await registerIndustryOperationsRoutes(app);
  const ops='/v1/modules/pet-service-manager/industry-operations',endpoint=ops+'/offer-rotation';
  const call=(method:'GET'|'POST'|'PATCH',url:string,a=manager,payload?:Record<string,unknown>,workspace=tenant)=>app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({userId:a.id,email:a.email,role:a.role,tokenVersion:a.tokenVersion,sessionType:'platform'})}});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await call('POST',ops,manager,{kind,title,data}),201);
  const patch=async(row:any,status:string)=>check(await call('PATCH',ops+'/'+row.id,manager,{expectedVersion:row.version,status}),200);
  const date=(days:number)=>new Date(Date.now()+days*86400000).toISOString().slice(0,10);

  const house=await post('household','Test home',{handoff:'PRIVATE household details'});
  const makePet=(title:string)=>post('pet_profile',title,{householdId:house.id,species:'Dog',handling:'PRIVATE handling'});
  const pet=await makePet('Moss'),other=await makePet('Fern'),third=await makePet('Oak'),fourth=await makePet('Willow');
  const makeClass=(days:number,capacity=2,prerequisiteId?:string,label='Recall class')=>post('group_class',label,{classLabel:label,date:date(days),startTime:'10:00',duration:30,capacity,...(prerequisiteId?{prerequisiteId}:{})});
  const queue=(session:any,p:any)=>post('class_waitlist','Waitlist entry',{classId:session.id,petId:p.id});

  const session=await makeClass(5,1),original=await patch(await queue(session,pet),'offered'),first=await queue(session,other),next=await queue(session,third);
  const p={classId:session.id,classVersion:session.version},current=async(id:string)=>(await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,id)))[0];
  check(await call('POST',endpoint+'/preview',manager,p),409); // Live offer must never rotate.
  const expiredAt=new Date(Date.now()-60_000).toISOString();
  await db.update(moduleWorkflowItems).set({data:{...original.data,offerExpiresAt:expiredAt}}).where(eq(moduleWorkflowItems.id,original.id));
  check(await call('POST',endpoint+'/preview',worker,p),404);
  check(await call('POST',endpoint+'/preview',foreign,p,foreign.currentTenantId),404);
  const read=async()=>check(await call('POST',endpoint+'/preview',manager,p),200);
  const initial=await read();assert.equal(initial.next.entryId,first.id);assert.equal(initial.expired[0].entryId,original.id);assert.doesNotMatch(JSON.stringify(initial),/PRIVATE/);
  const stale={...p,commandId:randomUUID(),reviewDigest:initial.reviewDigest,confirmed:true};const later=await queue(session,fourth);
  check(await call('POST',endpoint,manager,stale),409);assert.equal((await current(original.id)).status,'offered');assert.equal((await current(first.id)).status,'queued');
  const fresh=await read(),cmd={...stale,commandId:randomUUID(),reviewDigest:fresh.reviewDigest};
  check(await call('POST',endpoint,secondManager,cmd),409);
  const both=await Promise.all([call('POST',endpoint,manager,cmd),call('POST',endpoint,manager,cmd)]),r=check(both[0],200);
  assert.deepEqual(check(both[1],200),r);
  assert.equal(r.receipt.offered.entryId,first.id);assert.equal((await current(original.id)).status,'expired');assert.equal((await current(first.id)).status,'offered');
  assert.equal((await current(first.id)).data.offerExpiresAt,r.receipt.offered.deadline);assert.equal((await current(next.id)).status,'queued');assert.equal((await current(later.id)).status,'queued');
  assert.deepEqual(check(await call('GET',endpoint+'/receipt?commandId='+cmd.commandId),200),r);
  check(await call('POST',endpoint+'/preview',manager,p),409);check(await call('PATCH',ops+'/'+next.id,manager,{expectedVersion:next.version,status:'offered'}),409);
  const listed=check(await call('GET',ops),200).records;assert.equal(listed.filter((x:any)=>x.kind==='class_enrollment').length,0);assert.equal(listed.filter((x:any)=>x.kind==='private_class_offer_rotation').length,0);
 }finally{
  await app.close();const ids=people.map(p=>p.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
   if(moduleId){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,moduleId)));await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});
