import assert from 'node:assert/strict';
import {test} from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,users as accounts} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed Pet checklist scope changes with exact visit and current credential and never returns stored evidence',async()=>{
  await ensureSchemaReady();
  const app=fastify();
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  const create=async()=>{const user=await createTestUser();people.push(user);return user;};
  let moduleId:string|undefined;
  try{
    const [manager,otherManager,viewer]=await Promise.all([create(),create(),create()]);
    const tenantId=manager.currentTenantId;
    const mod=await createTestModule('pet-service-manager');
    moduleId=mod.id;
    await db.insert(tenantModules).values([tenantId,otherManager.currentTenantId].map(tenantId=>
      ({tenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true})));
    await db.insert(tenantUsers).values({tenantId,userId:viewer.id,role:'viewer'});
    await app.register(cookie);await registerIndustryOperationsRoutes(app);
    const ops='/v1/modules/pet-service-manager/industry-operations';
    const req=(method:'GET'|'POST'|'PATCH',url:string,actor=manager,payload?:Record<string,unknown>,workspace=tenantId)=>
      app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({
        userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform'})}});
    const check=(r:{statusCode:number;body:string;json():any},status:number)=>{
      assert.equal(r.statusCode,status,r.body);return r.json();
    };
    const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await req('POST',ops,manager,{kind,title,data}),201);
    const patch=async(row:any,payload:Record<string,unknown>)=>check(await req('PATCH',ops+'/'+row.id,manager,{expectedVersion:row.version,...payload}),200);
    const household=await post('household','Synthetic home',{handoff:'PRIVATE household data'});
    const pet=await post('pet_profile','Moss',{householdId:household.id,species:'Dog',handling:'PRIVATE handling'});
    const worker=await post('worker_qualification','Assigned account',{workerId:manager.id,effectiveFrom:'2027-06-01',validThrough:'2027-06-30'});
    const booked=await post('service_booking','PRIVATE appointment',{petId:pet.id,date:'2027-06-10',startTime:'09:00',duration:30,
      staff:manager.name,location:'PRIVATE address',instruction:'PRIVATE notes',followUp:'',workerQualificationId:worker.id});
    const arrived=await patch(booked,{status:'arrived'});
    const url=(version=arrived.version)=>ops+'/care-recovery-scope?'+new URLSearchParams({visitId:arrived.id,expectedVersion:String(version)});
    const signed=(expiresInSeconds=3600)=>signToken({userId:manager.id,email:manager.email,role:manager.role,
      tokenVersion:manager.tokenVersion,sessionType:'module',moduleId:'pet-service-manager',tenantId},{expiresInSeconds});
    const token=signed();
    const raw=(bearer=token,path=url(),workspace=tenantId)=>
      app.inject({method:'GET',url:path,headers:{'x-tenant-id':workspace,authorization:'Bearer '+bearer}});
    assert.equal((await app.inject(url())).statusCode,401);
    const first=await raw();
    assert.equal(first.headers['cache-control'],'private, no-store');
    const seal=check(first,200).scopeSeal;
    assert.deepEqual(Object.keys(first.json()),['scopeSeal']);
    assert.match(seal,/^[a-f0-9]{64}$/);
    assert.doesNotMatch(first.body,/PRIVATE|tenantId|userId|visitId|sessionId/);
    assert.equal(check(await raw(),200).scopeSeal,seal);
    assert.notEqual(check(await raw(signed(3500)),200).scopeSeal,seal);
    check(await raw(token,url(arrived.version-1)),404);
    check(await raw(token,url()+'&userId='+manager.id),400);
    assert.ok([403,404].includes((await raw(token,url(),otherManager.currentTenantId)).statusCode));
    assert.ok([403,404].includes((await req('GET',url(),viewer)).statusCode));
    check(await req('GET',url(),otherManager,undefined,otherManager.currentTenantId),404);
    await db.update(accounts).set({updatedAt:new Date(Date.now()+1000)}).where(eq(accounts.id,manager.id));
    const revised=check(await raw(),200).scopeSeal;
    assert.notEqual(revised,seal);
    const [before]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,arrived.id));
    assert.equal(before.version,arrived.version);
    assert.equal(before.status,'arrived');
    await patch(arrived,{status:'completed',data:{followUp:'Synthetic follow-up'}});
    check(await raw(),404);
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
