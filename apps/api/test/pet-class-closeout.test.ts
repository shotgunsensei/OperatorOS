import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {and,eq,inArray} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('actual manager bulk class closeout records explicit outcomes, rolls back native failures and recovers the exact receipt',async()=>{
 await ensureSchemaReady();const app=fastify(),people:Awaited<ReturnType<typeof createTestUser>>[]=[];
 const create=async()=>{const user=await createTestUser();people.push(user);return user;};let moduleId:string|undefined;
 try{
  const manager=await create(),staff=await create(),foreign=await create();
  const tenant=manager.currentTenantId,mod=await createTestModule('pet-service-manager');moduleId=mod.id;
  await db.insert(tenantModules).values([{tenantId:tenant,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:false},
   {tenantId:foreign.currentTenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true}]);
  await db.insert(tenantUsers).values({tenantId:tenant,userId:staff.id,role:'member'});
  await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:manager.id,moduleId:mod.id,accessLevel:'manager'},
   {tenantId:tenant,userId:staff.id,moduleId:mod.id,accessLevel:'user'}]);
  await app.register(cookie);await registerIndustryOperationsRoutes(app);
  const base='/v1/modules/pet-service-manager/industry-operations',path=base+'/class-closeout';
  const call=(method:'GET'|'POST'|'PATCH',url:string,a=manager,payload?:Record<string,unknown>,workspace=tenant)=>
   app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({userId:a.id,email:a.email,role:a.role,tokenVersion:a.tokenVersion,sessionType:'platform'})}});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await call('POST',base,manager,{kind,title,data}),201);
  const patch=async(row:any,payload:Record<string,unknown>)=>check(await call('PATCH',base+'/'+row.id,manager,{expectedVersion:row.version,...payload}),200);
  const ordinary=async()=>check(await call('GET',base),200).records as any[];
  const house=await post('household','Synthetic household',{handoff:'PRIVATE not for closeout preview'});
  const pets=[];for(let i=0;i<4;i++)pets.push(await post('pet_profile','Synthetic pet '+i,{householdId:house.id,species:'Dog',handling:'Synthetic handling'}));
  const date=new Date(Date.now()-2*86400000).toISOString().slice(0,10);
  const series=await post('class_series','Synthetic group',{classLabel:'Synthetic group',startsOn:date,startTime:'09:00',duration:45,capacity:3,sessions:2,timeZone:'UTC'});
  await patch(series,{status:'published'});
  const [session,future]=(await ordinary()).filter(r=>r.kind==='group_class'&&r.data.seriesId===series.id).sort((a,b)=>a.data.date.localeCompare(b.data.date));
  const seats=[];for(const p of pets.slice(0,3))seats.push(await post('class_enrollment','Native seat',{classId:session.id,petId:p.id}));
  const waiting=await post('class_waitlist','Native waitlist',{classId:session.id,petId:pets[3].id});
  const attended=await patch(seats[0],{status:'attended'});
  const query=(p:Record<string,unknown>)=>'?'+new URLSearchParams(Object.entries(p).map(([k,v])=>[k,String(v)]));
  const pin={classId:session.id,classVersion:session.version};
  const preview=async()=>check(await call('GET',path+'/preview'+query(pin)),200);
  const beforeArrival=await preview(),first=beforeArrival.seats[0];
  const [member]=await db.select().from(tenantUsers).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,staff.id)));
  const stamp=(offset:number)=>new Date(Date.parse(session.data.startsAtUtc)+offset*60_000).toISOString();
  // Synthetic immutable history uses the exact native arrival/claim/ack shapes
  // from the independently signed trainer check-in route. The class is already over.
  const [claim]=await db.insert(moduleWorkflowItems).values({tenantId:tenant,moduleSlug:'pet-service-manager',itemType:'industry_v1:private_class_staffing',title:'Internal trainer claim',status:'confirmed',createdByUserId:manager.id,data:{...pin,workerId:staff.id,qualificationId:randomUUID(),qualificationVersion:1,recordedAt:stamp(-90)}}).returning();
  await db.insert(moduleWorkflowItems).values({tenantId:tenant,moduleSlug:'pet-service-manager',itemType:'industry_v1:private_class_staffing_response',title:'Internal trainer response',status:'recorded',createdByUserId:staff.id,data:{...pin,staffingId:claim.id,membershipId:member.id,decision:'acknowledged',recordedAt:stamp(-80)}});
  const [witness]=await db.insert(moduleWorkflowItems).values({tenantId:tenant,moduleSlug:'pet-service-manager',itemType:'industry_v1:private_class_reservation_arrival',title:'Internal observed arrival',status:'recorded',createdByUserId:staff.id,data:{...pin,staffingId:claim.id,membershipId:member.id,reservationId:first.seatId,reservationVersion:first.version,recordedAt:stamp(-5)}}).returning();
  const review=await preview();assert.equal(review.seats.length,2);assert.equal(review.withdrawn,1);assert.doesNotMatch(JSON.stringify(review),/PRIVATE|staffingId|membershipId|workerId/);
  assert.notEqual(review.reviewDigest,beforeArrival.reviewDigest);
  assert.deepEqual(review.seats[0].arrival,{state:'recorded',recordedAt:stamp(-5)});
  assert.deepEqual(review.seats[1].arrival,{state:'none',recordedAt:null});

  check(await call('GET',path+'/preview'+query({classId:future.id,classVersion:future.version})),409);
  check(await call('GET',path+'/preview'+query(pin),staff),404);
  check(await call('GET',path+'/preview'+query(pin),foreign,undefined,foreign.currentTenantId),404);
  const command=(v:any)=>({...pin,reviewDigest:v.reviewDigest,commandId:randomUUID(),confirmed:true,
   choices:v.seats.map((s:any,i:number)=>({seatId:s.seatId,version:s.version,outcome:i===0?'attended':'no_show'}))});
  const initial=command(review);
  check(await call('POST',path,manager,command(beforeArrival)),409);
  check(await call('POST',path,manager,{...initial,choices:initial.choices.map((c:any)=>({...c,outcome:'no_show'}))}),409);
  await db.update(moduleWorkflowItems).set({data:{...witness.data,reservationVersion:first.version+1}}).where(eq(moduleWorkflowItems.id,witness.id));
  const uncertain=await preview();assert.deepEqual(uncertain.seats[0].arrival,{state:'unverified',recordedAt:null});
  check(await call('POST',path,manager,initial),409);
  await db.update(moduleWorkflowItems).set({data:witness.data}).where(eq(moduleWorkflowItems.id,witness.id));

  check(await call('POST',path,manager,{...initial,choices:initial.choices.slice(0,1)}),409);
  const stale=review.seats[0];await db.update(moduleWorkflowItems).set({version:stale.version+1}).where(eq(moduleWorkflowItems.id,stale.seatId));
  check(await call('POST',path,manager,initial),409);
  await db.update(moduleWorkflowItems).set({version:stale.version}).where(eq(moduleWorkflowItems.id,stale.seatId));
  // The second native parser fails after the first attendance attempt. Entire transaction rolls back.
  const last=review.seats[1],original=(await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,last.seatId)))[0];
  await db.update(moduleWorkflowItems).set({data:{...original.data,invalidSyntheticField:true}}).where(eq(moduleWorkflowItems.id,last.seatId));
  const damaged=command(await preview());const failure=await call('POST',path,manager,damaged);assert.ok([400,409].includes(failure.statusCode),failure.body);
  const unchanged=(await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,stale.seatId)))[0];
  assert.equal(unchanged.status,'reserved');assert.equal(unchanged.version,stale.version);
  await db.update(moduleWorkflowItems).set({data:original.data}).where(eq(moduleWorkflowItems.id,last.seatId));
  const before=await ordinary(),final=command(await preview());
  check(await call('POST',path,staff,final),404);
  const saved=check(await call('POST',path,manager,final),200).receipt;
  assert.equal(saved.classCompletedVersion,session.version+1);assert.equal(saved.withdrawn,1);assert.deepEqual(saved.choices,final.choices);
  assert.deepEqual(check(await call('POST',path,manager,final),200).receipt,saved);
  const receiptUrl=path+'/receipt'+query({...pin,reviewDigest:final.reviewDigest,commandId:final.commandId});
  assert.deepEqual(check(await call('GET',receiptUrl),200).receipt,saved);
  assert.deepEqual(check(await call('GET',path+'/history'+query({...pin,classVersion:session.version+1})),200).receipt,saved);
  check(await call('POST',path,manager,{...final,choices:final.choices.map((c:any)=>({...c,outcome:'attended'}))}),409);
  check(await call('GET',receiptUrl,staff),404);
  const after=await ordinary();
  assert.deepEqual(after.find(r=>r.id===attended.id),before.find(r=>r.id===attended.id));
  assert.deepEqual(after.find(r=>r.id===future.id),before.find(r=>r.id===future.id));
  for(const c of final.choices){const old=before.find(r=>r.id===c.seatId),row=after.find(r=>r.id===c.seatId);assert.equal(row.status,c.outcome);assert.equal(row.version,old.version+1);assert.deepEqual(row.data,old.data);}
  assert.equal(after.find(r=>r.id===waiting.id).status,'withdrawn');assert.equal(after.find(r=>r.id===session.id).status,'completed');
  const changed=new Set([session.id,waiting.id,...final.choices.map((c:any)=>c.seatId)]);
  assert.deepEqual(after.filter(r=>!changed.has(r.id)).sort((a,b)=>a.id.localeCompare(b.id)),before.filter(r=>!changed.has(r.id)).sort((a,b)=>a.id.localeCompare(b.id)));
  const all=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,tenant));assert.equal(all.filter(r=>r.itemType==='industry_v1:private_class_closeout_receipt').length,1);
  const interruptedClass=await post('group_class','Interrupted class',{classLabel:'Interrupted class',date,startTime:'13:00',duration:45,capacity:2,timeZone:'UTC'}),interruptPin={classId:interruptedClass.id,classVersion:interruptedClass.version};
  const iSeats=[];for(const pet of pets.slice(0,2))iSeats.push(await post('class_enrollment','Interrupted seat',{classId:interruptedClass.id,petId:pet.id}));
  const iStamp=(offset:number)=>new Date(Date.parse(interruptedClass.data.startsAtUtc)+offset*60000).toISOString();
  const [iClaim]=await db.insert(moduleWorkflowItems).values({tenantId:tenant,moduleSlug:'pet-service-manager',itemType:'industry_v1:private_class_staffing',title:'Internal trainer claim',status:'confirmed',createdByUserId:manager.id,data:{...interruptPin,workerId:staff.id,qualificationId:randomUUID(),qualificationVersion:1,recordedAt:iStamp(-90)}}).returning();
  await db.insert(moduleWorkflowItems).values({tenantId:tenant,moduleSlug:'pet-service-manager',itemType:'industry_v1:private_class_staffing_response',title:'Internal trainer response',status:'recorded',createdByUserId:staff.id,data:{...interruptPin,staffingId:iClaim.id,membershipId:member.id,decision:'acknowledged',recordedAt:iStamp(-80)}});
  const [started]=await db.insert(moduleWorkflowItems).values({tenantId:tenant,moduleSlug:'pet-service-manager',itemType:'industry_v1:private_class_activity_observation',title:'Actual start',status:'recorded',createdByUserId:staff.id,data:{...interruptPin,staffingId:iClaim.id,membershipId:member.id,commandId:randomUUID(),ordinal:1,previousId:null,activity:'started',recordedAt:iStamp(1)}}).returning();
  await db.insert(moduleWorkflowItems).values({tenantId:tenant,moduleSlug:'pet-service-manager',itemType:'industry_v1:private_class_activity_observation',title:'Actual early stop',status:'recorded',createdByUserId:staff.id,data:{...interruptPin,staffingId:iClaim.id,membershipId:member.id,commandId:randomUUID(),ordinal:2,previousId:started.id,activity:'ended_early',reason:'operational_limit',recordedAt:iStamp(10)}});
  check(await call('GET',path+'/preview'+query(interruptPin)),409);
  const iReview=check(await call('GET',path+'/interrupted-preview'+query(interruptPin)),200);assert.equal(iReview.interrupted,true);assert.equal(iReview.seats.length,2);assert.ok(iReview.seats.every((s:any)=>s.interruption==='class_interrupted'));
  const iCommand={...interruptPin,reviewDigest:iReview.reviewDigest,commandId:randomUUID(),interrupted:true,confirmed:true,choices:iReview.seats.map((s:any,i:number)=>({seatId:s.seatId,version:s.version,outcome:i===0?'attended':'cancelled'}))};
  check(await call('POST',path,manager,{...iCommand,interrupted:undefined}),400);
  const iReceipt=check(await call('POST',path,manager,iCommand),200).receipt;assert.equal(iReceipt.interrupted,true);assert.deepEqual(iReceipt.choices,iCommand.choices);assert.deepEqual(check(await call('POST',path,manager,iCommand),200).receipt,iReceipt);
  const releasedSeat=iReceipt.choices.find((c:any)=>c.outcome==='cancelled');const [actualSeat]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,releasedSeat.seatId));assert.equal(actualSeat.status,'cancelled');
  const later=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
  const replacementSession=await post('group_class','Later interrupted class',{classLabel:'Interrupted class',date:later,startTime:'13:00',duration:45,capacity:2,timeZone:'UTC'});
  const terms={sourceEnrollmentId:actualSeat.id,targetClassId:replacementSession.id,reason:'interrupted_service_recovery'};
  check(await call('POST',base,staff,{kind:'class_makeup',title:'Unauthorized',data:terms}),403);
  const wrong=await call('POST',base,manager,{kind:'class_makeup',title:'Incorrect no-show recovery',data:{...terms,reason:'service_recovery'}});assert.ok([400,409].includes(wrong.statusCode),wrong.body);
  const ordinaryClass=await post('group_class','Earlier ordinary class',{classLabel:'Interrupted class',date,startTime:'15:00',duration:45,capacity:2,timeZone:'UTC'});
  const ordinarySeat=await post('class_enrollment','Ordinary seat',{classId:ordinaryClass.id,petId:pets[3].id});
  await patch(ordinarySeat,{status:'cancelled'});await patch(ordinaryClass,{status:'completed'});
  const unsupported=await call('POST',base,manager,{kind:'class_makeup',title:'No verified interruption',data:{...terms,sourceEnrollmentId:ordinarySeat.id}});assert.ok([400,409].includes(unsupported.statusCode),unsupported.body);
  const reviewMakeup=await post('class_makeup','Interrupted service recovery',terms);
  const issued=await patch(reviewMakeup,{status:'approved'});
  const records=await ordinary();assert.equal(records.find(r=>r.id===issued.data.enrollmentId).status,'reserved');
  assert.equal(records.find(r=>r.id===actualSeat.id).status,'cancelled');
  const duplicate=await call('POST',base,manager,{kind:'class_makeup',title:'Duplicate recovery',data:terms});assert.ok([400,409].includes(duplicate.statusCode),duplicate.body);


 }finally{
  await app.close();const ids=people.map(p=>p.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
   if(moduleId){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,moduleId)));
    await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});
