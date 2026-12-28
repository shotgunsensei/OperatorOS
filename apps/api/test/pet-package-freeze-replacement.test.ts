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

test('replace one exact future dated package freeze atomically, with native booking guards and immutable private receipt',async()=>{
  await ensureSchemaReady();
  const app=fastify();
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  const create=async()=>{const user=await createTestUser();people.push(user);return user;};
  let moduleId:string|undefined;
  try{
    const [manager,otherManager,viewer,assigned]=await Promise.all([create(),create(),create(),create()]);
    const tenantId=manager.currentTenantId;
    const mod=await createTestModule('pet-service-manager');
    moduleId=mod.id;
    await db.insert(tenantModules).values([tenantId,otherManager.currentTenantId].map(tenantId=>
      ({tenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true})));
    await db.insert(tenantUsers).values([{tenantId,userId:viewer.id,role:'viewer'},{tenantId,userId:assigned.id,role:'member'}]);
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

    const house=await post('household','Synthetic home',{handoff:'PRIVATE contact'});
    const pet=await post('pet_profile','Synthetic Moss',{householdId:house.id,species:'Dog',handling:'PRIVATE handling'});
    const day=(n:number)=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
    const pack=await post('visit_package','Six visits',{petId:pet.id,credits:6,noShowPolicy:'release',serviceType:'walking',validFrom:day(0),validThrough:day(30)});
    const createFreeze=async(from:string,through:string)=>patch(await post('package_freeze','Synthetic future freeze',{packageId:pack.id,from,through,reason:'client_pause'}),{status:'active'});
    const old=await createFreeze(day(5),day(7)),separate=await createFreeze(day(20),day(22));
    const worker=await post('worker_qualification',assigned.name,{workerId:assigned.id,effectiveFrom:day(0),validThrough:day(30)});
    const visitData=(date:string,startTime='09:00')=>({petId:pet.id,packageId:pack.id,serviceType:'walking',date,startTime,duration:30,staff:assigned.name,
      workerQualificationId:worker.id,location:'PRIVATE address',instruction:'PRIVATE note',followUp:''});
    const beforeVisit=await post('service_booking','Synthetic reserved visit',visitData(day(12)));
    const endpoint=ops+'/freeze-replacement',pin={packageId:pack.id,packageVersion:pack.version,freezeId:old.id,freezeVersion:old.version,from:day(8),through:day(10),reason:'operating_pause'};
    check(await req('POST',endpoint+'/preview',assigned,pin),404);
    assert.ok([403,404].includes((await req('POST',endpoint+'/preview',viewer,pin)).statusCode));
    check(await req('POST',endpoint+'/preview',otherManager,pin,otherManager.currentTenantId),404);
    check(await req('POST',endpoint+'/preview',manager,{...pin,from:day(1)}),409);
    check(await req('POST',endpoint+'/preview',manager,{...pin,through:day(31)}),409);
    check(await req('POST',endpoint+'/preview',manager,{...pin,through:day(13)}),409);
    check(await req('POST',endpoint+'/preview',manager,{...pin,from:day(19),through:day(23)}),409);
    const oldBlocked=await req('POST',ops,manager,{kind:'service_booking',title:'Blocked old window',data:visitData(day(6))});
    assert.equal(oldBlocked.statusCode,409);
    const prior=check(await req('POST',endpoint+'/preview',manager,pin),200);
    const laterVisit=await post('service_booking','Different retained visit',visitData(day(15)));
    const source=()=>db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[pack.id,beforeVisit.id,laterVisit.id,separate.id])).orderBy(moduleWorkflowItems.id);
    const original=await source();
    check(await req('POST',endpoint+'/commit',manager,{...pin,reviewDigest:prior.reviewDigest,confirmed:true}),409);
    const [still]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,old.id));assert.equal(still.status,'active');
    const review=check(await req('POST',endpoint+'/preview',manager,pin),200);
    assert.doesNotMatch(JSON.stringify(review),/PRIVATE|workerQualificationId|petId/);
    const command={...pin,reviewDigest:review.reviewDigest,confirmed:true};
    const results=await Promise.all([req('POST',endpoint+'/commit',manager,command),req('POST',endpoint+'/commit',manager,command)]);
    const receipt=check(results[0],200);assert.deepEqual(check(results[1],200),receipt);
    assert.ok(receipt.receipt.receiptId);assert.equal(receipt.receipt.oldFrom,day(5));assert.equal(receipt.receipt.currentReplacementStatus,'active');
    assert.deepEqual(check(await req('GET',endpoint+'/receipt?freezeId='+old.id),200),receipt);
    check(await req('POST',endpoint+'/commit',manager,{...command,through:day(11)}),409);
    assert.deepEqual(await source(),original);
    const rows=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,tenantId));
    assert.equal(rows.find(r=>r.id===old.id)?.status,'thawed');assert.deepEqual(rows.find(r=>r.id===old.id)?.data,{packageId:pack.id,from:day(5),through:day(7),reason:'client_pause'});
    assert.equal(rows.filter(r=>r.itemType==='industry_v1:private_package_freeze_replacement').length,1);
    assert.deepEqual(rows.find(r=>r.id===receipt.receipt.newFreezeId)?.data,{packageId:pack.id,from:day(8),through:day(10),reason:'operating_pause'});
    check(await req('POST',ops,manager,{kind:'service_booking',title:'Blocked replacement window',data:visitData(day(9))}),409);
    const released=await post('service_booking','Original window now available',visitData(day(6)));assert.equal(released.status,'booked');
    const generic=check(await req('GET',ops),200);assert.doesNotMatch(JSON.stringify(generic),/private_package_freeze_replacement/);
    assert.equal(check(await req('GET',endpoint+'/receipt?freezeId='+old.id,otherManager,undefined,otherManager.currentTenantId),200).receipt,null);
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
