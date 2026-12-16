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

test('signed Pet publishes conflict-free staffed dates and protects each date’s seat capacity',async()=>{
  await ensureSchemaReady();
  const app=fastify();
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  const create=async()=>{const user=await createTestUser();people.push(user);return user;};
  let moduleId:string|undefined;
  try{
    const [manager,otherManager,viewer,workerAccount,otherWorker]=await Promise.all([create(),create(),create(),create(),create()]);
    const tenantId=manager.currentTenantId;
    const mod=await createTestModule('pet-service-manager');
    moduleId=mod.id;
    await db.insert(tenantModules).values([tenantId,otherManager.currentTenantId].map(tenantId=>
      ({tenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true})));
    await db.insert(tenantUsers).values([{tenantId,userId:viewer.id,role:'viewer'},
      {tenantId,userId:workerAccount.id,role:'member'},{tenantId,userId:otherWorker.id,role:'member'}]);
    await app.register(cookie);await registerIndustryOperationsRoutes(app);
    const ops='/v1/modules/pet-service-manager/industry-operations';
    const req=(method:'GET'|'POST'|'PATCH',url:string,actor=manager,payload?:Record<string,unknown>,workspace=tenantId)=>
      app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({
        userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform'})}});
    const check=(r:{statusCode:number;body:string;json():any},status:number)=>{
      assert.equal(r.statusCode,status,r.body);return r.json();
    };
    const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await req('POST',ops,manager,{kind,title,data}),201);
    const patch=async(row:any,payload:Record<string,unknown>,actor=manager,workspace=tenantId)=>
      req('PATCH',ops+'/'+row.id,actor,{expectedVersion:row.version,...payload},workspace);
    const nextYear=new Date().getUTCFullYear()+1;
    const date=`${nextYear}-06-10`,secondDate=`${nextYear}-06-17`,end=`${nextYear}-06-30`;
    const worker=await post('worker_qualification','Synthetic eligible trainer',{workerId:workerAccount.id,effectiveFrom:date,validThrough:end});
    const short=await post('worker_qualification','Synthetic one-date trainer',{workerId:otherWorker.id,effectiveFrom:date,validThrough:date});
    const plan=(classLabel:string,startTime:string)=>post('class_series',classLabel,{
      classLabel,startsOn:date,startTime,duration:45,capacity:2,sessions:2,timeZone:'America/New_York'});
    const draft=await plan('Verified whole series','09:00');
    const publish=(row:any,qualification=worker,actor=manager,workspace=tenantId)=>patch(row,{
      status:'published',data:{trainerQualificationId:qualification.id,trainerQualificationVersion:qualification.version}},actor,workspace);
    const list=async()=>check(await req('GET',ops),200).records;
    const children=async(id:string)=>(await list()).filter((row:any)=>row.kind==='group_class'&&row.data.seriesId===id);
    check(await publish(draft,worker,otherWorker),404);
    check(await publish(draft,worker,otherManager,otherManager.currentTenantId),404);
    check(await publish(draft,{...worker,version:worker.version+1}),409);
    check(await publish(draft,short),409);
    assert.equal((await children(draft.id)).length,0);
    const house=await post('household','Synthetic house',{handoff:''});
    const pet=await post('pet_profile','Synthetic pet',{householdId:house.id,species:'Dog',handling:''});
    const base={petId:pet.id,date:secondDate,startTime:'09:15',duration:30,staff:workerAccount.name,
      workerQualificationId:worker.id,location:'Synthetic private location',instruction:'',followUp:''};
    const visit=await post('service_booking','Conflict on second occurrence',base);
    check(await publish(draft),409);
    assert.equal((await children(draft.id)).length,0);
    assert.equal((await list()).find((row:any)=>row.id===draft.id).status,'draft');
    check(await patch(visit,{status:'cancelled'}),200);
    const timedAbsence=await post('worker_time_off','Second occurrence absence',{qualificationId:worker.id,from:secondDate,
      through:secondDate,fromTime:'09:15',throughTime:'10:00',privateReason:'Synthetic restricted reason'});
    const absence=check(await patch(timedAbsence,{status:'active'}),200);
    check(await publish(draft),409);
    assert.equal((await children(draft.id)).length,0);
    check(await patch(absence,{status:'withdrawn'}),200);
    const concurrent=await Promise.all([publish(draft),publish(draft)]);
    assert.deepEqual(concurrent.map(x=>x.statusCode).sort(),[200,409]);
    const parent=concurrent.find(x=>x.statusCode===200)!.json();
    assert.equal(parent.data.initialStaffingCount,2);
    const native=await children(draft.id);
    assert.equal(native.length,2);
    assert.deepEqual(native.map((row:any)=>row.data.date).sort(),[date,secondDate]);
    for(const child of native){
      const status=check(await req('GET',ops+'/class-staffing?'+new URLSearchParams({classId:child.id,classVersion:String(child.version)})),200);
      assert.equal(status.state,'confirmed');
      assert.equal(status.qualificationId,worker.id);
    }
    const ledger=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenantId),
      eq(moduleWorkflowItems.itemType,'industry_v1:private_class_staffing')));
    assert.equal(ledger.length,2);
    assert.equal(ledger.every(row=>row.data.seriesId===draft.id&&row.data.qualificationId===worker.id),true);
    check(await req('POST',ops,manager,{kind:'service_booking',title:'New overlap',data:base}),409);
    assert.equal((await list()).some((row:any)=>row.kind==='class_enrollment'),false);

    // Enroll only through the signed route. Racing for the final seat on one
    // date cannot consume capacity on the other date or rewrite its staffing.
    const [firstClass,secondClass]=native.sort((a:any,b:any)=>a.data.date.localeCompare(b.data.date));
    const makePet=(name:string)=>post('pet_profile',name,{householdId:house.id,species:'Dog',handling:''});
    const [petB,petC]=await Promise.all([makePet('Synthetic second pet'),makePet('Synthetic third pet')]);
    const reserve=(classId:string,petId:string,actor=manager,workspace=tenantId)=>req('POST',ops,actor,{
      kind:'class_enrollment',title:'Synthetic class reservation',data:{classId,petId}},workspace);
    const original=check(await reserve(firstClass.id,pet.id),201);
    const lastSeat=await Promise.all([reserve(firstClass.id,petB.id),reserve(firstClass.id,petC.id)]);
    assert.deepEqual(lastSeat.map(result=>result.statusCode).sort(),[201,409]);
    const winner=lastSeat.find(result=>result.statusCode===201)!.json();
    const overflow=winner.data.petId===petB.id?petC:petB;
    check(await reserve(secondClass.id,overflow.id,otherManager,otherManager.currentTenantId),404);
    const otherDate=check(await reserve(secondClass.id,overflow.id),201);
    check(await patch(original,{status:'attended'}),409);
    check(await patch(firstClass,{status:'completed'}),409);
    const reservations=(await list()).filter((row:any)=>row.kind==='class_enrollment');
    assert.deepEqual(reservations.map((row:any)=>[row.id,row.data.classId,row.status]).sort(),
      [[original.id,firstClass.id,'reserved'],[winner.id,firstClass.id,'reserved'],
        [otherDate.id,secondClass.id,'reserved']].sort());
    const unchanged=await children(draft.id);
    assert.deepEqual(unchanged.map((row:any)=>[row.id,row.status,row.version]).sort(),
      native.map((row:any)=>[row.id,row.status,row.version]).sort());
    assert.deepEqual((await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenantId),
      eq(moduleWorkflowItems.itemType,'industry_v1:private_class_staffing')))).map(row=>[row.id,row.version,row.data]).sort(),
      ledger.map(row=>[row.id,row.version,row.data]).sort());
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
