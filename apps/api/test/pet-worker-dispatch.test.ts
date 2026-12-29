import assert from 'node:assert/strict';
import {test} from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed exact worker delay opens existing manager dispatch without exposing manager records or mutating appointment',async()=>{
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
    const endpoint=ops+'/worker-dispatch',pin={visitId:booked.id,visitVersion:booked.version},url=endpoint+'?'+new URLSearchParams({visitId:booked.id,visitVersion:String(booked.version)});
    const command={...pin,reason:'unable_to_arrive_as_scheduled',confirmed:true};
    check(await req('GET',url,manager),404);check(await req('GET',url,otherWorker),404);
    assert.ok([403,404].includes((await req('GET',url,viewer)).statusCode));check(await req('GET',url,otherManager,undefined,otherManager.currentTenantId),404);
    assert.equal(check(await req('GET',url,workerAccount),200).canReport,true);
    assert.ok([403,404].includes((await req('POST',ops,workerAccount,{kind:'visit_dispatch',title:'Unauthorized generic create',data:{visitId:booked.id,incident:'late',incidentNote:'generic'}})).statusCode));
    check(await req('POST',endpoint,otherWorker,command),404);
    const repeated=await Promise.all([req('POST',endpoint,workerAccount,command),req('POST',endpoint,workerAccount,command)]);
    const report=check(repeated[0],200);assert.deepEqual(check(repeated[1],200),report);assert.equal(report.report.dispatchStatus,'open');assert.equal(report.canReport,false);
    assert.doesNotMatch(repeated[0].body,/PRIVATE|workerId|qualificationId|membershipId|incidentNote|dispatchId/);
    const open=check(await req('GET',ops),200).records.filter((r:any)=>r.kind==='visit_dispatch'&&r.data.visitId===booked.id);
    assert.equal(open.length,1);assert.equal(open[0].data.originalBookingVersion,booked.version);
    assert.match(open[0].data.incidentNote,/inability to arrive as scheduled/);
    assert.equal(check(await req('GET',ops,workerAccount),200).records.some((r:any)=>r.kind==='visit_dispatch'||r.kind==='private_worker_dispatch_report'),false);
    check(await req('POST',endpoint,workerAccount,{...command,reason:'running_late'}),409);
    assert.ok([403,404].includes((await req('PATCH',ops+'/'+open[0].id,workerAccount,{expectedVersion:open[0].version,status:'closed_no_change',data:{resolutionNote:'Unauthorized closure',replacementQualificationId:null}})).statusCode));
    const closed=await patch(open[0],manager,{status:'closed_no_change',data:{resolutionNote:'Manager reviewed delay, no schedule change.',replacementQualificationId:null}});assert.equal(closed.status,'closed_no_change');
    const recovered=check(await req('GET',url,workerAccount),200);assert.equal(recovered.report.id,report.report.id);assert.equal(recovered.report.dispatchStatus,'closed_no_change');assert.equal(recovered.canReport,false);assert.doesNotMatch(JSON.stringify(recovered),/Manager reviewed delay/);
    // A closed unable-to-arrive report cannot be escalated or reopened.
    assert.equal(recovered.canEscalate,false);
    check(await req('POST',endpoint,workerAccount,{...command,previousReportId:report.report.id}),409);
    const [same]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,booked.id));assert.equal(same.version,booked.version);assert.deepEqual(same.data,booked.data);
    const worsening=await post('service_booking','Third appointment',{petId:pet.id,date,startTime:'11:00',duration:30,staff:workerAccount.name,location:'Synthetic location',instruction:'',followUp:'',workerQualificationId:worker.id});
    const late={visitId:worsening.id,visitVersion:worsening.version,reason:'running_late',confirmed:true};
    const first=check(await req('POST',endpoint,workerAccount,late),200);
    assert.equal(first.canEscalate,false);
    const escalate={...late,reason:'unable_to_arrive_as_scheduled',previousReportId:first.report.id};
    check(await req('POST',endpoint,workerAccount,escalate),409);
    const active=check(await req('GET',ops),200).records.find((r:any)=>r.kind==='visit_dispatch'&&r.data.visitId===worsening.id);
    await patch(active,manager,{status:'closed_no_change',data:{resolutionNote:'Reviewed late arrival',replacementQualificationId:null}});
    const lateUrl=endpoint+'?'+new URLSearchParams({visitId:worsening.id,visitVersion:String(worsening.version)});
    assert.equal(check(await req('GET',lateUrl,workerAccount),200).canEscalate,true);
    check(await req('POST',endpoint,workerAccount,{...escalate,previousReportId:report.report.id}),409);
    check(await req('POST',endpoint,otherWorker,escalate),404);
    const responses=await Promise.all([req('POST',endpoint,workerAccount,escalate),req('POST',endpoint,workerAccount,escalate)]);
    const escalated=check(responses[0],200);assert.deepEqual(check(responses[1],200),escalated);
    assert.equal(escalated.report.reason,'unable_to_arrive_as_scheduled');assert.notEqual(escalated.report.id,first.report.id);
    assert.equal(escalated.previousReportId,first.report.id);assert.equal(escalated.canEscalate,false);
    assert.deepEqual(check(await req('GET',lateUrl,workerAccount),200),escalated);
    const rows=check(await req('GET',ops),200).records.filter((r:any)=>r.kind==='visit_dispatch'&&r.data.visitId===worsening.id);
    assert.equal(rows.length,2);assert.equal(rows.find((r:any)=>r.id===active.id).status,'closed_no_change');
    assert.equal(rows.filter((r:any)=>r.status==='open').length,1);
    const [unchanged]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,worsening.id));
    assert.equal(unchanged.version,worsening.version);assert.deepEqual(unchanged.data,worsening.data);
    const newBooking=await post('service_booking','Second appointment',{petId:pet.id,date,startTime:'10:00',duration:30,staff:workerAccount.name,location:'Synthetic location',instruction:'',followUp:'',workerQualificationId:worker.id});
    await post('visit_dispatch','Manager existing incident',{visitId:newBooking.id,incident:'late',incidentNote:'PRIVATE manager note'});
    const secondUrl=endpoint+'?'+new URLSearchParams({visitId:newBooking.id,visitVersion:String(newBooking.version)});
    const existing=check(await req('GET',secondUrl,workerAccount),200);assert.equal(existing.managerIncidentOpen,true);assert.equal(existing.canReport,false);assert.equal(existing.report,null);assert.doesNotMatch(JSON.stringify(existing),/PRIVATE/);
    check(await req('POST',endpoint,workerAccount,{visitId:newBooking.id,visitVersion:newBooking.version,reason:'running_late',confirmed:true}),409);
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
