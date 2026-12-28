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

test('signed acknowledged training plan reconciles only actual completed measurements and independent result review',async()=>{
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
  const next=await book(day,'10:00'),key={visitId:next.id,visitVersion:next.version},url=endpoint+'?'+new URLSearchParams({visitId:next.id,visitVersion:String(next.version)});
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

  const arrivedNext=await patch(next,'arrived',undefined,worker);
  const completedNext=await patch(arrivedNext,'completed',{...arrivedNext.data,followUp:'PRIVATE follow-up',careOutcome:'as_planned',ownerSummary:'PRIVATE owner report',trainingGoalId:goal.id,observedAttempts:6,observedSuccesses:3,shareProgress:false},worker);
  const outcome=endpoint+'/outcome',pin={visitId:completedNext.id,visitVersion:completedNext.version},outcomeUrl=outcome+'?'+new URLSearchParams({visitId:pin.visitId,visitVersion:String(pin.visitVersion)});
  const before=check(await call('GET',outcomeUrl,worker),200);assert.equal(before.state,'awaiting_worker');assert.deepEqual(before.measurement,{attempts:6,successes:3});
  assert.deepEqual([before.previousSuccesses,before.previousAttempts],[4,5]);assert.doesNotMatch(JSON.stringify(before),/PRIVATE|householdId|workerId/);
  check(await call('GET',outcomeUrl,other),404);check(await call('GET',outcomeUrl,foreign,undefined,foreign.currentTenantId),404);
  const action={...pin,action:'record',planId:before.planId,sourceDigest:before.sourceDigest,outcome:'measured_planned_goal',confirmed:true};
  check(await call('POST',outcome,manager,action),404);check(await call('POST',outcome,worker,{...action,outcome:'adapted_session'}),404);
  check(await call('POST',outcome,worker,{...action,sourceDigest:'0'.repeat(64)}),409);
  const results=await Promise.all([call('POST',outcome,worker,action),call('POST',outcome,worker,action)]);
  assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,201]);assert.deepEqual(results[0].json(),results[1].json());
  const result=results[0].json();assert.equal(result.state,'awaiting_manager');assert.equal(result.canRecord,false);
  const review={...pin,action:'review',planId:before.planId,resultId:result.result.id,sourceDigest:before.sourceDigest,decision:'followup_required',confirmed:true};
  check(await call('POST',outcome,worker,review),404);check(await call('POST',outcome,other,review),404);
  const reviewed=check(await call('POST',outcome,manager,review),201);assert.equal(reviewed.state,'reviewed');assert.equal(reviewed.review.decision,'followup_required');
  assert.deepEqual(check(await call('POST',outcome,manager,review),200),reviewed);assert.equal(check(await call('GET',outcomeUrl,worker),200).review.decision,'followup_required');
  const workerReturned=check(await call('GET',outcomeUrl,worker),200);assert.equal(workerReturned.canCorrect,true);
  const correction={...pin,action:'correct',planId:before.planId,resultId:result.result.id,reviewId:reviewed.review.id,sourceDigest:before.sourceDigest,
   correctedOutcome:'measured_planned_goal',reason:'practice_adjustment_needed',nextAction:'adapt_practice',confirmed:true};
  check(await call('POST',outcome,manager,correction),404);
  check(await call('POST',outcome,worker,{...correction,correctedOutcome:'adapted_session',reason:'correct_nonmeasurement_disposition'}),404);
  const amended=check(await call('POST',outcome,worker,correction),201);assert.equal(amended.correction.nextAction,'adapt_practice');assert.deepEqual(amended.result,result.result);assert.deepEqual(amended.review,reviewed.review);
  assert.deepEqual(check(await call('POST',outcome,worker,correction),200),amended);
  const rereview={...pin,action:'rereview',planId:before.planId,resultId:result.result.id,reviewId:reviewed.review.id,correctionId:amended.correction.id,sourceDigest:before.sourceDigest,decision:'record_reviewed',confirmed:true};
  check(await call('POST',outcome,worker,rereview),404);check(await call('POST',outcome,manager,{...rereview,correctionId:result.result.id}),404);
  const final=check(await call('POST',outcome,manager,rereview),201);assert.equal(final.finalReview.decision,'record_reviewed');assert.deepEqual(final.correction,amended.correction);
  assert.deepEqual(check(await call('POST',outcome,manager,rereview),200),final);
  const [same]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,completedNext.id));assert.equal(same.version,completedNext.version);assert.deepEqual(same.data,completedNext.data);
  const ordinary=check(await call('GET',ops),200).records;assert.equal(ordinary.find((r:any)=>r.id===goal.id).status,'working');assert.equal(ordinary.some((r:any)=>r.kind.startsWith('private_training_followup')),false);
  // A later completed session without matching native measurement cannot claim measured training.
  const third=await book(day,'11:00'),thirdKey={visitId:third.id,visitVersion:third.version},thirdSource={...source,...thirdKey};
  const thirdPreview=check(await call('POST',endpoint+'/preview',manager,thirdSource),200);
  const thirdPlan=check(await call('POST',endpoint+'/record',manager,{...thirdSource,requestId:randomUUID(),reviewDigest:thirdPreview.reviewDigest,confirmed:true}),201);
  check(await call('POST',endpoint+'/acknowledge',worker,{...thirdKey,planId:thirdPlan.planId,reviewDigest:thirdPreview.reviewDigest,confirmed:true}),201);
  const thirdArrived=await patch(third,'arrived',undefined,worker),thirdDone=await patch(thirdArrived,'completed',{...thirdArrived.data,followUp:'PRIVATE adaptation'},worker);
  const tkey={visitId:thirdDone.id,visitVersion:thirdDone.version},tv=check(await call('GET',outcome+'?'+new URLSearchParams({visitId:tkey.visitId,visitVersion:String(tkey.visitVersion)}),worker),200);
  assert.equal(tv.measurement,null);
  const taction={...tkey,action:'record',planId:tv.planId,sourceDigest:tv.sourceDigest,confirmed:true};
  check(await call('POST',outcome,worker,{...taction,outcome:'measured_planned_goal'}),404);
  const tresult=check(await call('POST',outcome,worker,{...taction,outcome:'adapted_session'}),201);
  assert.equal(tresult.result.outcome,'adapted_session');
  const tr=check(await call('POST',outcome,manager,{...tkey,action:'review',planId:tv.planId,resultId:tresult.result.id,sourceDigest:tv.sourceDigest,decision:'followup_required',confirmed:true}),201);
  const tc={...tkey,action:'correct',planId:tv.planId,resultId:tresult.result.id,reviewId:tr.review.id,sourceDigest:tv.sourceDigest,correctedOutcome:'not_performed',reason:'correct_nonmeasurement_disposition',nextAction:'repeat_same_goal',confirmed:true};
  check(await call('POST',outcome,worker,{...tc,reason:'clarify_observation'}),404);
  const corrected=check(await call('POST',outcome,worker,tc),201);assert.equal(corrected.result.outcome,'adapted_session');assert.equal(corrected.correction.correctedOutcome,'not_performed');assert.equal(corrected.measurement,null);
 }finally{
  await app.close();const ids=people.map(p=>p.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
   if(moduleId){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,moduleId)));await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});
