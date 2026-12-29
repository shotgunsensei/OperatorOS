import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed manager releases one verified unused makeup while retaining original attendance and standby priority',async()=>{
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
    const pet=await mkPet(await mkHouse()), waitingPet=await mkPet(await mkHouse()), usedPet=await mkPet(await mkHouse());
    const start=new Date(Date.now()-86400000*10).toISOString().slice(0,10),next=new Date(Date.now()+86400000*30).toISOString().slice(0,10);
    const tomorrow=new Date(Date.now()+86400000).toISOString().slice(0,10);
    const patch=(row:any,status:string,actor=manager)=>req('PATCH',path+'/'+row.id,actor,{status,expectedVersion:row.version});
    const all=async()=>check(await req('GET',path),200).records;
    const cls=async(label:string,date:string,startTime:string,capacity=1)=>check(await post('group_class',{
      classLabel:label,date,startTime,duration:30,capacity}),201);
    const issue=async(petId:string,label:string,targetDate:string,time:string)=>{
      const source=await cls(label,start,time),target=await cls(label,targetDate,time);
      const sourceSeat=check(await post('class_enrollment',{classId:source.id,petId}),201);
      const missed=check(await patch(sourceSeat,'no_show'),200);
      const complete=check(await patch(source,'completed'),200);
      const draft=check(await post('class_makeup',{sourceEnrollmentId:sourceSeat.id,targetClassId:target.id,reason:'service_recovery'}),201);
      const approved=check(await patch(draft,'approved'),200);
      const seat=(await all()).find((row:any)=>row.id===approved.data.enrollmentId);
      return {missed,complete,target,approved,seat};
    };
    const cohortPetA=await mkPet(await mkHouse()),cohortPetB=await mkPet(await mkHouse()),cohortOther=await mkPet(await mkHouse());
    const cohortSource=await cls('Synthetic makeup cohort',start,'08:30',2),cohortTarget=await cls('Synthetic makeup cohort',next,'08:30',2);
    const a=check(await post('class_enrollment',{classId:cohortSource.id,petId:cohortPetA}),201),b=check(await post('class_enrollment',{classId:cohortSource.id,petId:cohortPetB}),201);
    const missedA=check(await patch(a,'no_show'),200),missedB=check(await patch(b,'no_show'),200),cohortComplete=check(await patch(cohortSource,'completed'),200);
    const draftA=check(await post('class_makeup',{sourceEnrollmentId:a.id,targetClassId:cohortTarget.id,reason:'service_recovery'}),201),draftB=check(await post('class_makeup',{sourceEnrollmentId:b.id,targetClassId:cohortTarget.id,reason:'service_recovery'}),201);
    const cohortPath=path+'/makeup-cohort',cohortCmd={targetClassId:cohortTarget.id,targetClassVersion:cohortTarget.version,commandId:randomUUID(),confirmed:true,selected:[{makeupId:draftA.id,makeupVersion:draftA.version,sourceSeatId:a.id,sourceSeatVersion:missedA.version,sourceClassId:cohortSource.id,sourceClassVersion:cohortComplete.version},{makeupId:draftB.id,makeupVersion:draftB.version,sourceSeatId:b.id,sourceSeatVersion:missedB.version,sourceClassId:cohortSource.id,sourceClassVersion:cohortComplete.version}]};
    check(await req('POST',cohortPath,member,cohortCmd),404);
    const occupied=check(await post('class_enrollment',{classId:cohortTarget.id,petId:cohortOther}),201);
    check(await req('POST',cohortPath,manager,cohortCmd),409);const unchanged=await all();assert.equal(unchanged.find((r:any)=>r.id===draftA.id).status,'draft');assert.equal(unchanged.find((r:any)=>r.id===draftB.id).status,'draft');assert.equal(unchanged.filter((r:any)=>r.kind==='class_enrollment'&&r.data.classId===cohortTarget.id).length,1);
    check(await patch(occupied,'cancelled'),200);
    const cohortReceipt=check(await req('POST',cohortPath,manager,cohortCmd),200).receipt;assert.equal(cohortReceipt.entries.length,2);assert.deepEqual(check(await req('POST',cohortPath,manager,cohortCmd),200).receipt,cohortReceipt);assert.deepEqual(check(await req('GET',cohortPath+'/receipt?commandId='+cohortCmd.commandId),200).receipt,cohortReceipt);
    const cohortRows=await all();for(const x of cohortReceipt.entries){assert.equal(cohortRows.find((r:any)=>r.id===x.makeupId).status,'approved');assert.equal(cohortRows.find((r:any)=>r.id===x.reservationId).status,'reserved');assert.equal(cohortRows.find((r:any)=>r.id===x.sourceSeatId).status,'no_show');}
    const first=await issue(pet,'Synthetic course',next,'10:00');
    const used=await issue(usedPet,'Used course',next,'11:00');
    const nearSource=await cls('Near-term legacy course',start,'12:00');
    const nearTarget=await cls('Near-term legacy course',tomorrow,'12:00');
    const nearSeat=check(await post('class_enrollment',{classId:nearSource.id,petId:usedPet}),201);
    const nearMissed=check(await patch(nearSeat,'no_show'),200);
    check(await patch(nearSource,'completed'),200);
    const nearDraft=check(await post('class_makeup',{sourceEnrollmentId:nearMissed.id,targetClassId:nearTarget.id,reason:'service_recovery'}),201);
    assert.match(check(await patch(nearDraft,'approved'),409).error,/verified upcoming class/);
    assert.equal((await all()).some((row:any)=>row.kind==='class_enrollment'&&row.data.classId===nearTarget.id),false);
    assert.equal((await all()).find((row:any)=>row.id===nearDraft.id).version,nearDraft.version);
    await patch(nearDraft,'voided');
    // Fixture simulates a separately issued legacy makeup as the service date approaches.
    const uncertain=await issue(usedPet,'Previously issued legacy course',next,'12:30');
    await db.update(moduleWorkflowItems).set({data:{...uncertain.target.data,date:tomorrow}}).where(eq(moduleWorkflowItems.id,uncertain.target.id));
    await db.update(moduleWorkflowItems).set({data:{...uncertain.approved.data,targetDate:tomorrow}}).where(eq(moduleWorkflowItems.id,uncertain.approved.id));
    const joined=check(await post('class_waitlist',{classId:first.target.id,petId:waitingPet}),201);
    const data=(record=first)=>({makeupId:record.approved.id,makeupVersion:record.approved.version,enrollmentId:record.seat.id,
      enrollmentVersion:record.seat.version,classVersion:record.target.version,reason:'internal_scheduling_change',managerVerified:true});
    const cancel=(input=data(),actor=manager,tenant=tenantId)=>req('POST',path,actor,{kind:'class_makeup_cancel',
      title:'Unused makeup cancellation receipt',data:input},tenant);
    check(await cancel(data(),member),403);
    check(await cancel(data(),outsider,outsider.currentTenantId),404);
    check(await patch(first.seat,'cancelled',member),409);
    check(await patch(first.seat,'cancelled'),409);
    check(await cancel({...data(),managerVerified:false}),400);
    check(await cancel({...data(),enrollmentVersion:first.seat.version+1}),409);
    check(await cancel({...data(),enrollmentId:used.seat.id}),409);
    assert.match(check(await cancel(data(uncertain)),409).error,/verified upcoming class/);
    const attended=check(await patch(used.seat,'attended'),200);
    check(await cancel({...data(used),enrollmentVersion:attended.version}),409);
    const concurrent=await Promise.all([cancel(),cancel()]);
    assert.deepEqual(concurrent.map(r=>r.statusCode).sort(),[201,409]);
    const receipt=concurrent.find(r=>r.statusCode===201)!.json();
    assert.equal(receipt.data.originalEnrollmentId,first.missed.id);
    assert.equal(receipt.data.releasedSeatVersion,first.seat.version+1);
    const result=await all();
    assert.equal(result.find((row:any)=>row.id===first.seat.id).status,'cancelled');
    assert.equal(result.find((row:any)=>row.id===first.approved.id).status,'approved');
    assert.equal(result.find((row:any)=>row.id===first.missed.id).status,'no_show');
    assert.equal(result.find((row:any)=>row.id===joined.id).status,'queued');
    assert.equal(result.find((row:any)=>row.id===first.target.id).version,first.target.version);
    const nextClass=await cls('Synthetic course',next,'15:00');
    check(await post('class_makeup',{sourceEnrollmentId:first.missed.id,targetClassId:nextClass.id,reason:'service_recovery'}),409);
    check(await post('class_enrollment',{classId:first.target.id,petId:pet}),409);
    const offered=check(await patch(joined,'offered'),200);
    check(await patch(offered,'accepted'),200);
    const [preserved]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,first.missed.id));
    assert.equal(preserved.version,first.missed.version);
    assert.deepEqual(preserved.data,first.missed.data);
    assert.equal(check(await req('GET',path,member),200).records.some((row:any)=>row.kind==='class_makeup_cancel'),false);
    check(await req('PATCH',path+'/'+receipt.id,manager,{title:'Unexpected edit',expectedVersion:receipt.version}),400);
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
