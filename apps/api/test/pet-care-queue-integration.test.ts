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

test('signed completed care queue opens selected native handoffs atomically and preserves assignment authority',async()=>{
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

    const otherQ=await post('worker_qualification','Second assigned account',{workerId:otherWorker.id,effectiveFrom:date,validThrough:through});
    async function finish(who:typeof workerAccount,q:any,startTime:string){
      const booked=await post('service_booking','PRIVATE appointment',{petId:pet.id,date,startTime,duration:30,staff:who.name,location:'PRIVATE address',instruction:'PRIVATE notes',followUp:'',workerQualificationId:q.id});
      const arrived=await patch(booked,who,{status:'arrived'});
      return patch(arrived,who,{status:'completed',data:{followUp:'PRIVATE follow-up',careWater:'needs_followup',careActivity:'adapted',careCondition:'needs_followup',shareCareChecklist:false}});
    }
    const first=await finish(workerAccount,worker,'09:00'),second=await finish(otherWorker,otherQ,'10:00');
    const endpoint=ops+'/completed-care-handoff',queue=endpoint+'/queue',pin={from:date,through:date},query='?'+new URLSearchParams(pin);
    const read=async(actor=manager)=>check(await req('GET',queue+query,actor),200);
    const before=await read();assert.equal(before.entries.length,2);assert.ok(before.entries.every((r:any)=>r.canOpen&&r.state==='not_opened'));assert.doesNotMatch(JSON.stringify(before),/PRIVATE|workerId|qualificationId/);
    const assigned=await read(workerAccount);assert.equal(assigned.entries.length,1);assert.equal(assigned.entries[0].visitId,first.id);assert.equal(assigned.entries[0].canOpen,false);
    const selected=before.entries.map((r:any)=>({visitId:r.visitId,visitVersion:r.visitVersion,date:r.date,observation:r.observation}));
    const p={...pin,commandId:randomUUID(),selected,confirmed:true};
    check(await req('POST',queue+'/open',workerAccount,p),404);
    check(await req('POST',queue+'/open',manager,{...p,selected:[selected[0],{...selected[1],visitVersion:selected[1].visitVersion-1}]}),409);
    assert.ok((await read()).entries.every((r:any)=>r.state==='not_opened'));
    const both=await Promise.all([req('POST',queue+'/open',manager,p),req('POST',queue+'/open',manager,p)]);
    const receipt=check(both[0],200).receipt;assert.deepEqual(check(both[1],200).receipt,receipt);assert.equal(receipt.handoffs.length,2);
    assert.deepEqual(check(await req('GET',queue+'/receipt?commandId='+p.commandId),200).receipt,receipt);
    check(await req('GET',queue+'/receipt?commandId='+p.commandId,workerAccount),404);
    const replay=check(await req('GET',queue+query),200);assert.ok(replay.entries.every((r:any)=>r.state==='awaiting_worker'&&!r.canOpen));
    check(await req('POST',queue+'/open',manager,{...p,commandId:randomUUID()}),409);
    const own=receipt.handoffs.find((r:any)=>r.visitId===first.id);
    const acknowledged=check(await req('POST',endpoint,workerAccount,{action:'acknowledge',visitId:first.id,expectedVersion:first.version,handoffId:own.handoffId}),201);
    assert.equal(acknowledged.state,'acknowledged');assert.equal((await read(workerAccount)).entries[0].state,'acknowledged');
    const persisted=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenantId),inArray(moduleWorkflowItems.id,[first.id,second.id])));
    for(const r of persisted){const original=r.id===first.id?first:second;assert.deepEqual(r.data,original.data);assert.equal(r.version,original.version);}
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
