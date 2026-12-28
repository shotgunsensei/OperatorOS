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

test('signed manager atomically releases only exact standalone uncredited safety-blocked visits',async()=>{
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

    const pet2=await post('pet_profile','Synthetic Fern',{householdId:house.id,species:'Dog',handling:'PRIVATE second pet'});
    const worker=await post('worker_qualification',assigned.name,{workerId:assigned.id,effectiveFrom:day(0),validThrough:day(30)});
    const pack=await post('visit_package','Existing visits',{petId:pet.id,credits:6,noShowPolicy:'release',serviceType:'walking',validFrom:day(0),validThrough:day(30)});
    const booking=(p:any,date:string,startTime:string,packageId?:string)=>post('service_booking','PRIVATE note visit',{petId:p.id,date,startTime,duration:30,staff:assigned.name,workerQualificationId:worker.id,serviceType:'walking',location:'PRIVATE address',instruction:'PRIVATE note',followUp:'',...(packageId?{packageId}:{})});
    const one=await booking(pet,day(5),'09:00'),two=await booking(pet2,day(6),'10:00'),creditVisit=await booking(pet,day(7),'11:00',pack.id);
    const hold=await post('eligibility_review','Hold',{petId:pet.id,decision:'hold',effectiveFrom:day(0),validThrough:null,reviewNote:'PRIVATE hold reason'});
    const expired=await post('eligibility_review','Expiring review',{petId:pet2.id,decision:'cleared',effectiveFrom:day(0),validThrough:day(2),reviewNote:'PRIVATE reviewed document'});
    const endpoint=ops+'/readiness-visit-release',range={from:day(5),through:day(7)},query='?'+new URLSearchParams(range);
    const read=async()=>check(await req('GET',endpoint+query),200);
    const initial=await read();assert.equal(initial.entries.length,2);assert.equal(initial.otherReview,1);
    assert.equal(initial.entries.find((r:any)=>r.visitId===one.id).reason,'hold_unresolved');
    assert.equal(initial.entries.find((r:any)=>r.visitId===two.id).reason,'documents_expired');assert.doesNotMatch(JSON.stringify(initial),/PRIVATE|householdId|workerQualificationId/);
    const choose=(v:any)=>v.entries.map((r:any)=>({visitId:r.visitId,visitVersion:r.visitVersion,proof:r.proof,reviewDigest:r.reviewDigest}));
    const p={...range,commandId:randomUUID(),selected:choose(initial),confirmed:true};
    check(await req('POST',endpoint,assigned,p),404);check(await req('POST',endpoint,otherManager,p,otherManager.currentTenantId),404);
    const clear=await post('eligibility_review','Current clearance',{petId:pet2.id,decision:'cleared',effectiveFrom:day(6),validThrough:day(15),reviewNote:'PRIVATE verified'});
    check(await req('POST',endpoint,manager,p),409);
    const [still]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,one.id));assert.equal(still.status,'booked');
    const hold2=await post('eligibility_review','New hold',{petId:pet2.id,decision:'hold',effectiveFrom:day(6),validThrough:null,reviewNote:'PRIVATE verified'});
    const nativeFacts=()=>db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[pack.id,creditVisit.id,hold.id,expired.id,clear.id,hold2.id])).orderBy(moduleWorkflowItems.id);
    const originals=await nativeFacts(),fresh=await read();assert.equal(fresh.entries.length,2);
    const cmd={...p,commandId:randomUUID(),selected:choose(fresh)},both=await Promise.all([req('POST',endpoint,manager,cmd),req('POST',endpoint,manager,cmd)]);
    const receipt=check(both[0],200).receipt;assert.deepEqual(check(both[1],200).receipt,receipt);assert.equal(receipt.entries.length,2);
    assert.deepEqual(check(await req('GET',endpoint+'/receipt?commandId='+cmd.commandId),200).receipt,receipt);
    const cancelled=await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[one.id,two.id]));
    for(const row of cancelled){assert.equal(row.status,'cancelled');assert.equal(row.version,2);assert.deepEqual(row.data,row.id===one.id?one.data:two.data);}
    assert.deepEqual(await nativeFacts(),originals);assert.equal((await read()).entries.length,0);
    const all=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,tenantId));assert.equal(all.filter(r=>r.itemType==='industry_v1:private_readiness_visit_release').length,1);
    assert.doesNotMatch(JSON.stringify(check(await req('GET',ops),200)),/private_readiness_visit_release/);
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
