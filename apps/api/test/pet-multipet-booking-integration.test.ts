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

test('signed manager books a reviewed consecutive household sequence atomically using exact native worker/room capacity',async()=>{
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

    const p={householdId:house.id,petIds:[pet.id,pet2.id],qualificationId:worker.id,roomId:room.id,date:day(5),startTime:'09:00',duration:30,timeZone:'America/New_York',serviceType:'walking'};
    const endpoint=ops+'/household-booking';
    const preview=async()=>check(await req('POST',endpoint+'/preview',manager,p),200);
    check(await req('POST',endpoint+'/preview',assigned,p),404);
    const reviewed=await preview();assert.equal(reviewed.visits[0].startTime,'09:00');assert.equal(reviewed.visits[1].startTime,'09:45');
    assert.doesNotMatch(JSON.stringify(reviewed),/PRIVATE/);
    const cmd={...p,commandId:randomUUID(),reviewDigest:reviewed.reviewDigest,confirmed:true};
    const conflict=await post('service_booking','Reserved time',{petId:pet2.id,date:p.date,startTime:'09:45',duration:30,staff:assigned.name,workerQualificationId:worker.id,serviceType:'walking',location:'Managed room',roomId:room.id,instruction:'',followUp:''});
    check(await req('POST',endpoint,manager,cmd),409);
    const nativeBookings=()=>db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenantId),eq(moduleWorkflowItems.itemType,'industry_v1:service_booking')));
    assert.equal((await nativeBookings()).length,1);
    await patch(conflict,{status:'cancelled'});
    const fresh=await preview(),commit={...cmd,commandId:randomUUID(),reviewDigest:fresh.reviewDigest};
    const replies=await Promise.all([req('POST',endpoint,manager,commit),req('POST',endpoint,manager,commit)]);
    const receipt=check(replies[0],200).receipt;assert.deepEqual(check(replies[1],200).receipt,receipt);
    assert.deepEqual(check(await req('GET',endpoint+'/receipt?commandId='+commit.commandId),200).receipt,receipt);
    assert.equal(receipt.visits.length,2);
    const native=(await nativeBookings()).filter(r=>r.id!==conflict.id);
    assert.equal(native.length,2);assert.ok(native.every(r=>r.status==='booked'&&r.version===1&&r.data.packageId===null&&r.data.roomId===room.id&&r.data.workerQualificationId===worker.id));
    assert.equal(native.find(r=>r.data.petId===pet.id)?.data.startTime,'09:00');assert.equal(native.find(r=>r.data.petId===pet2.id)?.data.startTime,'09:45');
    assert.doesNotMatch(JSON.stringify(check(await req('GET',ops),200)),/private_household_booking/);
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
