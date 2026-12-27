import assert from 'node:assert/strict';
import {test} from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('future uncredited native series cancellation preserves protected occurrences and recovers an exact atomic receipt',async()=>{
 await ensureSchemaReady();const app=fastify(),people:Awaited<ReturnType<typeof createTestUser>>[]=[];
 const create=async()=>{const user=await createTestUser();people.push(user);return user;};let moduleId:string|undefined;
 try{
  const manager=await create(),worker=await create(),other=await create();
  const tenant=manager.currentTenantId,mod=await createTestModule('pet-service-manager');moduleId=mod.id;
  await db.insert(tenantModules).values([{tenantId:tenant,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:false},
   {tenantId:other.currentTenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true}]);
  await db.insert(tenantUsers).values([{tenantId:tenant,userId:worker.id,role:'member'},{tenantId:tenant,userId:other.id,role:'member'}]);
  await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:manager.id,moduleId:mod.id,accessLevel:'manager'},
   {tenantId:tenant,userId:worker.id,moduleId:mod.id,accessLevel:'user'},{tenantId:tenant,userId:other.id,moduleId:mod.id,accessLevel:'manager'}]);
  await app.register(cookie);await registerIndustryOperationsRoutes(app);
  const base='/v1/modules/pet-service-manager/industry-operations',path=base+'/series-cancellation';
  const call=(method:'GET'|'POST'|'PATCH',url:string,a=manager,payload?:Record<string,unknown>,workspace=tenant)=>
   app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({userId:a.id,email:a.email,role:a.role,tokenVersion:a.tokenVersion,sessionType:'platform'})}});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await call('POST',base,manager,{kind,title,data}),201);
  const patch=async(row:any,payload:Record<string,unknown>,a=manager)=>check(await call('PATCH',base+'/'+row.id,a,{expectedVersion:row.version,...payload}),200);
  const ordinary=async()=>check(await call('GET',base),200).records as any[];
  const civil=(offset:number)=>new Date(Date.now()+offset*86400000).toISOString().slice(0,10);
  const house=await post('household','Synthetic household',{handoff:'PRIVATE notes'}),pet=await post('pet_profile','Recurring pet',{householdId:house.id,species:'Dog',handling:'PRIVATE handling'}),
   second=await post('pet_profile','Other pet',{householdId:house.id,species:'Dog',handling:'PRIVATE second'});
  const qual=await post('worker_qualification','Worker qualification',{workerId:worker.id,effectiveFrom:civil(-40),validThrough:civil(90)});
  const room=await post('pet_room','Managed room',{roomLabel:'Managed room',capacity:1,turnaroundMinutes:15});
  const makeSeries=async(p:any,packageId:string|null,time:string,count:number)=>{
   const draft=await post('private_visit_series','Weekly care',{label:'Weekly care',petId:p.id,workerQualificationId:qual.id,roomId:room.id,packageId,
    serviceType:'training',startsOn:civil(-14),startTime:time,duration:30,sessions:count,timeZone:'UTC'});
   return patch(draft,{status:'published'});
  };
  const series=await makeSeries(pet,null,'00:00',6);
  const occurrences=(await ordinary()).filter(r=>r.kind==='service_booking'&&r.data.visitSeriesId===series.id).sort((a,b)=>a.data.seriesOriginalDate.localeCompare(b.data.seriesOriginalDate));
  assert.equal(occurrences.length,6);
  const firstArrived=await patch(occurrences[0],{status:'arrived'},worker);
  const completed=await patch(firstArrived,{status:'completed',data:{followUp:'No follow-up'}},worker);
  const arrived=await patch(occurrences[1],{status:'arrived'},worker);
  const moved=await patch(occurrences[3],{data:{date:civil(-1),startTime:'10:30'}});
  const unrelated=await post('service_booking','One unrelated visit',{petId:second.id,serviceType:'training',date:civil(20),startTime:'11:00',duration:30,staff:'Synthetic staff',location:'Off site',instruction:'',followUp:''});
  const pkg=await post('visit_package','Synthetic package',{petId:second.id,serviceType:'training',noShowPolicy:'release',credits:2,validFrom:civil(-20),validThrough:civil(30)});
  const credited=await makeSeries(second,pkg.id,'16:00',2);
  const query=(p:Record<string,unknown>)=>'?'+new URLSearchParams(Object.entries(p).map(([k,v])=>[k,String(v)]));
  const pin={seriesId:series.id,seriesVersion:series.version,cutoff:occurrences[0].data.seriesOriginalDate};
  const read=async(p=pin)=>check(await call('GET',path+'/preview'+query(p)),200);
  check(await call('GET',path+'/preview'+query(pin),worker),404);
  check(await call('GET',path+'/preview'+query(pin),other,undefined,other.currentTenantId),404);
  check(await call('GET',path+'/preview'+query({seriesId:credited.id,seriesVersion:credited.version,cutoff:civil(-14)})),409);
  // An exact reviewed cohort can still fail a native booking cancellation
  // guard. Introduce one malformed synthetic second occurrence before review;
  // the first attempted status transition must roll back with the second.
  const [invalidRow]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,occurrences[5].id));
  await db.update(moduleWorkflowItems).set({data:{...invalidRow.data,followUp:'Invalid completed-care field on a booked test visit'}}).where(eq(moduleWorkflowItems.id,invalidRow.id));
  const invalidReview=await read();
  check(await call('POST',path,manager,{...pin,reviewDigest:invalidReview.reviewDigest,commandId:'00000000-0000-4000-8000-000000000122',confirmed:true}),409);
  const rollback=await ordinary();
  assert.equal(rollback.find(r=>r.id===occurrences[4].id).status,'booked');assert.equal(rollback.find(r=>r.id===occurrences[4].id).version,occurrences[4].version);
  assert.equal(rollback.find(r=>r.id===occurrences[5].id).status,'booked');
  await db.update(moduleWorkflowItems).set({data:invalidRow.data}).where(eq(moduleWorkflowItems.id,invalidRow.id));
  const p=await read();
  assert.deepEqual(p.candidates.map((x:any)=>x.visitId),[occurrences[4].id,occurrences[5].id]);
  assert.deepEqual(p.preserved.map((x:any)=>x.visitId),[completed.id,arrived.id,occurrences[2].id,moved.id]);
  assert.doesNotMatch(JSON.stringify(p),/PRIVATE|workerId|location|staff|roomId|instruction/);
  const command={...pin,reviewDigest:p.reviewDigest,commandId:'00000000-0000-4000-8000-000000000123',confirmed:true};
  const changed=await patch(occurrences[4],{data:{startTime:'01:00'}});
  check(await call('POST',path,manager,command),409);
  assert.equal((await ordinary()).find(r=>r.id===occurrences[5].id).status,'booked');
  const next=await read(),commit={...command,reviewDigest:next.reviewDigest};
  const before=await ordinary();
  const receipt=check(await call('POST',path,manager,commit),200);
  assert.equal(receipt.receipt.visits.length,2);
  assert.deepEqual(receipt.receipt.visits.map((x:any)=>x.visitId),[changed.id,occurrences[5].id]);
  assert.deepEqual(check(await call('POST',path,manager,commit),200),receipt);
  check(await call('POST',path,other,commit),409);
  check(await call('POST',path,manager,{...commit,reviewDigest:'0'.repeat(64)}),409);
  const {confirmed,...recovery}=commit;
  const recovered=await call('GET',path+'/receipt'+query(recovery));
  assert.equal(recovered.headers['cache-control'],'private, no-store');
  assert.deepEqual(check(recovered,200),receipt);
  check(await call('GET',path+'/receipt'+query(recovery),other),409);
  check(await call('GET',path+'/receipt'+query(recovery),worker),404);
  const history=check(await call('GET',path+'/history'+query({seriesId:series.id,seriesVersion:series.version})),200);
  assert.deepEqual(history.receipts,[receipt.receipt]);
  const after=await ordinary();
  for(const old of before){
   const current=after.find(r=>r.id===old.id);
   if([changed.id,occurrences[5].id].includes(old.id)){assert.equal(current.status,'cancelled');assert.equal(current.version,old.version+1);assert.deepEqual(current.data,old.data);}
   else assert.deepEqual(current,old);
  }
  assert.equal(after.find(r=>r.id===unrelated.id).status,'booked');
  assert.equal(after.length,before.length);
  const stored=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,tenant));
  assert.equal(stored.filter(r=>r.itemType==='industry_v1:private_series_cancellation_receipt').length,1);
  assert.equal((await read()).candidates.length,0);
 }finally{
  await app.close();const ids=people.map(p=>p.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
   if(moduleId){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,moduleId)));
    await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});