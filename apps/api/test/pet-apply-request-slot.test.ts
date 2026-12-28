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

test('signed manager applies only one exact reviewed timing option through canonical native booking guards',async()=>{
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
    const household=await post('household','Synthetic home',{handoff:'PRIVATE details'});
    const primary=await post('pet_profile','Moss',{householdId:household.id,species:'Dog',handling:'PRIVATE handling'});
    const secondary=await post('pet_profile','Pine',{householdId:household.id,species:'Dog',handling:''});
    const room=await post('pet_room','Managed room',{roomLabel:'Managed room',capacity:1,turnaroundMinutes:15});
    const qualification=await post('worker_qualification','Assigned manager test',{workerId:manager.id,effectiveFrom:'2027-06-01',validThrough:'2027-06-30'});
    const credit=await post('visit_package','One authorized training credit',{petId:primary.id,credits:1,noShowPolicy:'release',
      serviceType:'training',validFrom:'2027-06-01',validThrough:'2027-06-30'});
    const make=(petId:string,date:string,startTime:string,pack?:string)=>post('service_booking','Original visit',{petId,date,startTime,
      duration:30,staff:manager.name,location:'Managed room',instruction:'PRIVATE note',followUp:'',
      roomId:room.id,workerQualificationId:qualification.id,...(pack?{packageId:pack,serviceType:'training'}:{})});
    const original=await make(primary.id,'2027-06-10','09:00',credit.id);
    await make(secondary.id,'2027-06-12','13:00');
    const request=await post('staff_request_intake','Staff request',{
      householdId:household.id,petId:primary.id,visitId:original.id,visitVersion:original.version,requestType:'alternate_time',
      source:'in_person_verified',staffVerified:true,preferredDate:'2027-06-12',preferredWindow:'afternoon'});
    const saved=await post('request_slot_review','Saved options',{
      requestId:request.id,requestVersion:request.version,reviewIntentId:randomUUID(),firstTime:'13:15',secondTime:'14:00'});
    const decision=(startTime='14:00',actor=manager,workspace=tenantId,data:Record<string,unknown>={},fields:Record<string,unknown>={})=>
      req('PATCH',ops+'/'+original.id,actor,{expectedVersion:original.version,data:{date:'2027-06-12',startTime,
        applyRequestReviewId:saved.id,applyRequestReviewVersion:saved.version,...data},...fields},workspace);
    check(await decision('14:00',viewer),403);
    check(await decision('14:00',otherManager,otherManager.currentTenantId),404);
    check(await decision('13:15'),409);
    check(await decision('14:15'),409);
    check(await decision('14:00',manager,tenantId,{applyRequestReviewVersion:saved.version+1}),409);
    check(await decision('14:00',manager,tenantId,{duration:35}),409);
    check(await decision('14:00',manager,tenantId,{}, {title:'Unauthorized companion edit'}),409);
    check(await decision('14:00',manager,tenantId,{applyRequestReviewId:randomUUID()}),404);
    const [ambiguous]=await db.insert(moduleWorkflowItems).values({tenantId,moduleSlug:'pet-service-manager',
      itemType:'industry_v1:request_slot_review',title:'Duplicate synthetic as-of stamp',status:'recorded',
      createdByUserId:manager.id,data:{...saved.data,reviewIntentId:randomUUID()}}).returning({id:moduleWorkflowItems.id});
    assert.match((await decision()).body,/latest timing check is unclear/);
    await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,ambiguous.id));
    const liveConflict=await make(secondary.id,'2027-06-12','14:00');
    check(await decision(),409);
    await patch(liveConflict,{status:'cancelled'});
    const freeze=await post('package_freeze','Internal policy block',{packageId:credit.id,from:'2027-06-12',through:'2027-06-12',reason:'operating_pause'});
    const active=await patch(freeze,{status:'active'});
    assert.match((await decision()).body,/frozen/); // Native guard after receipt preparation rolls that receipt back.
    const audits=async()=>await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenantId),
      eq(moduleWorkflowItems.itemType,'industry_v1:request_slot_apply_receipt')));
    assert.equal((await audits()).length,0);
    await patch(active,{status:'thawed'});
    const racing=await Promise.all([decision(),decision()]);
    assert.deepEqual(racing.map(r=>r.statusCode).sort(),[200,409]);
    const moved=racing.find(r=>r.statusCode===200)!.json();
    assert.equal(moved.status,'booked');
    assert.equal(moved.version,original.version+1);
    assert.deepEqual(moved.data,{...original.data,date:'2027-06-12',startTime:'14:00'});
    const [receipt]=await audits();
    assert.equal((await audits()).length,1);
    assert.deepEqual([receipt.data.previousVisitVersion,receipt.data.appliedVisitVersion,receipt.data.originalDate,receipt.data.originalTime,
      receipt.data.newDate,receipt.data.newTime,receipt.data.requestId,receipt.data.slotReviewId],
      [original.version,moved.version,'2027-06-10','09:00','2027-06-12','14:00',request.id,saved.id]);
    assert.doesNotMatch(JSON.stringify(receipt.data),/PRIVATE|Moss|phone|email/);
    check(await req('PATCH',ops+'/'+receipt.id,manager,{title:'Rewrite',expectedVersion:1}),400);
    check(await req('POST',ops,manager,{kind:'request_slot_apply_receipt',title:'Manufactured audit',data:{}}),400);
    assert.equal(check(await req('GET',ops,viewer),200).records.some((row:any)=>row.kind==='request_slot_apply_receipt'),false);
    const unaffected=await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[request.id,saved.id,credit.id]));
    assert.equal(unaffected.find(row=>row.id===request.id)?.status,'pending');
    assert.equal(unaffected.find(row=>row.id===request.id)?.version,request.version);
    assert.equal(unaffected.find(row=>row.id===saved.id)?.version,saved.version);
    assert.equal(unaffected.find(row=>row.id===credit.id)?.version,credit.version);
    assert.equal(unaffected.find(row=>row.id===credit.id)?.data.credits,1);
    // A moved appointment is not merely a stale request. A manager can
    // deliberately close the original request against the retained move.
    const close=(receiptId=receipt.id,version=receipt.version,actor=manager,workspace=tenantId)=>
      req('PATCH',ops+'/'+request.id,actor,{status:'closed_stale',expectedVersion:request.version,data:{
        reviewReason:'booking_changed',timingAppliedReceiptId:receiptId,timingAppliedReceiptVersion:version,
        timingAppliedVerified:true}},workspace);
    check(await close(receipt.id,receipt.version,viewer),403);
    check(await close(receipt.id,receipt.version,otherManager,otherManager.currentTenantId),404);
    check(await close(randomUUID()),404);
    check(await close(receipt.id,receipt.version+1),409);
    // A later appointment edit cannot be represented as closure of the
    // now-historical reviewed move. Restore the disposable fixture version
    // only to exercise the exact current happy path below.
    await db.update(moduleWorkflowItems).set({version:moved.version+1}).where(eq(moduleWorkflowItems.id,original.id));
    check(await close(),409);
    await db.update(moduleWorkflowItems).set({version:moved.version}).where(eq(moduleWorkflowItems.id,original.id));

    const ambiguousMove=await db.insert(moduleWorkflowItems).values({tenantId,moduleSlug:'pet-service-manager',
      itemType:'industry_v1:request_slot_apply_receipt',title:'Ambiguous synthetic move duplicate',status:'recorded',
      createdByUserId:manager.id,data:receipt.data}).returning({id:moduleWorkflowItems.id});
    check(await close(),409);
    await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,ambiguousMove[0].id));
    const closeRace=await Promise.all([close(),close()]);
    assert.deepEqual(closeRace.map(r=>r.statusCode).sort(),[200,409]);
    const closed=closeRace.find(r=>r.statusCode===200)!.json();
    assert.equal(closed.status,'closed_stale');
    assert.equal(closed.version,request.version+1);
    assert.equal(closed.data.timingAppliedReceiptId,receipt.id);
    assert.equal(closed.data.timingAppliedReceiptVersion,receipt.version);
    assert.equal(closed.data.timingAppliedVerified,true);
    assert.equal(closed.data.reviewedBy,manager.id);
    assert.equal(closed.data.recordedBy,manager.id);
    assert.equal(closed.data.visitVersion,original.version);
    assert.equal((await audits()).length,1);
    const afterClose=await db.select().from(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,[original.id,saved.id,credit.id]));
    assert.equal(afterClose.find(row=>row.id===original.id)?.version,moved.version);
    assert.equal(afterClose.find(row=>row.id===saved.id)?.version,saved.version);
    assert.equal(afterClose.find(row=>row.id===credit.id)?.version,credit.version);
    check(await req('PATCH',ops+'/'+closed.id,manager,{expectedVersion:closed.version,data:{timingAppliedReceiptId:randomUUID()}}),409);
    const reused=await make(secondary.id,'2027-06-10','09:00');
    assert.equal(reused.status,'booked'); // Future scheduling can use the old room/worker slot again.
    check(await decision('14:00',manager,tenantId,{}, {expectedVersion:moved.version}),409);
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
