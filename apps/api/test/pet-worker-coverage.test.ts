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

test('signed Pet manager queues only verified current coverage gaps in native dispatch',async()=>{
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
    const patch=async(row:any,payload:Record<string,unknown>)=>check(await req('PATCH',ops+'/'+row.id,manager,{expectedVersion:row.version,...payload}),200);
    const household=await post('household','Synthetic home',{handoff:'PRIVATE household'});
    const pet=await post('pet_profile','Synthetic Pet',{householdId:household.id,species:'Dog',handling:'PRIVATE care'});
    const date='2027-06-10';
    const worker=await post('worker_qualification','Assigned account',{workerId:workerAccount.id,effectiveFrom:date,validThrough:date});
    const make=(startTime:string,assigned:boolean)=>post('service_booking','PRIVATE customer appointment',{petId:pet.id,date,startTime,duration:30,
      staff:assigned?workerAccount.name:'PRIVATE named-only worker',location:'PRIVATE home location',instruction:'PRIVATE visit notes',followUp:'',
      ...(assigned?{workerQualificationId:worker.id}:{})});
    const booked=await make('09:00',true);
    const named=await make('10:00',false);
    const endpoint=ops+'/worker-coverage';
    const url=endpoint+'?date='+date;
    check(await req('GET',url,otherWorker),404);
    assert.ok([403,404].includes((await req('GET',url,viewer)).statusCode));
    assert.equal(check(await req('GET',url,otherManager,undefined,otherManager.currentTenantId),200).checked,0);
    check(await req('GET',endpoint+'?date=2027-02-31'),400);
    const prior=check(await req('GET',url),200);
    assert.equal(prior.checked,2);
    assert.deepEqual(prior.evidence.map((row:any)=>[row.visitId,row.code,row.dispatch]),[[named.id,'named_only','unavailable']]);
    const revoked=await patch(worker,{status:'revoked'});
    const coverage=await req('GET',url);
    assert.equal(coverage.headers['cache-control'],'private, no-store');
    assert.doesNotMatch(coverage.body,/PRIVATE|workerId|qualificationId|notes|address|email/);
    const invalid=check(coverage,200).evidence[0];
    assert.deepEqual(Object.keys(invalid).sort(),['code','date','dispatch','proof','status','time','visitId','visitVersion'].sort());
    assert.equal(invalid.code,'qualification_revoked');
    assert.equal(invalid.visitVersion,booked.version);
    assert.match(invalid.proof,/^[a-f0-9]{64}$/);
    const createIncident=(coverageProof?:string,actor=manager,id=booked.id)=>req('POST',ops,actor,{
      kind:'visit_dispatch',title:'Visit dispatch incident',status:'open',data:{visitId:id,incident:'coverage_gap',
        incidentNote:'should not be copied',...(coverageProof?{coverageProof}:{})}});
    check(await createIncident(undefined),409);
    check(await createIncident(invalid.proof,otherWorker),403);
    check(await createIncident(invalid.proof,manager,named.id),409);
    await db.update(moduleWorkflowItems).set({version:revoked.version+1}).where(eq(moduleWorkflowItems.id,worker.id));
    check(await createIncident(invalid.proof),409);
    const refreshed=check(await req('GET',url),200).evidence[0];
    assert.notEqual(refreshed.proof,invalid.proof);
    const issued=await Promise.all([createIncident(refreshed.proof),createIncident(refreshed.proof)]);
    assert.deepEqual(issued.map(x=>x.statusCode).sort(),[201,409]);
    const receipt=issued.find(x=>x.statusCode===201)!.json();
    assert.equal(receipt.data.incident,'coverage_gap');
    assert.equal(receipt.data.originalBookingVersion,booked.version);
    assert.doesNotMatch(JSON.stringify(receipt.data),/coverageProof|should not be copied/);
    const [unchanged]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,booked.id));
    assert.equal(unchanged.version,booked.version);
    assert.deepEqual(unchanged.data,booked.data);
    const final=check(await req('GET',url),200).evidence;
    assert.equal(final[0].dispatch,'already_open');
    assert.equal(final[0].proof,null);
    const nextWorker=await post('worker_qualification','Second assigned account',{workerId:otherWorker.id,effectiveFrom:date,validThrough:date});
    const nextVisit=(startTime:string)=>post('service_booking','PRIVATE customer appointment',{petId:pet.id,date,startTime,duration:30,staff:otherWorker.name,location:'PRIVATE home location',instruction:'PRIVATE visit notes',followUp:'',workerQualificationId:nextWorker.id});
    const first=await nextVisit('11:00'),second=await nextVisit('12:00');await patch(nextWorker,{status:'revoked'});
    const pins=check(await req('GET',url),200).evidence.filter((e:any)=>[first.id,second.id].includes(e.visitId)).map((e:any)=>({visitId:e.visitId,visitVersion:e.visitVersion,proof:e.proof}));
    assert.equal(pins.length,2);assert.ok(pins.every((e:any)=>e.proof));
    const batch={date,commandId:'4b2aec3c-587b-48a2-b0d8-c1be908cda34',selection:pins,confirmed:true},cohort=endpoint+'/cohort';
    check(await req('POST',cohort,otherWorker,batch),404);
    check(await req('POST',cohort,manager,{...batch,selection:[pins[0],{...pins[1],proof:'f'.repeat(64)}]}),409);
    assert.equal(check(await req('GET',url),200).evidence.filter((e:any)=>[first.id,second.id].includes(e.visitId)&&e.dispatch==='ready').length,2);
    const batchReceipt=check(await req('POST',cohort,manager,batch),200).receipt;
    assert.equal(batchReceipt.entries.length,2);assert.deepEqual(check(await req('POST',cohort,manager,batch),200).receipt,batchReceipt);
    assert.deepEqual(check(await req('GET',cohort+'/receipt?commandId='+batch.commandId,manager),200).receipt,batchReceipt);
    for(const original of [first,second]){const [same]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,original.id));assert.equal(same.version,original.version);assert.deepEqual(same.data,original.data);}
    const backup=await post('worker_qualification','Replacement account',{workerId:workerAccount.id,effectiveFrom:date,validThrough:date});
    const reassignPath=endpoint+'/backup-cohort',backupCommand={date,commandId:'746a9829-fb85-4383-80bf-b13ee0abce21',qualificationId:backup.id,qualificationVersion:backup.version,selection:batchReceipt.entries.map((e:any)=>({incidentId:e.incidentId,incidentVersion:1,visitId:e.visitId,visitVersion:e.visitVersion})),confirmed:true};
    check(await req('POST',reassignPath,otherWorker,backupCommand),404);
    check(await req('POST',reassignPath,manager,{...backupCommand,selection:[backupCommand.selection[0],{...backupCommand.selection[1],visitVersion:99}]}),409);
    for(const original of [first,second]){const [same]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,original.id));assert.equal(same.version,original.version);assert.deepEqual(same.data,original.data);}
    const assigned=check(await req('POST',reassignPath,manager,backupCommand),200).receipt;
    assert.equal(assigned.entries.length,2);assert.deepEqual(check(await req('POST',reassignPath,manager,backupCommand),200).receipt,assigned);
    for(const original of [first,second]){const [updated]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,original.id));assert.equal(updated.version,original.version+1);assert.equal(updated.data.workerQualificationId,backup.id);assert.equal(updated.data.startTime,original.data.startTime);assert.equal(updated.data.petId,original.data.petId);assert.equal(updated.status,'booked');}
    const renewalWorker=await post('worker_qualification','Renewal account',{workerId:otherWorker.id,effectiveFrom:date,validThrough:date});
    const renewalVisit=await post('service_booking','Future ordinary appointment',{petId:pet.id,date,startTime:'13:00',duration:30,staff:otherWorker.name,location:'PRIVATE home location',instruction:'',followUp:'',workerQualificationId:renewalWorker.id});
    const renewEndpoint=ops+'/worker-qualification-renewal',renewal={qualificationId:renewalWorker.id,qualificationVersion:renewalWorker.version,commandId:'827c1131-1cb7-46d0-be56-6f3b1969e8ac',effectiveFrom:new Date().toISOString().slice(0,10),validThrough:'2027-06-11',selection:[{visitId:renewalVisit.id,visitVersion:renewalVisit.version}],confirmed:true};
    check(await req('POST',renewEndpoint,otherWorker,renewal),404);
    check(await req('POST',renewEndpoint,manager,{...renewal,selection:[]}),409);
    const [intact]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,renewalWorker.id));assert.equal(intact.status,'qualified');assert.equal(intact.version,renewalWorker.version);
    const renewed=check(await req('POST',renewEndpoint,manager,renewal),200).receipt;assert.deepEqual(check(await req('POST',renewEndpoint,manager,renewal),200).receipt,renewed);
    const [sameWorkerVisit]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,renewalVisit.id));assert.equal(sameWorkerVisit.version,renewalVisit.version+1);assert.equal(sameWorkerVisit.data.workerQualificationId,renewed.replacementId);assert.equal(sameWorkerVisit.data.startTime,renewalVisit.data.startTime);assert.equal(sameWorkerVisit.data.staff,renewalVisit.data.staff);
    const unlinkedFirst=await make('14:00',false),unlinkedSecond=await make('15:00',false);
    const assignEndpoint=ops+'/unlinked-visit-assignment',assignInput={date,commandId:'2b484654-426f-4863-b6b9-fccce8db059c',qualificationId:renewed.replacementId,qualificationVersion:1,selection:[{visitId:unlinkedFirst.id,visitVersion:unlinkedFirst.version},{visitId:unlinkedSecond.id,visitVersion:unlinkedSecond.version}],confirmed:true};
    check(await req('POST',assignEndpoint,otherWorker,assignInput),404);check(await req('POST',assignEndpoint,manager,assignInput),409); // no verified hours
    await post('worker_availability','Recorded hours',{workerId:otherWorker.id,qualificationId:renewed.replacementId,qualificationVersion:1,from:date,through:date,weekdayMask:1<<new Date(date+'T00:00:00Z').getUTCDay(),opens:'08:00',closes:'17:00'});
    check(await req('POST',assignEndpoint,manager,{...assignInput,selection:[assignInput.selection[0],{...assignInput.selection[1],visitVersion:99}]}),409);
    const [unchangedNamed]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,unlinkedFirst.id));assert.equal(unchangedNamed.version,unlinkedFirst.version);assert.deepEqual(unchangedNamed.data,unlinkedFirst.data);
    const linked=check(await req('POST',assignEndpoint,manager,assignInput),200).receipt;assert.deepEqual(check(await req('POST',assignEndpoint,manager,assignInput),200).receipt,linked);
    for(const original of [unlinkedFirst,unlinkedSecond]){const [updated]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,original.id));assert.equal(updated.version,original.version+1);assert.equal(updated.data.workerQualificationId,renewed.replacementId);assert.equal(updated.data.staff,otherWorker.name);assert.equal(updated.data.startTime,original.data.startTime);assert.equal(updated.data.petId,original.data.petId);}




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
