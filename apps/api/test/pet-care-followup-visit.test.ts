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

test('signed manager links actual later appointment to unresolved care without closing or changing either visit',async()=>{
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
    const arrived=await patch(booked,workerAccount,{status:'arrived'});
    const done=await patch(arrived,workerAccount,{status:'completed',data:{followUp:'PRIVATE follow-up',careWater:'needs_followup',careActivity:'adapted',careCondition:'needs_followup',shareCareChecklist:false}});
    const later=async(petId:string,time:string)=>post('service_booking','Existing future appointment',{petId,date:through,startTime:time,duration:30,staff:workerAccount.name,location:'PRIVATE address',instruction:'',followUp:'',workerQualificationId:worker.id});
    const first=await later(pet.id,'09:00'),replacement=await later(pet.id,'10:00');
    const different=await post('pet_profile','Other pet',{householdId:household.id,species:'Dog',handling:'PRIVATE other handling'}),wrong=await later(different.id,'11:00');
    const endpoint=ops+'/care-followup-visit',pin={visitId:done.id,visitVersion:done.version},url=endpoint+'?'+new URLSearchParams({visitId:done.id,visitVersion:String(done.version)});
    assert.ok([403,404].includes((await req('GET',url,workerAccount)).statusCode));assert.ok([403,404].includes((await req('GET',url,viewer)).statusCode));check(await req('GET',url,otherManager,undefined,otherManager.currentTenantId),404);
    assert.equal(check(await req('GET',url),200).canLink,true);
    const command={...pin,targetId:first.id,targetVersion:first.version,previousLinkId:null,confirmed:true};
    check(await req('POST',endpoint,manager,{...command,targetId:wrong.id,targetVersion:wrong.version}),409);
    check(await req('POST',endpoint,manager,{...command,targetVersion:first.version+1}),409);
    const before=await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[done.id,first.id,replacement.id,wrong.id]));
    const repeated=await Promise.all([req('POST',endpoint,manager,command),req('POST',endpoint,manager,command)]);
    const linked=check(repeated[0],200);assert.deepEqual(check(repeated[1],200),linked);assert.equal(linked.link.targetId,first.id);assert.equal(linked.canLink,false);assert.equal(linked.originalTaskClosureRecorded,false);
    assert.doesNotMatch(repeated[0].body,/PRIVATE|petId|householdId|qualificationId|workerId/);
    check(await req('POST',endpoint,manager,{...command,targetId:replacement.id,targetVersion:replacement.version,previousLinkId:linked.link.id}),409);
    assert.deepEqual(await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[done.id,first.id,replacement.id,wrong.id])),before);
    const cancelled=await patch(first,manager,{status:'cancelled'});assert.equal(cancelled.status,'cancelled');
    const after=check(await req('GET',url),200);assert.equal(after.canLink,true);assert.equal(after.link.id,linked.link.id);assert.equal(after.link.currentStatus,'cancelled');
    const replace={...command,targetId:replacement.id,targetVersion:replacement.version,previousLinkId:linked.link.id};
    const successor=check(await req('POST',endpoint,manager,replace),200);assert.equal(successor.link.previousLinkId,linked.link.id);assert.equal(successor.historyCount,2);assert.equal(successor.link.targetId,replacement.id);
    assert.deepEqual(check(await req('POST',endpoint,manager,replace),200),successor);
    assert.equal(check(await req('GET',ops),200).records.some((r:any)=>r.kind==='private_care_followup_visit_link'),false);
    const [unchanged]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,done.id));assert.deepEqual(unchanged.data,done.data);assert.equal(unchanged.version,done.version);
    const handoff=check(await req('GET',ops+'/completed-care-handoff?'+new URLSearchParams({visitId:done.id,expectedVersion:String(done.version)})),200);assert.equal(handoff.state,'not_opened');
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
