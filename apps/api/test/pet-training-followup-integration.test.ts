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

test('signed current Pet goal progress becomes a reviewed next training plan and exact assigned-worker acknowledgment',async()=>{
 await ensureSchemaReady();const app=fastify(),people:Awaited<ReturnType<typeof createTestUser>>[]=[];
 const create=async()=>{const u=await createTestUser();people.push(u);return u;};let moduleId:string|undefined;
 try{
  const manager=await create(),worker=await create(),other=await create(),viewer=await create(),foreign=await create();
  const tenant=manager.currentTenantId,mod=await createTestModule('pet-service-manager');moduleId=mod.id;
  await db.insert(tenantModules).values([{tenantId:tenant,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:false},{tenantId:foreign.currentTenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true}]);
  await db.insert(tenantUsers).values([{tenantId:tenant,userId:worker.id,role:'member'},{tenantId:tenant,userId:other.id,role:'member'},{tenantId:tenant,userId:viewer.id,role:'viewer'}]);
  await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:manager.id,moduleId:mod.id,accessLevel:'manager'},{tenantId:tenant,userId:worker.id,moduleId:mod.id,accessLevel:'user'},
   {tenantId:tenant,userId:other.id,moduleId:mod.id,accessLevel:'user'},{tenantId:tenant,userId:viewer.id,moduleId:mod.id,accessLevel:'none'}]);
  await app.register(cookie);await registerIndustryOperationsRoutes(app);
  const ops='/v1/modules/pet-service-manager/industry-operations',endpoint=ops+'/training-followup';
  const call=(method:'GET'|'POST'|'PATCH',url:string,a=manager,payload?:Record<string,unknown>,workspace=tenant)=>
   app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({userId:a.id,email:a.email,role:a.role,tokenVersion:a.tokenVersion,sessionType:'platform'})}});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await call('POST',ops,manager,{kind,title,data}),201);
  const patch=async(row:any,status:string,data?:Record<string,unknown>,a=manager)=>check(await call('PATCH',ops+'/'+row.id,a,{expectedVersion:row.version,status,...(data?{data}:{})}),200);
  const day=new Date().toISOString().slice(0,10),nextDay=new Date(Date.now()+86400000).toISOString().slice(0,10);
  const house=await post('household','Synthetic home',{handoff:'PRIVATE household note'}),pet=await post('pet_profile','Moss',{householdId:house.id,species:'Dog',handling:'PRIVATE handling'});
  const qual=await post('worker_qualification','Assigned worker',{workerId:worker.id,effectiveFrom:day,validThrough:nextDay});
  const goal=await post('training_goal','Door recall',{petId:pet.id,goalLabel:'Door recall',targetPercent:80,minimumTrials:5});
  const practice=await post('homework_edition','Approved practice',{topic:'door-recall',label:'Recall',revision:1,instructions:'Short calm recalls',video:''});
  const book=(date:string,startTime:string)=>post('service_booking','Synthetic training',{petId:pet.id,date,startTime,duration:30,staff:worker.name,location:'PRIVATE address',instruction:'PRIVATE operational instruction',followUp:'',workerQualificationId:qual.id,serviceType:'training'});
  const previous=await book(day,'09:00'),arrived=await patch(previous,'arrived',undefined,worker);
  const done=await patch(arrived,'completed',{...arrived.data,followUp:'PRIVATE follow-up',careOutcome:'as_planned',ownerSummary:'PRIVATE owner report',trainingGoalId:goal.id,observedAttempts:5,observedSuccesses:4,shareProgress:false},worker);
  const next=await book(nextDay,'10:00'),key={visitId:next.id,visitVersion:next.version},url=endpoint+'?'+new URLSearchParams({visitId:next.id,visitVersion:String(next.version)});
  const source={...key,goalId:goal.id,goalVersion:goal.version,action:'refine_practice',homeworkId:practice.id,homeworkVersion:practice.version};
  check(await call('GET',url,other),404);assert.ok([403,404].includes((await call('GET',url,viewer)).statusCode));check(await call('GET',url,foreign,undefined,foreign.currentTenantId),404);
  assert.equal(check(await call('GET',url,worker),200).state,'none');
  check(await call('POST',endpoint+'/preview',worker,source),404);
  const p=check(await call('POST',endpoint+'/preview',manager,source),200);
  assert.deepEqual([p.content.successes,p.content.attempts,p.content.measurements.length,p.content.homework.edition],[4,5,1,1]);
  assert.equal(p.content.measurements[0].id,done.id);assert.doesNotMatch(JSON.stringify(p),/PRIVATE/);
  const cmd={...source,requestId:randomUUID(),reviewDigest:p.reviewDigest,confirmed:true};
  check(await call('POST',endpoint+'/record',manager,{...cmd,reviewDigest:'0'.repeat(64)}),409);
  const recorded=check(await call('POST',endpoint+'/record',manager,cmd),201);
  assert.equal(check(await call('POST',endpoint+'/record',manager,cmd),200).planId,recorded.planId);
  check(await call('POST',endpoint+'/record',manager,{...cmd,action:'repeat_goal'}),409);
  const read=check(await call('GET',url,worker),200);assert.equal(read.planId,recorded.planId);assert.equal(read.canAcknowledge,true);assert.doesNotMatch(JSON.stringify(read),/PRIVATE/);
  const ack={...key,planId:read.planId,reviewDigest:read.reviewDigest,confirmed:true};
  check(await call('POST',endpoint+'/acknowledge',manager,ack),404);check(await call('POST',endpoint+'/acknowledge',other,ack),404);
  const both=await Promise.all([call('POST',endpoint+'/acknowledge',worker,ack),call('POST',endpoint+'/acknowledge',worker,ack)]);
  assert.deepEqual(both.map(r=>r.statusCode).sort(),[200,201]);assert.deepEqual(both[0].json(),both[1].json());assert.ok(both[0].json().acknowledgedAt);
  const second=await post('homework_edition','Approved revised practice',{topic:'door-recall',label:'Recall revised',revision:2,instructions:'Shorter calm recalls',video:''});
  check(await call('GET',url,worker),409);check(await call('POST',endpoint+'/acknowledge',worker,ack),409);
  const receipt=check(await call('GET',endpoint+'/receipt?requestId='+cmd.requestId),200);assert.equal(receipt.content.homework.edition,1);
  check(await call('GET',endpoint+'/receipt?requestId='+cmd.requestId,worker),404);
  const newer={...source,homeworkId:second.id,homeworkVersion:second.version},p2=check(await call('POST',endpoint+'/preview',manager,newer),200);
  assert.equal(p2.revision,2);const r2=check(await call('POST',endpoint+'/record',manager,{...newer,requestId:randomUUID(),reviewDigest:p2.reviewDigest,confirmed:true}),201);
  assert.equal(check(await call('GET',url,worker),200).planId,r2.planId);assert.equal(check(await call('GET',url,worker),200).acknowledgedAt,null);
  check(await call('POST',endpoint+'/acknowledge',worker,ack),404);
  const current2=check(await call('GET',url,worker),200),returnCmd={...key,planId:current2.planId,reviewDigest:current2.reviewDigest,reason:'goal_needs_clarification',confirmed:true};
  const stalePreview=check(await call('POST',endpoint+'/preview',manager,newer),200);
  check(await call('POST',endpoint+'/return',other,returnCmd),404);
  const returned=check(await call('POST',endpoint+'/return',worker,returnCmd),201);
  assert.equal(returned.returned.reason,'goal_needs_clarification');assert.equal(returned.canAcknowledge,false);assert.equal(returned.acknowledgedAt,null);
  assert.deepEqual(check(await call('POST',endpoint+'/return',worker,returnCmd),200),returned);
  check(await call('POST',endpoint+'/return',worker,{...returnCmd,reason:'assignment_needs_review'}),409);
  check(await call('POST',endpoint+'/acknowledge',worker,{...key,planId:current2.planId,reviewDigest:current2.reviewDigest,confirmed:true}),404);
  assert.equal(check(await call('GET',url,manager),200).returned.reason,'goal_needs_clarification');
  check(await call('POST',endpoint+'/record',manager,{...newer,requestId:randomUUID(),reviewDigest:stalePreview.reviewDigest,confirmed:true}),409);
  const p3=check(await call('POST',endpoint+'/preview',manager,{...newer,action:'repeat_goal'}),200);assert.equal(p3.priorResponse,'goal_needs_clarification');
  const r3=check(await call('POST',endpoint+'/record',manager,{...newer,action:'repeat_goal',requestId:randomUUID(),reviewDigest:p3.reviewDigest,confirmed:true}),201);
  const current3=check(await call('GET',url,worker),200);assert.equal(current3.planId,r3.planId);assert.equal(current3.returned,null);assert.equal(current3.canAcknowledge,true);
  check(await call('POST',endpoint+'/return',worker,returnCmd),404);
  const [unchanged]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,next.id));assert.equal(unchanged.version,next.version);assert.deepEqual(unchanged.data,next.data);
  const ordinary=check(await call('GET',ops),200).records;assert.equal(ordinary.some((r:any)=>r.kind.startsWith('private_training_followup')),false);assert.equal(ordinary.find((r:any)=>r.id===goal.id).status,'working');
  await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,worker.id)));await db.insert(tenantUsers).values({tenantId:tenant,userId:worker.id,role:'member'});
  check(await call('GET',url,worker),409);
 }finally{
  await app.close();const ids=people.map(p=>p.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
   if(moduleId){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,moduleId)));await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});
