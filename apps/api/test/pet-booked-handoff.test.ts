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

test('signed Pet booked handoff acknowledges once without leaking or changing visit facts',async()=>{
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
    const booked=await post('service_booking','PRIVATE appointment',{petId:pet.id,date,startTime:'09:00',duration:30,
      staff:workerAccount.name,location:'PRIVATE address',instruction:'PRIVATE notes',followUp:'',workerQualificationId:worker.id});
    const endpoint=ops+'/booked-handoff';
    const url=(row=booked)=>endpoint+'?'+new URLSearchParams({visitId:row.id,expectedVersion:String(row.version)});
    const ack=(row=booked,actor=workerAccount)=>req('POST',endpoint,actor,{visitId:row.id,expectedVersion:row.version,reviewed:true});
    assert.equal((await app.inject(url())).statusCode,401);
    check(await req('GET',url(),otherWorker),404);
    assert.ok([403,404].includes((await req('GET',url(),viewer)).statusCode));
    check(await req('GET',url(),otherManager,undefined,otherManager.currentTenantId),404);
    assert.equal(check(await req('GET',url()),200).canAcknowledge,false);
    assert.equal(check(await req('GET',url(),workerAccount),200).canAcknowledge,true);
    check(await ack(booked,manager),404);
    check(await ack(booked,otherWorker),404);
    check(await req('POST',endpoint,workerAccount,{visitId:booked.id,expectedVersion:booked.version,reviewed:false}),400);
    const result=await Promise.all([ack(),ack()]);
    assert.deepEqual(result.map(res=>res.statusCode).sort(),[200,201]);
    assert.deepEqual(result[0].json(),result[1].json());
    assert.equal(result[0].headers['cache-control'],'private, no-store');
    assert.doesNotMatch(result[0].body,/PRIVATE|workerId|qualification|digest|household|contact|address/);
    assert.equal(check(await req('GET',url()),200).state,'acknowledged');
    const [unchanged]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,booked.id));
    assert.equal(unchanged.version,booked.version);
    assert.deepEqual(unchanged.data,booked.data);
    const moved=await patch(booked,manager,{data:{startTime:'09:45'}});
    check(await req('GET',url()),404);
    check(await ack(),404);
    assert.equal(check(await req('GET',url(moved)),200).state,'not_acknowledged');
    const backup=await post('worker_qualification','Backup assigned account',{workerId:otherWorker.id,effectiveFrom:date,validThrough:through});
    const reassigned=await patch(moved,manager,{data:{workerQualificationId:backup.id,staff:otherWorker.name}});
    check(await ack(reassigned,workerAccount),404);
    check(await ack(reassigned,otherWorker),201);
    const closed=await patch(reassigned,manager,{status:'cancelled'});
    check(await req('GET',url(closed)),404);
    check(await ack(closed,otherWorker),404);
    const saved=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenantId),
      eq(moduleWorkflowItems.itemType,'industry_v1:private_booked_handoff_ack')));
    assert.equal(saved.length,2);
    assert.doesNotMatch(JSON.stringify(saved.map(row=>row.data)),/PRIVATE|instruction|contact|address|notes/);
    const daily=[];
    for(const time of ['10:30','11:30'])daily.push(await post('service_booking','PRIVATE daily appointment',{petId:pet.id,date,startTime:time,duration:30,staff:workerAccount.name,location:'PRIVATE location',instruction:'PRIVATE daily handoff '+time,followUp:'',workerQualificationId:worker.id}));
    const dayCommand={date,selection:daily.map(row=>({visitId:row.id,expectedVersion:row.version})),reviewed:false},dayEndpoint=endpoint+'/day';
    check(await req('POST',dayEndpoint,manager,dayCommand),404);check(await req('POST',dayEndpoint,otherWorker,dayCommand),404);
    const dailyPreview=check(await req('POST',dayEndpoint,workerAccount,dayCommand),200);assert.equal(dailyPreview.entries.length,2);assert.ok(dailyPreview.entries.every((entry:any)=>entry.canAcknowledge===true));
    check(await req('POST',dayEndpoint,workerAccount,{...dayCommand,reviewed:true,selection:[dayCommand.selection[0],{...dayCommand.selection[1],expectedVersion:9}]}),404);
    assert.equal(check(await req('GET',url(daily[0]),workerAccount),200).state,'not_acknowledged');
    const done=check(await req('POST',dayEndpoint,workerAccount,{...dayCommand,reviewed:true}),201);assert.ok(done.entries.every((entry:any)=>entry.state==='acknowledged'));assert.doesNotMatch(JSON.stringify(done),/PRIVATE|workerId|qualification|digest|household|contact|address/);
    assert.deepEqual(check(await req('POST',dayEndpoint,workerAccount,{...dayCommand,reviewed:true}),200),done);
    assert.equal(check(await req('GET',url(daily[1]),manager),200).state,'acknowledged');
    for(const original of daily){const [current]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,original.id));assert.equal(current.version,original.version);assert.deepEqual(current.data,original.data);}
    // Actual field worker access blocker cannot silently become a check-in.
    const fieldVisit=daily[1],arrival=ops+'/arrival-exception',arrKey={visitId:fieldVisit.id,visitVersion:fieldVisit.version};
    const arrUrl=arrival+'?'+new URLSearchParams({visitId:fieldVisit.id,visitVersion:String(fieldVisit.version)});
    const report={...arrKey,action:'report',reason:'unable_to_access',confirmed:true};
    check(await req('GET',arrUrl,otherWorker),404);check(await req('POST',arrival,manager,report),404);
    const reported=check(await req('POST',arrival,workerAccount,report),200);assert.equal(reported.issue.reason,'unable_to_access');
    assert.deepEqual(check(await req('POST',arrival,workerAccount,report),200),reported);
    assert.doesNotMatch(JSON.stringify(reported),/PRIVATE|householdId|workerId|membershipId|qualificationId/);
    const checkin=()=>req('PATCH',ops+'/'+fieldVisit.id,workerAccount,{expectedVersion:fieldVisit.version,status:'arrived'});
    assert.match(check(await checkin(),409).error,/pre-service exception/i);
    const review={...arrKey,action:'review',issueId:reported.issue.id,decision:'retry_when_ready',confirmed:true};
    check(await req('POST',arrival,workerAccount,review),404);
    const reviewed=check(await req('POST',arrival,manager,review),200);assert.equal(reviewed.review.decision,'retry_when_ready');
    check(await checkin(),409);
    const resolve={...arrKey,action:'resolve',issueId:reported.issue.id,reviewId:reviewed.review.id,confirmed:true};
    check(await req('POST',arrival,otherWorker,resolve),404);check(await req('POST',arrival,manager,resolve),404);
    const resolved=check(await req('POST',arrival,workerAccount,resolve),200);assert.ok(resolved.resolution.id);
    assert.deepEqual(check(await req('POST',arrival,workerAccount,resolve),200),resolved);
    const reopen={...arrKey,action:'reopen',previousIssueId:reported.issue.id,previousResolutionId:resolved.resolution.id,reason:'service_area_not_ready',confirmed:true};
    check(await req('POST',arrival,otherWorker,reopen),404);check(await req('POST',arrival,manager,reopen),404);
    const repeated=check(await req('POST',arrival,workerAccount,reopen),200);assert.equal(repeated.cycleCount,2);assert.notEqual(repeated.issue.id,reported.issue.id);assert.equal(repeated.issue.previousResolutionId,resolved.resolution.id);assert.equal(repeated.review,null);assert.equal(repeated.resolution,null);
    assert.deepEqual(check(await req('POST',arrival,workerAccount,reopen),200),repeated);
    check(await req('POST',arrival,workerAccount,{...reopen,reason:'assignment_clarification'}),409);
    check(await req('POST',arrival,workerAccount,resolve),404);check(await req('POST',arrival,manager,review),404);assert.match(check(await checkin(),409).error,/pre-service exception/i);
    const reviewedAgain=check(await req('POST',arrival,manager,{...review,issueId:repeated.issue.id}),200);
    check(await checkin(),409);
    const resolvedAgain=check(await req('POST',arrival,workerAccount,{...resolve,issueId:repeated.issue.id,reviewId:reviewedAgain.review.id}),200);
    assert.equal(resolvedAgain.cycleCount,2);assert.ok(resolvedAgain.resolution.id);assert.notEqual(resolvedAgain.resolution.id,resolved.resolution.id);
    const [beforeCheckin]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,fieldVisit.id));assert.equal(beforeCheckin.version,fieldVisit.version);assert.deepEqual(beforeCheckin.data,fieldVisit.data);
    const arrived=check(await checkin(),200);assert.equal(arrived.status,'arrived');assert.equal(arrived.version,fieldVisit.version+1);
    check(await req('POST',arrival,workerAccount,report),404);
    const blocked=await post('service_booking','Synthetic blocked walking appointment',{petId:pet.id,date,startTime:'13:00',duration:30,serviceType:'walking',staff:workerAccount.name,location:'Synthetic service area',instruction:'',followUp:'',workerQualificationId:worker.id});
    const blockedKey={visitId:blocked.id,visitVersion:blocked.version},blockedReport=check(await req('POST',arrival,workerAccount,{...blockedKey,action:'report',reason:'service_area_not_ready',confirmed:true}),200);
    const cancelPath=ops+'/arrival-cancellation',attempt={...blockedKey,issueId:blockedReport.issue.id,reviewId:randomUUID(),commandId:randomUUID(),confirmed:true};
    check(await req('POST',cancelPath,manager,attempt),409);
    const blockedReviewed=check(await req('POST',arrival,manager,{...blockedKey,action:'review',issueId:blockedReport.issue.id,decision:'review_scheduling',confirmed:true}),200);
    const cancellation={...attempt,reviewId:blockedReviewed.review.id};check(await req('POST',cancelPath,workerAccount,cancellation),404);
    const receipt=check(await req('POST',cancelPath,manager,cancellation),200).receipt;assert.equal(receipt.cancelledVersion,blocked.version+1);assert.deepEqual(check(await req('POST',cancelPath,manager,cancellation),200).receipt,receipt);assert.deepEqual(check(await req('GET',cancelPath+'/receipt?commandId='+cancellation.commandId,manager),200).receipt,receipt);
    check(await req('POST',cancelPath,manager,{...cancellation,reviewId:randomUUID()}),409);
    const [cancelledBlocked]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,blocked.id));assert.equal(cancelledBlocked.status,'cancelled');assert.deepEqual(cancelledBlocked.data,blocked.data);assert.equal(cancelledBlocked.version,blocked.version+1);
    check(await req('PATCH',ops+'/'+blocked.id,workerAccount,{expectedVersion:blocked.version,status:'arrived'}),409);
    const listed=check(await req('GET',ops),200).records;
    assert.equal(listed.some((row:any)=>row.kind==='private_booked_handoff_ack'),false);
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
