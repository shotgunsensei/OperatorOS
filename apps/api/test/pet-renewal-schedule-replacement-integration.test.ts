import {randomUUID} from 'node:crypto';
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

test('signed manager atomically replaces unissued renewal dates without issuing or moving credits; paused remains paused',async()=>{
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

    const secondPet=await post('pet_profile','Synthetic Fern',{householdId:house.id,species:'Dog',handling:'PRIVATE second pet'});
    const pack2=await post('visit_package','Four visits',{petId:secondPet.id,credits:4,noShowPolicy:'release',serviceType:'walking',validFrom:day(0),validThrough:day(30)});
    const draft=await post('package_renewal','Pending next cycle',{packageId:pack.id,successorLabel:'Next six visits',credits:6,validFrom:day(31),validThrough:day(60)});
    const draft2=await post('package_renewal','Pending second cycle',{packageId:pack2.id,successorLabel:'Next four visits',credits:4,validFrom:day(31),validThrough:day(60)});
    const worker=await post('worker_qualification',assigned.name,{workerId:assigned.id,effectiveFrom:day(0),validThrough:day(30)});
    const visit=await post('service_booking','Synthetic reserved visit',{petId:pet.id,packageId:pack.id,serviceType:'walking',date:day(12),startTime:'09:00',duration:30,staff:assigned.name,workerQualificationId:worker.id,location:'PRIVATE address',instruction:'PRIVATE note',followUp:''});

    const paused=await patch(draft,{status:'paused'}),endpoint=ops+'/renewal-schedule-replacement';
    const p={packageId:pack.id,packageVersion:pack.version,renewalId:paused.id,renewalVersion:paused.version,validFrom:day(35),validThrough:day(64),reason:'date_entry_correction'};
    const source=()=>db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[pack.id,pack2.id,visit.id])).orderBy(moduleWorkflowItems.id);
    const original=await source();
    check(await req('POST',endpoint+'/preview',assigned,p),404);check(await req('POST',endpoint+'/preview',otherManager,p,otherManager.currentTenantId),404);
    check(await req('POST',endpoint+'/preview',manager,{...p,validFrom:day(29)}),409);
    const preview=check(await req('POST',endpoint+'/preview',manager,p),200);assert.equal(preview.oldStatus,'paused');assert.equal(preview.credits,6);assert.equal(preview.remaining,5);assert.doesNotMatch(JSON.stringify(preview),/PRIVATE/);
    const bad={...p,reviewDigest:preview.reviewDigest,commandId:randomUUID(),confirmed:true};
    check(await req('POST',endpoint,manager,{...bad,validThrough:day(70)}),409);
    const both=await Promise.all([req('POST',endpoint,manager,bad),req('POST',endpoint,manager,bad)]),saved=check(both[0],200).receipt;
    assert.deepEqual(check(both[1],200).receipt,saved);assert.equal(saved.currentReplacementStatus,'paused');assert.equal(saved.newVersion,2);assert.equal(saved.credits,6);
    assert.deepEqual(check(await req('GET',endpoint+'/receipt?commandId='+bad.commandId),200).receipt,saved);
    const current=(await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[paused.id,saved.newRenewalId,draft2.id])));
    assert.equal(current.find(x=>x.id===paused.id)?.status,'voided');const replacement=current.find(x=>x.id===saved.newRenewalId)!;
    assert.equal(replacement.status,'paused');assert.deepEqual(replacement.data,{...paused.data,validFrom:p.validFrom,validThrough:p.validThrough});assert.equal(replacement.data.successorPackageId,undefined);
    assert.equal(current.find(x=>x.id===draft2.id)?.status,'draft');assert.deepEqual(await source(),original);
    const listed=check(await req('GET',ops),200).records;assert.equal(listed.filter((x:any)=>x.kind==='visit_package').length,2);assert.equal(listed.filter((x:any)=>x.kind==='package_adjustment').length,0);assert.equal(listed.filter((x:any)=>x.kind==='private_renewal_schedule_replacement').length,0);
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
