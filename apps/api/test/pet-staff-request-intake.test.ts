import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed staff intake pins an exact Pet booking while authorizing no booking, bill, or owner access',async()=>{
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
    const unrelated=await post('household','Different household',{handoff:''});
    const pet=await post('pet_profile','Synthetic Moss',{householdId:household.id,species:'Dog',handling:'PRIVATE handling'});
    const visit=await post('service_booking','Synthetic booking',{petId:pet.id,date:'2027-06-10',startTime:'09:00',
      duration:30,staff:'PRIVATE schedule staff',location:'PRIVATE address',instruction:'PRIVATE note',followUp:''});
    const terms={householdId:household.id,petId:pet.id,visitId:visit.id,visitVersion:visit.version,
      requestType:'alternate_time',source:'in_person_verified',preferredDate:'2027-06-12',preferredWindow:'afternoon',staffVerified:true};
    const send=(data:Record<string,unknown>=terms,actor=manager,tenant=tenantId)=>
      req('POST',ops,actor,{kind:'staff_request_intake',title:'Staff-recorded request',data},tenant);
    check(await send(terms,viewer),403);
    check(await send(terms,otherManager,otherManager.currentTenantId),404);
    check(await send({...terms,householdId:unrelated.id}),404);
    check(await send({...terms,visitVersion:visit.version+1}),409);
    check(await send({...terms,staffVerified:false}),400);
    check(await send({...terms,source:'owner_login'}),400);
    check(await send({...terms,preferredDate:'2027-07-01'}),409);
    check(await send({...terms,recordedAt:'2027-06-10T10:00:00Z'}),409);
    const race=await Promise.all([send(),send()]);
    assert.deepEqual(race.map(r=>r.statusCode).sort(),[201,409]);
    const recorded=race.find(r=>r.statusCode===201)!.json();
    assert.equal(recorded.status,'pending');
    assert.equal(recorded.data.recordedBy,manager.id);
    assert.equal(recorded.data.originalDate,'2027-06-10');
    assert.doesNotMatch(JSON.stringify(recorded.data),/PRIVATE|phone|email|address|ownerId/);
    assert.equal(check(await req('GET',ops,viewer),200).records.some((row:any)=>row.kind==='staff_request_intake'),false);
    const choose=(status='follow_up_reviewed',extra:Record<string,unknown>={})=>req('PATCH',ops+'/'+recorded.id,manager,{
      status,expectedVersion:recorded.version,data:{reviewReason:'staff_follow_up_needed',...extra}});
    check(await choose('follow_up_reviewed',{preferredWindow:'morning'}),409);
    check(await choose('follow_up_reviewed',{reviewedBy:viewer.id}),409);
    const twice=await Promise.all([choose(),choose()]);
    assert.deepEqual(twice.map(r=>r.statusCode).sort(),[200,409]);
    const reviewed=twice.find(r=>r.statusCode===200)!.json();
    assert.equal(reviewed.status,'follow_up_reviewed');
    assert.equal(reviewed.data.reviewedBy,manager.id);
    assert.doesNotMatch(JSON.stringify(reviewed),/accepted|application secure link|billed|confirmed/);
    check(await req('PATCH',ops+'/'+reviewed.id,manager,{title:'Rewrite',expectedVersion:reviewed.version}),409);
    const [original]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,visit.id));
    assert.equal(original.version,visit.version);
    assert.equal(original.status,'booked');
    const safety=check(await send({...terms,requestType:'previsit_safety_review',preferredDate:null,preferredWindow:null}),201);
    await patch(visit,{status:'cancelled'});
    check(await req('PATCH',ops+'/'+safety.id,manager,{status:'declined',expectedVersion:safety.version,
      data:{reviewReason:'not_proceeding'}}),409);
    const closed=await patch(safety,{status:'closed_stale',data:{reviewReason:'booking_changed'}});
    assert.equal(closed.status,'closed_stale');
    assert.equal(closed.data.visitVersion,visit.version);
    const secondVisit=await post('service_booking','Second synthetic booking',{petId:pet.id,date:'2027-06-13',startTime:'09:00',duration:30,staff:'PRIVATE',location:'PRIVATE',instruction:'',followUp:''});
    const secondTerms={...terms,visitId:secondVisit.id,visitVersion:secondVisit.version,preferredDate:'2027-06-14'};
    const pendingTime=check(await send(secondTerms),201),pendingSafety=check(await send({...secondTerms,requestType:'previsit_safety_review',preferredDate:null,preferredWindow:null}),201);
    const selected=[pendingTime,pendingSafety].map(r=>({requestId:r.id,requestVersion:r.version,visitId:secondVisit.id,visitVersion:secondVisit.version+1})),endpoint=ops+'/stale-request-batch';
    check(await req('POST',endpoint+'/preview',manager,{selected}),409);
    const terminal=await patch(secondVisit,{status:'cancelled'});
    // Even ambiguous retained timing evidence must keep this cohort out of generic closure.
    const [linked]=await db.insert(moduleWorkflowItems).values({tenantId,moduleSlug:'pet-service-manager',itemType:'industry_v1:request_slot_apply_receipt',status:'recorded',title:'Synthetic ambiguous timing evidence',createdByUserId:manager.id,data:{requestId:pendingTime.id}}).returning();
    check(await req('POST',endpoint+'/preview',manager,{selected}),409);
    await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,linked.id));
    const view=check(await req('POST',endpoint+'/preview',manager,{selected}),200);assert.equal(view.entries.length,2);assert.doesNotMatch(JSON.stringify(view),/PRIVATE|householdId/);
    const cmd={selected,commandId:randomUUID(),reviewDigest:view.reviewDigest,confirmed:true};
    assert.ok([403,404].includes((await req('POST',endpoint,viewer,cmd)).statusCode));check(await req('POST',endpoint,otherManager,cmd,otherManager.currentTenantId),404);
    check(await req('POST',endpoint,manager,{...cmd,selected:[selected[0],{...selected[1],requestVersion:2}]}),409);
    const afterRefusal=check(await req('GET',ops),200).records;assert.equal(afterRefusal.filter((r:any)=>selected.some(s=>s.requestId===r.id)&&r.status==='pending').length,2);
    const writes=await Promise.all([req('POST',endpoint,manager,cmd),req('POST',endpoint,manager,cmd)]),recordedBatch=check(writes[0],200);assert.deepEqual(check(writes[1],200),recordedBatch);
    assert.equal(recordedBatch.receipt.entries.length,2);
    assert.deepEqual(check(await req('GET',endpoint+'/receipt?commandId='+cmd.commandId),200),recordedBatch);
    check(await req('POST',endpoint,manager,{...cmd,reviewDigest:'0'.repeat(64)}),409);
    const terminalRecord=check(await req('GET',ops),200).records.find((r:any)=>r.id===terminal.id);assert.deepEqual(terminalRecord,terminal);
    // Changed verified preference replaces ordinary pending timing intake without
    // moving the original booked visit or carrying over any owner/review evidence.
    const amendVisit=await post('service_booking','Third synthetic booking',{petId:pet.id,date:'2027-06-16',startTime:'09:00',duration:30,staff:'PRIVATE',location:'PRIVATE',instruction:'',followUp:''});
    const originalTiming=check(await send({...terms,visitId:amendVisit.id,visitVersion:amendVisit.version,preferredDate:'2027-06-17'}),201);
    const amendPath=ops+'/staff-timing-amendment',amend={requestId:originalTiming.id,requestVersion:originalTiming.version,visitId:amendVisit.id,visitVersion:amendVisit.version,petId:pet.id,petVersion:pet.version,householdId:household.id,householdVersion:household.version,commandId:randomUUID(),preferredDate:'2027-06-18',preferredWindow:'morning',source:'in_person_verified',confirmed:true};
    assert.ok([403,404].includes((await req('POST',amendPath,viewer,amend)).statusCode));
    check(await req('POST',amendPath,manager,{...amend,preferredDate:'2027-07-20'}),409);
    const [existingReview]=await db.insert(moduleWorkflowItems).values({tenantId,moduleSlug:'pet-service-manager',itemType:'industry_v1:request_slot_review',status:'recorded',title:'Synthetic linked review',createdByUserId:manager.id,data:{requestId:originalTiming.id}}).returning();
    check(await req('POST',amendPath,manager,amend),409);
    await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,existingReview.id));
    const exact=check(await req('POST',amendPath,manager,amend),200).receipt;
    assert.equal(exact.currentReplacementStatus,'pending');assert.deepEqual(check(await req('POST',amendPath,manager,amend),200).receipt,exact);
    assert.deepEqual(check(await req('GET',amendPath+'/receipt?requestId='+amend.requestId),200).receipt,exact);
    const nextRows=check(await req('GET',ops),200).records;
    const obsolete=nextRows.find((r:any)=>r.id===originalTiming.id),revised=nextRows.find((r:any)=>r.id===exact.replacementId);
    assert.equal(obsolete.status,'declined');assert.equal(obsolete.data.preferredDate,'2027-06-17');assert.equal(revised.status,'pending');assert.equal(revised.data.preferredDate,'2027-06-18');
    assert.deepEqual(nextRows.find((r:any)=>r.id===amendVisit.id),amendVisit);
    check(await req('POST',amendPath,manager,{...amend,requestId:revised.id,requestVersion:revised.version,commandId:randomUUID(),preferredDate:'2027-06-19'}),409);
    check(await req('POST',amendPath,manager,{...amend,preferredDate:'2027-06-19'}),409);
    // PET-05 internal new-service intake does not require an existing visit or household grant.
    const newPath=ops+'/staff-new-visit',today=new Date().toISOString().slice(0,10),when=new Date(Date.now()+3*86400000).toISOString().slice(0,10),through=new Date(Date.now()+30*86400000).toISOString().slice(0,10);
    const qualification=await post('worker_qualification',manager.name,{workerId:manager.id,effectiveFrom:today,validThrough:through});
    const newRequest={action:'record',commandId:randomUUID(),confirmed:true,householdId:household.id,householdVersion:household.version,petId:pet.id,petVersion:pet.version,serviceType:'walking',preferredDate:when,preferredTime:'10:00',source:'phone'};
    assert.ok([403,404].includes((await req('POST',newPath,viewer,newRequest)).statusCode));
    check(await req('POST',newPath,manager,{...newRequest,householdId:unrelated.id}),409);
    const intake=check(await req('POST',newPath,manager,newRequest),200).request;assert.equal(intake.status,'pending');assert.equal(intake.booking,null);
    assert.deepEqual(check(await req('POST',newPath,manager,newRequest),200).request,intake);
    check(await req('POST',newPath,manager,{...newRequest,commandId:randomUUID()}),409);
    assert.equal(check(await req('GET',newPath+'?commandId='+newRequest.commandId),200).requests[0].id,intake.id);
    const hoursData={qualificationId:qualification.id,qualificationVersion:qualification.version,workerId:manager.id,from:when,through,weekdayMask:127,opens:'08:00',closes:'17:00'};
    const hours=await post('worker_availability','Synthetic hours',hoursData);
    const conflict=await post('service_booking','Synthetic conflicting visit',{petId:pet.id,serviceType:'walking',date:when,startTime:'10:00',duration:30,staff:manager.name,workerQualificationId:qualification.id,location:'Synthetic location',instruction:'',followUp:''});
    const book={action:'book',requestId:intake.id,requestVersion:intake.version,commandId:randomUUID(),confirmed:true,title:'Synthetic requested visit',duration:30,qualificationId:qualification.id,qualificationVersion:qualification.version,roomId:null,roomVersion:null,location:'Synthetic location',instruction:'Private staff note'};
    check(await req('POST',newPath,manager,book),409);
    assert.equal(check(await req('GET',newPath+'?requestId='+intake.id),200).requests[0].status,'pending');
    const availabilityInput={requestId:intake.id,requestVersion:intake.version,title:book.title,duration:book.duration,roomId:null,roomVersion:null,location:book.location,instruction:book.instruction,timeZone:'UTC',workers:[{qualificationId:qualification.id,qualificationVersion:qualification.version}]};
    assert.equal(check(await req('POST',newPath+'/availability',manager,availabilityInput),200).options.length,0);
    await patch(conflict,{status:'cancelled'});
    const options=check(await req('POST',newPath+'/availability',manager,availabilityInput),200).options;assert.equal(options.length,1);assert.equal(options[0].startTime,'10:00');
    const reviewedBook={...book,workingHoursReview:{timeZone:'UTC',reviewDigest:options[0].reviewDigest}};
    await patch(hours,{status:'released'});check(await req('POST',newPath,manager,reviewedBook),409);
    await post('worker_availability','Synthetic replacement hours',hoursData);check(await req('POST',newPath,manager,reviewedBook),409);
    const freshOptions=check(await req('POST',newPath+'/availability',manager,availabilityInput),200).options;assert.equal(freshOptions.length,1);
    const freshBook={...reviewedBook,workingHoursReview:{timeZone:'UTC',reviewDigest:freshOptions[0].reviewDigest}};
    const booked=check(await req('POST',newPath,manager,freshBook),200).request;assert.equal(booked.status,'booked');assert.equal(booked.booking.date,when);assert.equal(booked.booking.startTime,'10:00');assert.deepEqual(check(await req('POST',newPath,manager,freshBook),200).request,booked);
    check(await req('POST',newPath,manager,{...freshBook,duration:45}),409);
    const [nativeBooked]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,booked.booking.id));assert.equal(nativeBooked.data.packageId,null);assert.equal(nativeBooked.data.workerQualificationId,qualification.id);assert.equal(nativeBooked.data.petId,pet.id);
    const rejected=check(await req('POST',newPath,manager,{...newRequest,commandId:randomUUID(),preferredTime:'11:00'}),200).request;
    const decline={action:'decline',requestId:rejected.id,requestVersion:rejected.version,commandId:randomUUID(),confirmed:true,reason:'schedule_unavailable'};
    const refused=check(await req('POST',newPath,manager,decline),200).request;assert.equal(refused.status,'declined');assert.equal(refused.booking,null);
    // A verified changed preference supersedes only the original pending request.
    const toRevise=check(await req('POST',newPath,manager,{...newRequest,commandId:randomUUID(),preferredTime:'12:00'}),200).request;
    const revise={action:'amend',requestId:toRevise.id,requestVersion:toRevise.version,commandId:randomUUID(),confirmed:true,serviceType:'in_home',preferredDate:when,preferredTime:'13:00',source:'in_person'};
    check(await req('POST',newPath,manager,{...revise,serviceType:'walking',preferredTime:'12:00'}),409);
    const superseded=check(await req('POST',newPath,manager,revise),200).request;assert.equal(superseded.status,'superseded');assert.equal(superseded.preferredTime,'12:00');assert.equal(superseded.booking,null);
    assert.deepEqual(check(await req('POST',newPath,manager,revise),200).request,superseded);
    check(await req('POST',newPath,manager,{...revise,preferredTime:'14:00'}),409);
    check(await req('POST',newPath,manager,{...book,requestId:toRevise.id,requestVersion:toRevise.version,commandId:randomUUID()}),409);
    const amendedIntake=check(await req('GET',newPath+'?requestId='+superseded.replacement.id),200).requests[0];assert.equal(amendedIntake.status,'pending');assert.equal(amendedIntake.supersedes.id,toRevise.id);assert.equal(amendedIntake.preferredTime,'13:00');assert.equal(amendedIntake.serviceType,'in_home');assert.equal(amendedIntake.booking,null);
    check(await req('POST',newPath,manager,{...revise,requestId:amendedIntake.id,requestVersion:amendedIntake.version,commandId:randomUUID(),preferredTime:'14:00'}),409);
    const liveRevision=check(await req('POST',newPath,manager,{...book,requestId:amendedIntake.id,requestVersion:amendedIntake.version,commandId:randomUUID(),title:'Synthetic revised service'}),200).request;
    assert.equal(liveRevision.status,'booked');assert.equal(liveRevision.booking.startTime,'13:00');
    assert.equal(check(await req('GET',newPath+'?requestId='+toRevise.id),200).requests[0].replacement.status,'booked');
    const additionalPet=await post('pet_profile','Synthetic second pet',{householdId:household.id,species:'Dog',handling:''});
    const cohortPath=newPath+'/household',cohort={householdId:household.id,householdVersion:household.version,commandId:randomUUID(),pets:[{petId:pet.id,petVersion:pet.version,intakeCommandId:randomUUID()},{petId:additionalPet.id,petVersion:additionalPet.version,intakeCommandId:randomUUID()}],serviceType:'walking',preferredDate:when,preferredTime:'15:00',source:'phone',confirmed:true};
    check(await req('POST',cohortPath,manager,{...cohort,pets:[cohort.pets[0],{...cohort.pets[1],petVersion:cohort.pets[1].petVersion+1}]}),409);
    assert.equal(check(await req('GET',newPath+'?commandId='+cohort.pets[0].intakeCommandId),200).requests.length,0);
    assert.ok([403,404].includes((await req('POST',cohortPath,viewer,cohort)).statusCode));
    const recordedCohort=check(await req('POST',cohortPath,manager,cohort),200).receipt;assert.equal(recordedCohort.entries.length,2);
    assert.deepEqual(check(await req('POST',cohortPath,manager,cohort),200).receipt,recordedCohort);
    assert.deepEqual(check(await req('GET',cohortPath+'/receipt?commandId='+cohort.commandId,manager),200).receipt,recordedCohort);
    check(await req('POST',cohortPath,manager,{...cohort,preferredTime:'16:00'}),409);
    for(const e of recordedCohort.entries){const current=check(await req('GET',newPath+'?requestId='+e.requestId,manager),200).requests[0];assert.equal(current.status,'pending');assert.equal(current.petId,e.petId);assert.equal(current.booking,null);}
    const secondWorker=await create();await db.insert(tenantUsers).values({tenantId,userId:secondWorker.id,role:'member'});
    // Distinct qualified worker identities must support concurrent bookings
    // even when their display names are identical.
    assert.notEqual(secondWorker.id,manager.id);assert.equal(secondWorker.name,manager.name);
    const secondQual=await post('worker_qualification',secondWorker.name,{workerId:secondWorker.id,effectiveFrom:today,validThrough:through});
    const secondHours=await post('worker_availability','Second synthetic hours',{...hoursData,workerId:secondWorker.id,qualificationId:secondQual.id,qualificationVersion:secondQual.version});
    const multiBookPath=newPath+'/household/book',multiBookReview={householdId:household.id,householdVersion:household.version,timeZone:'UTC',duration:20,title:'Synthetic household visit',location:'Synthetic location',instruction:'',selection:recordedCohort.entries.map((entry:any,i:number)=>({requestId:entry.requestId,requestVersion:1,commandId:randomUUID(),qualificationId:i===0?qualification.id:secondQual.id,qualificationVersion:i===0?qualification.version:secondQual.version}))};
    check(await req('POST',multiBookPath+'/preview',manager,{...multiBookReview,selection:[multiBookReview.selection[0],{...multiBookReview.selection[1],qualificationId:qualification.id}]}),400);
    const initialMultiReview=check(await req('POST',multiBookPath+'/preview',manager,multiBookReview),200);
    await patch(secondHours,{status:'released'});
    const oldMultiCommand={commandId:randomUUID(),reviewDigest:initialMultiReview.reviewDigest,review:multiBookReview,confirmed:true};
    check(await req('POST',multiBookPath,manager,oldMultiCommand),409);
    for(const e of recordedCohort.entries)assert.equal(check(await req('GET',newPath+'?requestId='+e.requestId,manager),200).requests[0].status,'pending');
    await post('worker_availability','Revised second synthetic hours',{...hoursData,workerId:secondWorker.id,qualificationId:secondQual.id,qualificationVersion:secondQual.version});
    const multiPreview=check(await req('POST',multiBookPath+'/preview',manager,multiBookReview),200),multiCommand={...oldMultiCommand,reviewDigest:multiPreview.reviewDigest};
    const multiReceipt=check(await req('POST',multiBookPath,manager,multiCommand),200).receipt;assert.equal(multiReceipt.entries.length,2);assert.deepEqual(check(await req('POST',multiBookPath,manager,multiCommand),200).receipt,multiReceipt);
    for(const e of multiReceipt.entries){const current=check(await req('GET',newPath+'?requestId='+e.requestId,manager),200).requests[0];assert.equal(current.status,'booked');assert.equal(current.booking.id,e.bookingId);assert.equal(current.booking.startTime,'15:00');}

    const publicRows=check(await req('GET',ops),200).records;assert.equal(publicRows.some((r:any)=>r.kind==='private_staff_new_visit_intake'),false);assert.equal(publicRows.filter((r:any)=>r.kind==='service_booking'&&r.title==='Synthetic requested visit').length,1);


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
