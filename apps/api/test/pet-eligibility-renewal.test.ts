import assert from 'node:assert/strict';
import {test} from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed manager renews exact expiring Pet eligibility without overriding holds, intake, or the booking',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET||='isolated-pet-parent-pilot-test';
  const [{default:fastify},{default:cookie},{signToken},{registerIndustryOperationsRoutes}]=
    await Promise.all([import('fastify'),import('@fastify/cookie'),import('../src/lib/auth.js'),
      import('../src/routes/industry-operations-routes.js')]);
  const app=fastify();
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  const create=async()=>{const user=await createTestUser();people.push(user);return user;};
  let moduleId:string|undefined;
  try{
    const [manager,member,outsider]=await Promise.all([create(),create(),create()]);
    const tenantId=manager.currentTenantId;
    const module=await createTestModule('pet-service-manager');
    moduleId=module.id;
    await db.insert(tenantModules).values([
      {tenantId,moduleId,status:'enabled',source:'admin',allowAllMembers:true},
      {tenantId:outsider.currentTenantId,moduleId,status:'enabled',source:'admin',allowAllMembers:true},
    ]);
    await db.insert(tenantUsers).values({tenantId,userId:member.id,role:'member'});
    await app.register(cookie);
    await registerIndustryOperationsRoutes(app);
    const path='/v1/modules/pet-service-manager/industry-operations';
    const req=(method:'GET'|'POST'|'PATCH',url:string,actor=manager,payload?:Record<string,unknown>,tenant=tenantId)=>
      app.inject({method,url,headers:{'x-tenant-id':tenant,authorization:'Bearer '+
        signToken({userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform'})},payload});
    const check=(r:{statusCode:number;body:string;json():any},status:number)=>{
      assert.equal(r.statusCode,status,r.body);return r.json();
    };
    const post=(kind:string,data:Record<string,unknown>,title=kind)=>req('POST',path,manager,{kind,data,title});
    const mkHouse=async()=>check(await post('household',{handoff:''}),201).id;
    const mkPet=async(householdId:string)=>check(await post('pet_profile',{householdId,species:'Dog',handling:''}),201).id;
    const h=await mkHouse(),pet=await mkPet(h),held=await mkPet(await mkHouse()),pending=await mkPet(await mkHouse());
    const date='2027-04-09',queue=path+'/eligibility-desk?start='+date+'&days=1';
    const book=(petId:string,day:string,startTime:string)=>post('service_booking',{
      petId,date:day,startTime,duration:35,staff:'Synthetic staff',location:'Private location',instruction:'Private instruction',followUp:''});
    const visit=check(await book(pet,date,'10:00'),201);
    const heldVisit=check(await book(held,date,'11:00'),201);
    const pendingVisit=check(await book(pending,date,'12:00'),201);
    const review=(petId:string,decision:string,effectiveFrom:string,validThrough:string|null)=>post('eligibility_review',{
      petId,decision,effectiveFrom,validThrough,reviewNote:'Original private evidence'});
    const original=check(await review(pet,'cleared','2027-04-01','2027-04-07'),201);
    check(await review(held,'hold','2027-04-08',null),201);
    check(await review(pending,'cleared','2027-04-01','2027-04-07'),201);
    check(await review(pet,'hold','2027-05-15',null),201);
    const waiver=check(await post('waiver_edition',{revision:1,terms:'Private waiver terms'}),201);
    check(await post('household_intake',{householdId:h,waiverId:waiver.id,petIds:JSON.stringify([pending,pet]),
      service:'training',contactName:'Private contact',contactPhone:'555-010-1234',privateNote:'Private intake'}),404);
    const candidates=check(await req('GET',queue),200).items;
    const entry=candidates.find((row:any)=>row.visitId===visit.id);
    const hold=candidates.find((row:any)=>row.visitId===heldVisit.id);
    assert.equal(entry.code,'expired_on_visit');
    assert.equal(entry.renewalEligible,true);
    assert.equal(hold.renewalEligible,false);
    const body={visitId:visit.id,visitVersion:visit.version,proof:entry.proof,validThrough:'2027-05-01',
      source:'written_record_reviewed',managerVerified:true};
    const endpoint=path+'/eligibility-renewal';
    const renew=(input=body,actor=manager,tenant=tenantId)=>req('POST',endpoint,actor,input,tenant);
    check(await renew(body,member),404);
    check(await renew(body,outsider,outsider.currentTenantId),404);
    check(await renew({...body,source:'trust me'}),400);
    check(await renew({...body,managerVerified:false}),400);
    check(await renew({...body,proof:'0'.repeat(64)}),409);
    check(await renew({...body,validThrough:'2027-06-01'}),409);
    check(await renew({...body,visitId:heldVisit.id,visitVersion:heldVisit.version,proof:hold.proof}),409);
    const [pendingProfile]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,pending));
    check(await post('household_intake',{householdId:pendingProfile.data.householdId,waiverId:waiver.id,petIds:JSON.stringify([pending]),
      service:'training',contactName:'Private contact',contactPhone:'555-010-1234',privateNote:'Private intake'}),201);
    const afterIntake=check(await req('GET',queue),200).items;
    const refreshed=afterIntake.find((row:any)=>row.visitId===visit.id),intake=afterIntake.find((row:any)=>row.visitId===pendingVisit.id);
    assert.equal(intake.code,'intake_pending');
    assert.equal(intake.renewalEligible,false);
    check(await renew({...body,visitId:pendingVisit.id,visitVersion:pendingVisit.version,proof:intake.proof}),409);
    const request=check(await post('staff_request_intake',{householdId:h,petId:pet,visitId:visit.id,visitVersion:visit.version,
      requestType:'previsit_safety_review',source:'existing_verified_request',preferredDate:null,preferredWindow:null,staffVerified:true}),201);
    const unrelated=check(await post('staff_request_intake',{householdId:h,petId:pet,visitId:visit.id,visitVersion:visit.version,
      requestType:'alternate_time',source:'existing_verified_request',preferredDate:date,preferredWindow:'any',staffVerified:true}),201);
    const updated={...body,proof:refreshed.proof,requestScope:{id:request.id,version:request.version}};
    check(await renew({...updated,requestScope:{id:request.id,version:request.version+1}}),409);
    check(await renew({...updated,requestScope:{id:unrelated.id,version:unrelated.version}}),409);
    check(await renew({...updated,requestScope:{id:visit.id,version:visit.version}}),409);
    const outcomes=await Promise.all([renew(updated),renew(updated)]);
    assert.deepEqual(outcomes.map(x=>x.statusCode).sort(),[200,201]);
    const saved=outcomes[0].json();
    assert.deepEqual(outcomes[1].json(),saved);
    assert.equal(saved.effectiveFrom,date);
    assert.equal(saved.validThrough,'2027-05-01');
    assert.equal(outcomes[0].headers['cache-control'],'private, no-store');
    assert.doesNotMatch(outcomes[0].body,/Private|managerId|contact|source|proof/);
    check(await renew({...updated,validThrough:'2027-05-02'}),409);
    assert.ok(!check(await req('GET',queue),200).items.some((row:any)=>row.visitId===visit.id));
    const [unchanged]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,visit.id));
    assert.equal(unchanged.version,visit.version);
    assert.deepEqual(unchanged.data,visit.data);
    const [prior]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,original.id));
    assert.deepEqual(prior.data,original.data);
    const [receipt]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,saved.receiptId));
    assert.equal(receipt.data.priorReviewId,original.id);
    assert.deepEqual([receipt.data.requestId,receipt.data.requestVersion],[request.id,request.version]);
    check(await req('PATCH',path+'/'+request.id,manager,{expectedVersion:request.version,status:'declined',
      data:{reviewReason:'not_proceeding'}}),200);
    check(await renew({...updated,source:'in_person_reviewed'}),409);
    assert.deepEqual(check(await renew(updated),200),saved);
    assert.equal(receipt.data.source,'written_record_reviewed');
    check(await req('PATCH',path+'/'+saved.receiptId,manager,{expectedVersion:1,title:'Unexpected edit'}),404);
    check(await req('PATCH',path+'/'+visit.id,manager,{status:'arrived',expectedVersion:visit.version}),200);
    check(await book(pet,'2027-05-16','10:00'),409);
  }finally{
    await app.close();
    const tenantIds=people.map(user=>user.currentTenantId);
    if(tenantIds.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,tenantIds));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenantIds));
      if(moduleId)await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,tenantIds),eq(tenantModules.moduleId,moduleId)));
    }
    for(const person of people.reverse())await cleanupUser(person.id);
    if(moduleId)await cleanupModule(moduleId);
  }
});
