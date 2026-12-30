import assert from 'node:assert/strict';
import {test} from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed manager queue reviews pinned booked eligibility without clearing, contacting, or rescheduling',async()=>{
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
    const house=await mkHouse(), primary=await mkPet(house), sibling=await mkPet(house), other=await mkPet(await mkHouse());
    const date='2027-04-09',start='2027-04-04',queue=path+'/eligibility-desk?start='+start;
    const visit=async(petId:string,startTime:string,title:string)=>check(await post('service_booking',{
      petId,date,startTime,duration:35,staff:'Synthetic private staff',location:'Private location',instruction:'Private handling',followUp:''},title),201);
    const missing=await visit(primary,'10:00','Missing dated proof');
    const expiring=await visit(sibling,'11:00','Expiring dated proof');
    const onHold=await visit(other,'12:00','Later blocked');
    const review=(petId:string,decision:string,effectiveFrom:string,validThrough:string|null)=>post('eligibility_review',{
      petId,decision,effectiveFrom,validThrough,reviewNote:'Private review note'});
    check(await review(sibling,'cleared','2027-04-01','2027-04-11'),201);
    check(await review(other,'hold','2027-04-01',null),201);
    check(await req('GET',queue,member),404);
    assert.deepEqual(check(await req('GET',queue,outsider,undefined,outsider.currentTenantId),200).items,[]);
    const result=await req('GET',queue);
    assert.equal(result.headers['cache-control'],'private, no-store');
    assert.doesNotMatch(result.body,/Private location|Private review note|Private handling|Synthetic private staff/);
    const first=check(result,200).items;
    assert.deepEqual(first.map((row:any)=>[row.visitId,row.code]),[[missing.id,'not_tracked'],[expiring.id,'expiring_after_visit'],[onHold.id,'on_hold']]);
    const submit=(row:any,disposition:string,actor=manager)=>req('POST',path,actor,{kind:'eligibility_desk_receipt',title:'Queue review',
      data:{visitId:row.visitId,visitVersion:row.visitVersion,proof:row.proof,disposition}});
    const waiver=check(await post('waiver_edition',{revision:1,terms:'Private waiver terms'}),201);
    check(await post('household_intake',{householdId:house,waiverId:waiver.id,petIds:JSON.stringify([primary]),
      service:'training',contactName:'Private test contact',contactPhone:'555-010-1234',privateNote:'Private intake content'}),201);
    check(await submit(first[0],'follow_up_required'),409);
    const afterIntake=await req('GET',queue);
    assert.doesNotMatch(afterIntake.body,/Private waiver terms|Private test contact|555-010-1234|Private intake content/);
    assert.equal(check(afterIntake,200).items.find((row:any)=>row.visitId===missing.id).code,'intake_pending');
    check(await submit(first[1],'monitor_expiry',member),403);
    check(await submit(first[2],'monitor_expiry'),409);
    const refreshedExpiry=check(afterIntake,200).items.find((row:any)=>row.visitId===expiring.id);
    const race=await Promise.all([submit(refreshedExpiry,'monitor_expiry'),submit(refreshedExpiry,'monitor_expiry')]);
    assert.deepEqual(race.map(x=>x.statusCode).sort(),[201,409]);
    const receipt=race.find(x=>x.statusCode===201)!.json();
    assert.equal(receipt.data.recordedBy,manager.id);
    const after=check(await req('GET',queue),200).items;
    assert.equal(after.find((row:any)=>row.visitId===expiring.id).reviewed.disposition,'monitor_expiry');
    check(await review(sibling,'hold','2027-04-08',null),201);
    check(await submit(first[1],'follow_up_required'),409);
    const refreshed=check(await req('GET',queue),200).items.find((row:any)=>row.visitId===expiring.id);
    assert.equal(refreshed.code,'on_hold');
    assert.equal(refreshed.reviewed,null);
    check(await submit(refreshed,'follow_up_required'),201);
    check(await req('PATCH',path+'/'+expiring.id,manager,{status:'arrived',expectedVersion:expiring.version}),409);
    assert.notEqual((await req('PATCH',path+'/'+receipt.id,manager,{title:'Changed',expectedVersion:receipt.version})).statusCode,200);
    assert.equal(check(await req('GET',path,member),200).records.some((row:any)=>row.kind==='eligibility_desk_receipt'),false);
    const [stillBooked]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,expiring.id));
    assert.equal(stillBooked.status,'booked');
    assert.equal(stillBooked.version,expiring.version);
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

test('signed Pet service-specific hold blocks exact services and preserves unrelated bookings and global clearance',async()=>{
 await ensureSchemaReady();process.env.SESSION_SECRET||='isolated-pet-service-hold';const [{default:fastify},{default:cookie},{signToken},{registerIndustryOperationsRoutes}]=await Promise.all([import('fastify'),import('@fastify/cookie'),import('../src/lib/auth.js'),import('../src/routes/industry-operations-routes.js')]);const app=fastify();const people:Awaited<ReturnType<typeof createTestUser>>[]=[];let moduleId:string|undefined;
 const create=async()=>{const u=await createTestUser();people.push(u);return u;};
 try{
  const [manager,member,foreign]=await Promise.all([create(),create(),create()]);const t=manager.currentTenantId,mod=await createTestModule('pet-service-manager');moduleId=mod.id;await db.insert(tenantModules).values([{tenantId:t,moduleId,status:'enabled',source:'admin',allowAllMembers:true},{tenantId:foreign.currentTenantId,moduleId,status:'enabled',source:'admin',allowAllMembers:true}]);await db.insert(tenantUsers).values({tenantId:t,userId:member.id,role:'member'});await app.register(cookie);await registerIndustryOperationsRoutes(app);
  const path='/v1/modules/pet-service-manager/industry-operations',req=(method:'GET'|'POST'|'PATCH',url:string,actor=manager,payload?:Record<string,unknown>,workspace=t)=>app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform'})}}),check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=(kind:string,data:Record<string,unknown>,actor=manager,workspace=t)=>req('POST',path,actor,{kind,data,title:kind},workspace);
  const date='2027-04-09',through='2027-04-11',house=check(await post('household',{handoff:''}),201),pet=check(await post('pet_profile',{householdId:house.id,species:'Dog',handling:'PRIVATE'}),201);
  const booking=(serviceType:string|undefined,startTime:string,day=date)=>({petId:pet.id,date:day,startTime,duration:30,staff:'Synthetic worker',location:'PRIVATE',instruction:'',followUp:'',...(serviceType?{serviceType}:{})});
  const prior=check(await post('service_booking',booking('training','09:00')),201),other=check(await post('service_booking',booking('walking','10:00')),201),hold={petId:pet.id,serviceType:'training',from:date,through,reason:'documents_pending'};
  const before=check(await req('GET',path+'/eligibility-desk?start='+date+'&days=1'),200).items.find((e:any)=>e.visitId===prior.id);assert.equal(before.code,'not_tracked');
  check(await post('service_eligibility_hold',hold,member),403);check(await post('service_eligibility_hold',hold,foreign,foreign.currentTenantId),404);
  const race=await Promise.all([post('service_eligibility_hold',hold),post('service_eligibility_hold',hold)]);assert.deepEqual(race.map(r=>r.statusCode).sort(),[201,409]);const saved=race.find(r=>r.statusCode===201)!.json();assert.equal(saved.status,'active');assert.equal(saved.version,1);
  assert.equal(check(await req('GET',path,member),200).records.some((r:any)=>r.kind==='service_eligibility_hold'),false);
  check(await post('eligibility_review',{petId:pet.id,decision:'cleared',effectiveFrom:date,validThrough:'2027-04-30',reviewNote:'General eligibility only'}),201);
  const evidence=check(await req('GET',path+'/eligibility-desk?start='+date+'&days=1'),200).items.find((e:any)=>e.visitId===prior.id);assert.equal(evidence.code,'service_hold');assert.equal(evidence.renewalEligible,false);assert.notEqual(evidence.proof,before.proof);assert.doesNotMatch(JSON.stringify(evidence),/PRIVATE|documents_pending/);
  check(await post('service_booking',booking('training','11:00')),409);check(await post('service_booking',booking(undefined,'11:00')),409);check(await post('service_booking',booking('walking','11:00')),201);check(await post('service_booking',booking('training','11:00','2027-04-12')),201);
  const cls=check(await post('group_class',{classLabel:'Training',date,startTime:'13:00',duration:45,capacity:2,timeZone:'UTC'}),201);check(await post('class_enrollment',{classId:cls.id,petId:pet.id}),409);
  check(await req('PATCH',path+'/'+prior.id,manager,{expectedVersion:prior.version,status:'arrived'}),409);
  check(await req('PATCH',path+'/'+saved.id,member,{expectedVersion:saved.version,status:'released'}),404);check(await req('PATCH',path+'/'+saved.id,manager,{expectedVersion:saved.version,status:'released',data:{...hold,serviceType:'walking'}}),409);
  const released=check(await req('PATCH',path+'/'+saved.id,manager,{expectedVersion:saved.version,status:'released'}),200);assert.deepEqual(released.data,hold);assert.equal(released.version,2);
  check(await post('service_booking',booking('training','12:00')),201);check(await post('class_enrollment',{classId:cls.id,petId:pet.id}),201);
  check(await post('eligibility_review',{petId:pet.id,decision:'hold',effectiveFrom:date,validThrough:null,reviewNote:'General hold still applies'}),201);check(await post('service_booking',booking('walking','14:00')),409);
  const records=check(await req('GET',path),200).records;for(const row of [prior,other]){const actual=records.find((r:any)=>r.id===row.id);assert.equal(actual.version,row.version);assert.equal(actual.status,'booked');}
  const newHouse=check(await post('household',{handoff:''}),201),p1=check(await post('pet_profile',{householdId:newHouse.id,species:'Dog',handling:''}),201),p2=check(await post('pet_profile',{householdId:newHouse.id,species:'Dog',handling:''}),201);
  const blockedAlready=check(await post('service_eligibility_hold',{petId:p2.id,serviceType:'training',from:date,through,reason:'documents_pending'}),201);
  const cohortPath=path+'/household-service-hold',cohort={householdId:newHouse.id,householdVersion:newHouse.version,commandId:'dc04b2cf-be2d-4561-87f7-77b7252b5396',serviceType:'training',from:date,through,reason:'documents_pending',selection:[{petId:p1.id,petVersion:p1.version},{petId:p2.id,petVersion:p2.version}],confirmed:true};
  check(await req('POST',cohortPath,member,cohort),404);check(await req('POST',cohortPath,manager,cohort),409);
  assert.equal(check(await req('GET',path),200).records.some((r:any)=>r.kind==='service_eligibility_hold'&&r.data.petId===p1.id),false);
  check(await req('PATCH',path+'/'+blockedAlready.id,manager,{expectedVersion:blockedAlready.version,status:'released'}),200);
  const batch=check(await req('POST',cohortPath,manager,cohort),200).receipt;assert.equal(batch.entries.length,2);assert.deepEqual(check(await req('POST',cohortPath,manager,cohort),200).receipt,batch);
  check(await req('POST',cohortPath,manager,{...cohort,serviceType:'walking'}),409);
  for(const e of batch.entries){check(await post('service_booking',{...booking('training','15:00'),petId:e.petId}),409);check(await post('service_booking',{...booking('walking','15:00'),petId:e.petId,staff:'Separate '+e.petId}),201);}
  const firstHold=batch.entries[0];check(await req('PATCH',path+'/'+firstHold.holdId,manager,{expectedVersion:1,status:'released'}),200);
  assert.deepEqual(check(await req('GET',cohortPath+'/receipt?commandId='+cohort.commandId),200).receipt,batch);
  check(await post('service_booking',{...booking('training','16:00'),petId:firstHold.petId}),201);check(await post('service_booking',{...booking('training','16:00'),petId:batch.entries[1].petId}),409);
  const releasePath=cohortPath+'/release',releaseInput={householdId:newHouse.id,householdVersion:newHouse.version,serviceType:'training',commandId:'6b9f943b-8f10-4899-a3ab-b93af06f1a7e',selection:[{petId:batch.entries[1].petId,petVersion:batch.entries[1].petVersion,holdId:batch.entries[1].holdId,holdVersion:1,disposition:'documents_reviewed'}],confirmed:true};
  check(await req('POST',releasePath,member,releaseInput),404);
  check(await req('POST',releasePath,manager,{...releaseInput,selection:[{...releaseInput.selection[0],disposition:'operational_review_complete'}]}),409);
  check(await post('service_booking',{...booking('training','16:00'),petId:batch.entries[1].petId}),409);
  const releaseReceipt=check(await req('POST',releasePath,manager,releaseInput),200).receipt;assert.equal(releaseReceipt.entries[0].releasedVersion,2);
  assert.deepEqual(check(await req('POST',releasePath,manager,releaseInput),200).receipt,releaseReceipt);
  check(await req('POST',releasePath,manager,{...releaseInput,commandId:'b04d8adb-60ce-4355-b794-607afc92b9fd'}),409);
  check(await post('service_booking',{...booking('training','17:00'),petId:batch.entries[1].petId}),201);
  assert.deepEqual(check(await req('GET',cohortPath+'/receipt?commandId='+cohort.commandId),200).receipt,batch);


 }finally{await app.close();const ids=people.map(p=>p.currentTenantId);if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));if(moduleId)await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));}for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);}
});
