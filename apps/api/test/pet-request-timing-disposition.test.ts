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

test('signed Pet staff timing disposition closes one current request without moving the appointment',async()=>{
  await ensureSchemaReady();
  const app=fastify();
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  const create=async()=>{const user=await createTestUser();people.push(user);return user;};
  let moduleId:string|undefined;
  try{
    const [manager,otherManager,viewer,member]=await Promise.all([create(),create(),create(),create()]);
    const tenantId=manager.currentTenantId;
    const mod=await createTestModule('pet-service-manager');
    moduleId=mod.id;
    await db.insert(tenantModules).values([tenantId,otherManager.currentTenantId].map(tenantId=>
      ({tenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true})));
    await db.insert(tenantUsers).values([{tenantId,userId:viewer.id,role:'viewer'},{tenantId,userId:member.id,role:'member'}]);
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
    const household=await post('household','Synthetic home',{handoff:'PRIVATE home details'});
    const primary=await post('pet_profile','Synthetic Moss',{householdId:household.id,species:'Dog',handling:'PRIVATE handling'});
    const room=await post('pet_room','Managed room',{roomLabel:'Managed room',capacity:1,turnaroundMinutes:15});
    const qualification=await post('worker_qualification','Synthetic assigned account',{
      workerId:manager.id,effectiveFrom:'2027-06-01',validThrough:'2027-06-30'});
    const booking=await post('service_booking','Synthetic booked visit',{petId:primary.id,date:'2027-06-10',startTime:'09:00',
      duration:30,staff:manager.name,location:'Managed room',instruction:'PRIVATE detail',followUp:'',
      roomId:room.id,workerQualificationId:qualification.id});
    const intake=await post('staff_request_intake','Staff verified timing request',{householdId:household.id,petId:primary.id,
      visitId:booking.id,visitVersion:booking.version,requestType:'alternate_time',source:'existing_verified_request',staffVerified:true,
      preferredDate:'2027-06-12',preferredWindow:'afternoon'});
    const checkSlot=(firstTime:string,secondTime:string|null)=>post('request_slot_review','Saved slot check',{requestId:intake.id,
      requestVersion:intake.version,reviewIntentId:randomUUID(),firstTime,secondTime});
    const older=await checkSlot('13:00',null);
    await db.update(moduleWorkflowItems).set({data:{...older.data,checkedAt:new Date(Date.now()-5000).toISOString()}})
      .where(eq(moduleWorkflowItems.id,older.id));
    const latest=await checkSlot('14:00','15:00');
    const body={status:'declined',expectedVersion:intake.version,data:{reviewReason:'not_proceeding',timingOutcome:'alternatives_declined',
      timingReviewId:latest.id,timingReviewVersion:latest.version,timingStaffVerified:true}};
    const close=(payload=body,actor=manager,tenant=tenantId)=>req('PATCH',ops+'/'+intake.id,actor,payload,tenant);
    check(await close(body,member),404);
    assert.ok([403,404].includes((await close(body,viewer)).statusCode));
    check(await close(body,otherManager,otherManager.currentTenantId),404);
    check(await close({...body,expectedVersion:intake.version+1}),409);
    check(await close({...body,data:{...body.data,timingReviewId:older.id}}),409);
    check(await close({...body,data:{...body.data,timingReviewVersion:latest.version+1}}),409);
    check(await close({...body,data:{...body.data,timingStaffVerified:false}}),400);
    check(await close({...body,data:{...body.data,timingAlternatives:'forged'}}),409);
    const responses=await Promise.all([close(),close()]);
    assert.deepEqual(responses.map(x=>x.statusCode).sort(),[200,409]);
    const closed=responses.find(x=>x.statusCode===200)!.json();
    assert.equal(closed.status,'declined');
    assert.equal(closed.data.timingOutcome,'alternatives_declined');
    assert.equal(closed.data.timingReviewId,latest.id);
    assert.equal(closed.data.timingCheckedDate,'2027-06-12');
    assert.deepEqual(JSON.parse(closed.data.timingAlternatives),[
      {time:'14:00',verdict:'recorded_checks_passed'},{time:'15:00',verdict:'recorded_checks_passed'}]);
    assert.doesNotMatch(JSON.stringify(closed),/PRIVATE|Managed room|contact|phone/);
    check(await req('PATCH',ops+'/'+booking.id,manager,{expectedVersion:booking.version,data:{date:'2027-06-12',startTime:'14:00',
      applyRequestReviewId:latest.id,applyRequestReviewVersion:latest.version}}),409);
    check(await close({...body,expectedVersion:closed.version}),409);
    const [same]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,booking.id));
    assert.equal(same.version,booking.version);
    assert.equal(same.status,'booked');
    assert.deepEqual(same.data,booking.data);
    const after=check(await req('GET',ops,member),200).records;
    assert.equal(after.some((row:any)=>row.kind==='staff_request_intake'||row.kind==='request_slot_review'),false);
    const [unchangedReview]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,latest.id));
    assert.deepEqual(unchangedReview.data,latest.data);
    const legacy=await post('service_booking','Synthetic legacy visit',{petId:primary.id,date:'2027-06-10',startTime:'16:00',
      duration:30,staff:'Legacy named worker',location:'External room',instruction:'',followUp:''});
    const legacyRequest=await post('staff_request_intake','Legacy staff timing request',{householdId:household.id,petId:primary.id,
      visitId:legacy.id,visitVersion:legacy.version,requestType:'alternate_time',source:'existing_verified_request',staffVerified:true,
      preferredDate:'2027-06-12',preferredWindow:'afternoon'});
    const legacyCheck=await post('request_slot_review','Unknown slot evidence',{requestId:legacyRequest.id,
      requestVersion:legacyRequest.version,reviewIntentId:randomUUID(),firstTime:'16:00',secondTime:null});
    const legacyBody={...body,expectedVersion:legacyRequest.version,data:{...body.data,timingReviewId:legacyCheck.id,
      timingReviewVersion:legacyCheck.version}};
    const legacyClose=(payload=legacyBody)=>req('PATCH',ops+'/'+legacyRequest.id,manager,payload);
    check(await legacyClose(),409);
    const withdrawn=check(await legacyClose({...legacyBody,data:{...legacyBody.data,timingOutcome:'request_withdrawn'}}),200);
    assert.equal(withdrawn.data.timingOutcome,'request_withdrawn');
    assert.deepEqual(JSON.parse(withdrawn.data.timingAlternatives),[{time:'16:00',verdict:'unknown'}]);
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
