import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {and,eq,inArray} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed Pet completed care handoff opens and acknowledges once without leaking or changing visit facts',async()=>{
  await ensureSchemaReady();
  const app=fastify();
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  const create=async()=>{const user=await createTestUser();people.push(user);return user;};
  let moduleId:string|undefined;
  try{
    const [manager,otherManager,viewer,workerAccount,otherWorker]=await Promise.all([create(),create(),create(),create(),create()]);
    const tenantId=manager.currentTenantId;
    const mod=await createTestModule('pet-service-manager');
    moduleId=mod.id;
    await db.insert(tenantModules).values([tenantId,otherManager.currentTenantId].map(tenantId=>
      ({tenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true})));
    await db.insert(tenantUsers).values([{tenantId,userId:viewer.id,role:'viewer'},
      {tenantId,userId:workerAccount.id,role:'member'},{tenantId,userId:otherWorker.id,role:'member'}]);
    await app.register(cookie);await registerIndustryOperationsRoutes(app);
    const ops='/v1/modules/pet-service-manager/industry-operations';
    const req=(method:'GET'|'POST'|'PATCH',url:string,actor=manager,payload?:Record<string,unknown>,workspace=tenantId)=>
      app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({
        userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform'})}});
    const check=(r:{statusCode:number;body:string;json():any},status:number)=>{
      assert.equal(r.statusCode,status,r.body);return r.json();
    };
    const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await req('POST',ops,manager,{kind,title,data}),201);
    const patch=async(row:any,actor:any,payload:Record<string,unknown>)=>check(await req('PATCH',ops+'/'+row.id,actor,{expectedVersion:row.version,...payload}),200);
    const household=await post('household','Synthetic home',{handoff:'PRIVATE household data'});
    const pet=await post('pet_profile','Moss',{householdId:household.id,species:'Dog',handling:'PRIVATE handling'});
    const date=new Date().toISOString().slice(0,10);
    const through=new Date(Date.now()+86400000).toISOString().slice(0,10);
    const worker=await post('worker_qualification','Assigned account',{workerId:workerAccount.id,effectiveFrom:date,validThrough:through});
    const goal=await post('training_goal','Synthetic recall',{petId:pet.id,goalLabel:'Synthetic recall',targetPercent:80,minimumTrials:5});
    const alternate=await post('training_goal','Synthetic second goal',{petId:pet.id,goalLabel:'Synthetic second goal',targetPercent:70,minimumTrials:4});
    const booked=await post('service_booking','PRIVATE appointment',{petId:pet.id,date,startTime:'09:00',duration:30,
      serviceType:'training',staff:workerAccount.name,location:'PRIVATE address',instruction:'PRIVATE notes',followUp:'',workerQualificationId:worker.id});
    const arrived=await patch(booked,workerAccount,{status:'arrived'});
    const timeline=ops+'/active-care-timeline',timelineKey={visitId:arrived.id,visitVersion:arrived.version};
    const timelineUrl=(version=arrived.version)=>timeline+'?'+new URLSearchParams({visitId:arrived.id,visitVersion:String(version)});
    check(await req('GET',timelineUrl(),otherWorker),404);
    const initial=check(await req('GET',timelineUrl(),workerAccount),200);assert.equal(initial.activityState,'not_started');assert.equal(initial.events.length,0);
    const startMilestone={...timelineKey,commandId:randomUUID(),previousId:null,milestone:'activity_started',confirmed:true};
    check(await req('POST',timeline,manager,startMilestone),404);
    check(await req('POST',timeline,workerAccount,{...startMilestone,milestone:'activity_finished'}),409);
    const active=check(await req('POST',timeline,workerAccount,startMilestone),200);assert.equal(active.activityState,'in_progress');
    assert.deepEqual(check(await req('POST',timeline,workerAccount,startMilestone),200),active);
    const next=(previousId:string,milestone:string)=>({...timelineKey,commandId:randomUUID(),previousId,milestone,confirmed:true});
    check(await req('POST',timeline,workerAccount,{...next(active.events[0].id,'water_offered'),previousId:randomUUID()}),409);
    const water=check(await req('POST',timeline,workerAccount,next(active.events[0].id,'water_offered')),200);assert.equal(water.activityState,'in_progress');
    const paused=check(await req('POST',timeline,workerAccount,next(water.events[1].id,'activity_paused')),200);assert.equal(paused.activityState,'paused');
    const resumed=check(await req('POST',timeline,workerAccount,next(paused.events[2].id,'activity_resumed')),200);assert.equal(resumed.activityState,'in_progress');
    const trial={...next(resumed.events[3].id,'training_trial_met'),goal:{goalId:goal.id,goalVersion:goal.version}};
    check(await req('POST',timeline,manager,trial),404);
    check(await req('POST',timeline,workerAccount,{...trial,goal:{goalId:goal.id,goalVersion:goal.version+1}}),409);
    const observed=check(await req('POST',timeline,workerAccount,trial),200);
    assert.deepEqual([observed.training.attempts,observed.training.successes],[1,1]);
    assert.deepEqual(check(await req('POST',timeline,workerAccount,trial),200),observed);
    const miss={...next(observed.events.at(-1).id,'training_trial_not_met'),goal:{goalId:goal.id,goalVersion:goal.version}};
    check(await req('POST',timeline,workerAccount,{...miss,goal:{goalId:alternate.id,goalVersion:alternate.version}}),409);
    const counted=check(await req('POST',timeline,workerAccount,miss),200);assert.deepEqual([counted.training.attempts,counted.training.successes],[2,1]);
    const finished=check(await req('POST',timeline,workerAccount,next(counted.events.at(-1).id,'activity_finished')),200);assert.equal(finished.activityState,'finished');
    const managerTimeline=check(await req('GET',timelineUrl()),200);assert.deepEqual(managerTimeline.events,finished.events);assert.deepEqual(managerTimeline.available,[]);assert.doesNotMatch(JSON.stringify(managerTimeline),/PRIVATE|householdId|membershipId|qualificationId|workerId/);
    const [unchangedActive]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,arrived.id));assert.equal(unchangedActive.version,arrived.version);assert.deepEqual(unchangedActive.data,arrived.data);assert.equal(unchangedActive.status,'arrived');
    const imported={trainingGoalId:goal.id,trainingTrialSourceId:finished.events.at(-1).id,trainingTrialGoalVersion:goal.version,observedAttempts:2,observedSuccesses:1,shareProgress:false};
    const completion={followUp:'PRIVATE follow-up',careWater:'needs_followup',careActivity:'adapted',careCondition:'needs_followup',shareCareChecklist:false,...imported};
    const complete=(data:Record<string,unknown>)=>req('PATCH',ops+'/'+arrived.id,workerAccount,{expectedVersion:arrived.version,status:'completed',data});
    check(await complete({...completion,trainingTrialSourceId:counted.events.at(-1).id}),409);
    check(await complete({...completion,trainingTrialGoalVersion:goal.version+1}),409);
    check(await complete({...completion,observedSuccesses:2}),409);
    const [beforeImport]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,arrived.id));assert.equal(beforeImport.status,'arrived');assert.equal(beforeImport.data.observedAttempts,undefined);
    const done=check(await complete(completion),200);
    assert.equal(done.data.trainingTrialSourceId,imported.trainingTrialSourceId);assert.equal(done.data.trainingTrialGoalVersion,goal.version);assert.equal(done.data.shareProgress,false);
    assert.deepEqual([done.data.observedAttempts,done.data.observedSuccesses],[2,1]);
    const [unchangedGoal]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,goal.id));assert.equal(unchangedGoal.status,'working');assert.equal(unchangedGoal.version,goal.version);
    const archivedTimeline=check(await req('GET',timelineUrl(done.version),workerAccount),200);assert.deepEqual(archivedTimeline.events,finished.events);assert.deepEqual(archivedTimeline.available,[]);assert.deepEqual([archivedTimeline.training.attempts,archivedTimeline.training.successes],[2,1]);
    check(await req('POST',timeline,workerAccount,{...next(finished.events.at(-1).id,'rest_break_provided'),visitVersion:done.version}),404);

    const endpoint=ops+'/completed-care-handoff',args={visitId:done.id,expectedVersion:done.version};
    const url=(version=done.version)=>endpoint+'?'+new URLSearchParams({visitId:done.id,expectedVersion:String(version)});
    assert.equal((await app.inject(url())).statusCode,401);
    check(await req('GET',url(done.version-1)),404);
    check(await req('GET',url(),otherWorker),404);
    assert.ok([403,404].includes((await req('GET',url(),viewer)).statusCode));
    check(await req('GET',url(),otherManager,undefined,otherManager.currentTenantId),404);
    const start=await req('GET',url());
    assert.equal(start.headers['cache-control'],'private, no-store');
    assert.deepEqual(check(start,200),{visitId:done.id,visitVersion:done.version,date,observation:'water_and_condition',state:'not_opened',
      handoffId:null,acknowledgedAt:null,canOpen:true,canAcknowledge:false});
    const open={...args,action:'open'};
    check(await req('POST',endpoint,workerAccount,open),404);
    check(await req('POST',endpoint,manager,{...open,notes:'user supplied'}),400);
    const opened=await Promise.all([req('POST',endpoint,manager,open),req('POST',endpoint,manager,open)]);
    assert.deepEqual(opened.map(row=>row.statusCode).sort(),[200,201]);
    const handoffId=opened[0].json().handoffId;
    assert.equal(opened[1].json().handoffId,handoffId);
    const moduleWorker=(method:'GET'|'POST',url:string,payload?:Record<string,unknown>)=>app.inject({method,url,payload,headers:{
      'x-tenant-id':tenantId,authorization:'Bearer '+signToken({userId:workerAccount.id,email:workerAccount.email,role:workerAccount.role,
        tokenVersion:workerAccount.tokenVersion,sessionType:'module',moduleId:'pet-service-manager',tenantId})}});
    const workerRead=await moduleWorker('GET',url());
    assert.equal(check(workerRead,200).canAcknowledge,true);
    assert.doesNotMatch(workerRead.body,/PRIVATE|careActivity|qualificationId|contact|followUp|workerId/);
    const follow=endpoint+'/follow-through',followArgs={...args,handoffId};
    const followUrl=follow+'?'+new URLSearchParams({visitId:done.id,expectedVersion:String(done.version),handoffId});
    check(await req('GET',followUrl,workerAccount),404);
    const acknowledge={...args,action:'acknowledge',handoffId};
    check(await req('POST',endpoint,manager,acknowledge),404);
    check(await req('POST',endpoint,otherWorker,acknowledge),404);
    check(await req('POST',endpoint,workerAccount,{...acknowledge,handoffId:booked.id}),404);
    const acks=await Promise.all([moduleWorker('POST',endpoint,acknowledge),moduleWorker('POST',endpoint,acknowledge)]);
    assert.deepEqual(acks.map(row=>row.statusCode).sort(),[200,201]);
    const at=acks[0].json().acknowledgedAt;
    assert.equal(acks[1].json().acknowledgedAt,at);
    assert.ok(acks.every(row=>row.json().visitId===done.id&&row.json().handoffId===handoffId));
    assert.equal(check(await req('GET',url()),200).state,'acknowledged');
    // An acknowledgment alone does not close the actual staff task.
    const readyToWork=check(await moduleWorker('GET',followUrl),200);
    assert.equal(readyToWork.state,'awaiting_followthrough');assert.equal(readyToWork.canRecord,true);
    assert.equal(check(await req('GET',followUrl),200).canClose,false);
    check(await req('GET',followUrl,otherWorker),404);
    check(await req('GET',followUrl,otherManager,undefined,otherManager.currentTenantId),404);
    const first={...followArgs,action:'record',commandId:randomUUID(),previousAttemptId:null,water:'performed',condition:'unable',confirmed:true};
    check(await req('POST',follow,manager,first),404);
    check(await req('POST',follow,otherWorker,first),404);
    check(await req('POST',follow,workerAccount,{...first,expectedVersion:done.version-1}),404);
    check(await req('POST',follow,workerAccount,{...first,handoffId:booked.id}),409);
    check(await req('POST',follow,workerAccount,{...first,water:'not_required'}),409);
    check(await req('POST',follow,workerAccount,{...first,notes:'Unsafe private text'}),400);
    const firstWrites=await Promise.all([moduleWorker('POST',follow,first),moduleWorker('POST',follow,first)]);
    assert.deepEqual(firstWrites.map(r=>r.statusCode).sort(),[200,201],firstWrites.map(r=>r.body).join(' / '));
    const unable=firstWrites[0].json();
    assert.equal(unable.state,'unable_open');assert.equal(unable.attempts.length,1);assert.equal(unable.canRecord,true);
    assert.equal(unable.attempts[0].commandId,first.commandId);assert.equal(unable.attempts[0].mine,true);
    assert.deepEqual(firstWrites[1].json(),unable);
    const managerUnable=check(await req('GET',followUrl),200);assert.equal(managerUnable.canClose,false);
    assert.equal(managerUnable.attempts[0].commandId,null);assert.equal(managerUnable.attempts[0].mine,false);
    const badClose={...followArgs,action:'close',commandId:randomUUID(),attemptId:unable.attempts[0].id,confirmed:true};
    check(await req('POST',follow,manager,badClose),404);
    check(await req('POST',follow,workerAccount,{...first,condition:'performed'}),409);
    const second={...first,commandId:randomUUID(),previousAttemptId:unable.attempts[0].id,condition:'performed'};
    check(await req('POST',follow,workerAccount,{...second,previousAttemptId:null}),409);
    check(await req('POST',follow,workerAccount,{...second,water:'unable'}),409);
    const performed=check(await moduleWorker('POST',follow,second),201);
    assert.equal(performed.state,'awaiting_manager');assert.equal(performed.attempts.length,2);assert.deepEqual(performed.attempts[0],unable.attempts[0]);
    assert.equal(performed.closure,null);assert.equal(performed.canRecord,false);
    assert.deepEqual(check(await moduleWorker('GET',followUrl),200),performed);
    const close={...badClose,commandId:randomUUID(),attemptId:performed.attempts[1].id};
    check(await req('POST',follow,workerAccount,close),404);
    check(await req('POST',follow,manager,badClose),409);
    const closing=await Promise.all([req('POST',follow,manager,close),req('POST',follow,manager,close)]);
    assert.deepEqual(closing.map(r=>r.statusCode).sort(),[200,201],closing.map(r=>r.body).join(' / '));
    const closed=closing[0].json();assert.equal(closed.state,'closed');assert.equal(closed.closure.commandId,close.commandId);
    assert.equal(closed.closure.mine,true);assert.deepEqual(closing[1].json(),closed);
    assert.deepEqual(check(await req('GET',followUrl),200),closed);
    const workerClosed=check(await moduleWorker('GET',followUrl),200);
    assert.equal(workerClosed.state,'closed');assert.equal(workerClosed.closure.commandId,null);assert.deepEqual(workerClosed.attempts,performed.attempts);
    check(await req('POST',follow,manager,{...close,attemptId:unable.attempts[0].id}),409);
    check(await req('POST',follow,workerAccount,{...second,commandId:randomUUID(),previousAttemptId:performed.attempts[1].id}),404);
    const history=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenantId),
      inArray(moduleWorkflowItems.itemType,['industry_v1:private_completed_care_followthrough','industry_v1:private_completed_care_followthrough_close'])));
    assert.equal(history.length,3);assert.equal(history.every(r=>r.version===1&&r.status==='recorded'),true);
    assert.deepEqual(history.filter(r=>r.createdByUserId===workerAccount.id).map(r=>r.data.commandId).sort(),[first.commandId,second.commandId].sort());
    assert.equal(history.find(r=>r.itemType.endsWith('_close'))?.createdByUserId,manager.id);
    assert.doesNotMatch(JSON.stringify(history.map(r=>r.data)),/PRIVATE|careActivity|contact|followUp/);
    await patch(worker,manager,{status:'revoked'});
    check(await req('GET',url(),workerAccount),404);
    check(await req('GET',followUrl,workerAccount),404);
    assert.equal(check(await req('GET',followUrl),200).state,'closed');
    check(await req('POST',endpoint,workerAccount,acknowledge),404);
    assert.equal(check(await req('GET',url()),200).acknowledgedAt,at);
    const records=check(await req('GET',ops,manager),200).records;
    assert.equal(records.some((row:any)=>String(row.kind).startsWith('private_completed_care')),false);
    check(await req('PATCH',ops+'/'+handoffId,manager,{expectedVersion:1,title:'Unsafe edit'}),404);
    const [unchanged]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,done.id));
    assert.equal(unchanged.version,done.version);
    assert.deepEqual(unchanged.data,done.data);
    const saved=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenantId),
      inArray(moduleWorkflowItems.itemType,['industry_v1:private_completed_care_open','industry_v1:private_completed_care_ack'])));
    assert.equal(saved.length,2);
    assert.doesNotMatch(JSON.stringify(saved.map(row=>row.data)),/PRIVATE|careActivity|contact|followUp/);
  }finally{
    await app.close();
    const ids=people.map(person=>person.currentTenantId);
    if(ids.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      if(moduleId)await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));
    }
    for(const person of people.reverse())await cleanupUser(person.id);
    if(moduleId)await cleanupModule(moduleId);
  }
});

test('signed Pet in-service operational support keeps exact worker manager acknowledgment across visit completion',async()=>{
 await ensureSchemaReady();const app=fastify(),people:Awaited<ReturnType<typeof createTestUser>>[]=[];let moduleId:string|undefined;const create=async()=>{const u=await createTestUser();people.push(u);return u;};
 try{
  const [manager,worker,other,foreign]=await Promise.all([create(),create(),create(),create()]);const t=manager.currentTenantId,mod=await createTestModule('pet-service-manager');moduleId=mod.id;
  await db.insert(tenantModules).values([{tenantId:t,moduleId,status:'enabled',source:'admin',allowAllMembers:true},{tenantId:foreign.currentTenantId,moduleId,status:'enabled',source:'admin',allowAllMembers:true}]);await db.insert(tenantUsers).values([{tenantId:t,userId:worker.id,role:'member'},{tenantId:t,userId:other.id,role:'member'}]);await app.register(cookie);await registerIndustryOperationsRoutes(app);
  const base='/v1/modules/pet-service-manager/industry-operations',path=base+'/active-care-support';const req=(method:'GET'|'POST'|'PATCH',url:string,actor=manager,payload?:Record<string,unknown>,workspace=t)=>app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform'})}}),check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await req('POST',base,manager,{kind,title,data}),201);const day=new Date().toISOString().slice(0,10),through=new Date(Date.now()+86400000).toISOString().slice(0,10);
  const h=await post('household','Synthetic household',{handoff:'PRIVATE'}),p=await post('pet_profile','Moss',{householdId:h.id,species:'Dog',handling:'PRIVATE'}),q=await post('worker_qualification','Worker',{workerId:worker.id,effectiveFrom:day,validThrough:through});
  const booked=await post('service_booking','PRIVATE appointment',{petId:p.id,date:day,startTime:'09:00',duration:30,staff:worker.name,location:'PRIVATE',instruction:'PRIVATE',followUp:'',workerQualificationId:q.id});const arrived=check(await req('PATCH',base+'/'+booked.id,worker,{expectedVersion:booked.version,status:'arrived'}),200);
  const pin={visitId:arrived.id,visitVersion:arrived.version},query=(v:number)=>'?'+new URLSearchParams({visitId:arrived.id,visitVersion:String(v)});
  check(await req('GET',path+query(arrived.version),other),404);check(await req('GET',path+query(arrived.version),foreign,undefined,foreign.currentTenantId),404);
  const initial=check(await req('GET',path+query(arrived.version),worker),200);assert.equal(initial.canRequest,true);assert.deepEqual(initial.requests,[]);
  const cmd={...pin,commandId:randomUUID(),action:'request',reason:'equipment_unavailable',confirmed:true};check(await req('POST',path,manager,cmd),409);check(await req('POST',path,other,cmd),404);
  const requests=await Promise.all([req('POST',path,worker,cmd),req('POST',path,worker,cmd)]);const first=check(requests[0],200);assert.deepEqual(check(requests[1],200),first);assert.equal(first.requests.length,1);assert.equal(first.canRequest,false);
  check(await req('POST',path,worker,{...cmd,commandId:randomUUID()}),409);const id=first.requests[0].id;
  const review=check(await req('GET',path+query(arrived.version)),200);assert.equal(review.canRespond,true);assert.doesNotMatch(JSON.stringify(review),/PRIVATE|workerId|membershipId|qualificationId|householdId/);
  const response={...pin,commandId:randomUUID(),action:'respond',requestId:id,outcome:'operational_support_arranged',confirmed:true};check(await req('POST',path,worker,response),409);const resolved=check(await req('POST',path,manager,response),200);assert.deepEqual(check(await req('POST',path,manager,response),200),resolved);assert.equal(resolved.requests[0].response.outcome,response.outcome);
  const [unchanged]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,arrived.id));assert.equal(unchanged.version,arrived.version);assert.deepEqual(unchanged.data,arrived.data);assert.equal(unchanged.status,'arrived');
  const done=check(await req('PATCH',base+'/'+arrived.id,worker,{expectedVersion:arrived.version,status:'completed',data:{followUp:'No further operational action'}}),200);const current=check(await req('GET',path+query(done.version),worker),200);assert.equal(current.canAcknowledge,true);assert.equal(current.canRequest,false);
  const ack={visitId:done.id,visitVersion:done.version,action:'acknowledge',commandId:randomUUID(),requestId:id,responseId:resolved.requests[0].response.id,confirmed:true};check(await req('POST',path,manager,ack),409);const acknowledged=check(await req('POST',path,worker,ack),200);assert.deepEqual(check(await req('POST',path,worker,ack),200),acknowledged);assert.ok(acknowledged.requests[0].acknowledgment);check(await req('POST',path,worker,{...cmd,commandId:randomUUID(),visitVersion:done.version}),409);
  assert.equal(acknowledged.canRecordResult,true);
  const observed={visitId:done.id,visitVersion:done.version,action:'record_result',commandId:randomUUID(),requestId:id,ackId:acknowledged.requests[0].acknowledgment.id,result:'still_unresolved',confirmed:true};
  check(await req('POST',path,manager,observed),409);check(await req('POST',path,other,observed),404);
  check(await req('POST',path,worker,{...observed,ackId:randomUUID()}),409);
  const observedRace=await Promise.all([req('POST',path,worker,observed),req('POST',path,worker,observed)]),recorded=check(observedRace[0],200);assert.deepEqual(check(observedRace[1],200),recorded);
  assert.equal(recorded.requests[0].result.result,'still_unresolved');assert.equal(recorded.canRecordResult,false);
  check(await req('POST',path,worker,{...observed,result:'operational_issue_resolved'}),409);
  const disposition={...observed,commandId:randomUUID(),action:'review_result',resultId:recorded.requests[0].result.id,decision:'followup_required'};
  const {ackId:_ackId,result:_result,...reviewCommand}=disposition;void _ackId;void _result;
  check(await req('POST',path,worker,reviewCommand),409);
  check(await req('POST',path,manager,{...reviewCommand,decision:'record_reviewed'}),409);
  const resolvedReview=check(await req('POST',path,manager,reviewCommand),200);
  assert.equal(resolvedReview.requests[0].resultReview.decision,'followup_required');assert.equal(resolvedReview.canReviewResult,false);
  assert.deepEqual(check(await req('POST',path,manager,reviewCommand),200),resolvedReview);
  check(await req('POST',path,manager,{...reviewCommand,decision:'record_reviewed'}),409);
  assert.equal(check(await req('GET',base,worker),200).records.some((r:any)=>String(r.kind).startsWith('private_in_service_support')),false);const [same]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,done.id));assert.deepEqual(same.data,done.data);assert.equal(same.version,done.version);
 }finally{await app.close();const ids=people.map(p=>p.currentTenantId);if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));if(moduleId)await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));}for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);}
});
