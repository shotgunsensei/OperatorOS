import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,users} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed manager replaces an exact ordinary terminal visit once without original or package mutation',async()=>{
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
    const room=await post('pet_room','Managed room',{roomLabel:'Managed room',capacity:1,turnaroundMinutes:15});
    const booking=(p:any,d:string,startTime:string,packageId?:string)=>post('service_booking','Synthetic appointment',{petId:p.id,date:d,startTime,duration:30,staff:assigned.name,workerQualificationId:worker.id,serviceType:'walking',location:'Managed room',roomId:room.id,instruction:'PRIVATE previous handoff',followUp:'',...(packageId?{packageId}:{})});
    const ordinary=await booking(pet,day(5),'09:00'),terminal=await patch(ordinary,{status:'cancelled'});
    const before=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,terminal.id));
    const endpoint=ops+'/terminal-rebook',input={sourceId:terminal.id,sourceVersion:terminal.version,date:day(7),startTime:'10:00',timeZone:'America/New_York',qualificationId:worker.id,qualificationVersion:worker.version,roomId:room.id,roomVersion:room.version};
    check(await req('POST',endpoint+'/preview',assigned,input),404);check(await req('POST',endpoint+'/preview',otherManager,input,otherManager.currentTenantId),404);
    check(await req('POST',endpoint+'/preview',manager,{...input,sourceVersion:1}),409);
    const preview=check(await req('POST',endpoint+'/preview',manager,input),200);assert.doesNotMatch(JSON.stringify(preview),/PRIVATE/);
    const command={...input,commandId:randomUUID(),reviewDigest:preview.reviewDigest,confirmed:true};
    const conflict=await booking(pet2,day(7),'10:00');check(await req('POST',endpoint,manager,command),409);
    await patch(conflict,{status:'cancelled'});
    const fresh=check(await req('POST',endpoint+'/preview',manager,input),200),cmd={...command,reviewDigest:fresh.reviewDigest};
    const concurrent=await Promise.all([req('POST',endpoint,manager,cmd),req('POST',endpoint,manager,cmd)]);
    const r=check(concurrent[0],200).receipt;assert.deepEqual(check(concurrent[1],200).receipt,r);assert.notEqual(r.targetId,terminal.id);
    check(await req('POST',endpoint,manager,{...cmd,commandId:randomUUID()}),409);
    check(await req('POST',endpoint,manager,{...cmd,startTime:'11:00'}),409);
    assert.deepEqual(check(await req('GET',endpoint+'/receipt?commandId='+cmd.commandId,manager),200).receipt,r);
    assert.deepEqual(await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,terminal.id)),before);
    const [target]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,r.targetId));assert.equal(target.status,'booked');assert.equal(target.version,1);assert.equal(target.data.petId,pet.id);assert.equal(target.data.packageId,null);assert.equal(target.data.instruction,'');assert.equal(target.data.followUp,'');
    const pack=await post('visit_package','Synthetic package',{petId:pet.id,credits:6,noShowPolicy:'release',serviceType:'walking',validFrom:day(0),validThrough:day(30)});
    const credited=await booking(pet,day(5),'13:00',pack.id),cancelled=await patch(credited,{status:'cancelled'});
    check(await req('POST',endpoint+'/preview',manager,{...input,sourceId:cancelled.id,sourceVersion:cancelled.version,startTime:'14:00'}),409);
  }finally{
    await app.close();const ids=people.map(p=>p.currentTenantId);
    if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));if(moduleId)await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}
    for(const person of people.reverse())await cleanupUser(person.id);if(moduleId)await cleanupModule(moduleId);
  }
});
