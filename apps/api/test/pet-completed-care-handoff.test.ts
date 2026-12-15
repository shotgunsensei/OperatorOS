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
    const booked=await post('service_booking','PRIVATE appointment',{petId:pet.id,date,startTime:'09:00',duration:30,
      staff:workerAccount.name,location:'PRIVATE address',instruction:'PRIVATE notes',followUp:'',workerQualificationId:worker.id});
    const arrived=await patch(booked,workerAccount,{status:'arrived'});
    const done=await patch(arrived,workerAccount,{status:'completed',data:{followUp:'PRIVATE follow-up',careWater:'needs_followup',
      careActivity:'adapted',careCondition:'needs_followup',shareCareChecklist:false}});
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
    await patch(worker,manager,{status:'revoked'});
    check(await req('GET',url(),workerAccount),404);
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
