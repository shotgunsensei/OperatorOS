import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed uncredited weekly series extension reviews all native slots and atomically publishes a separate series preserving every source booking',async()=>{
 await ensureSchemaReady();const app=fastify(),people:Awaited<ReturnType<typeof createTestUser>>[]=[];
 const create=async()=>{const u=await createTestUser();people.push(u);return u;};let moduleId:string|undefined;
 try{
  const manager=await create(),worker=await create(),backup=await create(),other=await create(),foreign=await create();
  const tenant=manager.currentTenantId,mod=await createTestModule('pet-service-manager');moduleId=mod.id;
  await db.insert(tenantModules).values([{tenantId:tenant,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:false},{tenantId:foreign.currentTenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true}]);
  await db.insert(tenantUsers).values([{tenantId:tenant,userId:worker.id,role:'member'},{tenantId:tenant,userId:backup.id,role:'member'},{tenantId:tenant,userId:other.id,role:'member'}]);
  await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:manager.id,moduleId:mod.id,accessLevel:'manager'},{tenantId:tenant,userId:worker.id,moduleId:mod.id,accessLevel:'user'},
   {tenantId:tenant,userId:backup.id,moduleId:mod.id,accessLevel:'user'},{tenantId:tenant,userId:other.id,moduleId:mod.id,accessLevel:'manager'}]);
  await app.register(cookie);await registerIndustryOperationsRoutes(app);
  const ops='/v1/modules/pet-service-manager/industry-operations',endpoint=ops+'/series-extension';
  const call=(method:'GET'|'POST'|'PATCH',url:string,a=manager,payload?:Record<string,unknown>,workspace=tenant)=>app.inject({method,url,payload,headers:{'x-tenant-id':workspace,authorization:'Bearer '+signToken({userId:a.id,email:a.email,role:a.role,tokenVersion:a.tokenVersion,sessionType:'platform'})}});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await call('POST',ops,manager,{kind,title,data}),201);
  const patch=async(row:any,payload:Record<string,unknown>)=>check(await call('PATCH',ops+'/'+row.id,manager,{expectedVersion:row.version,...payload}),200);
  const ordinary=async()=>check(await call('GET',ops),200).records as any[];
  const civil=(offset:number)=>new Date(Date.now()+offset*86400000).toISOString().slice(0,10);
  const house=await post('household','Synthetic household',{handoff:'PRIVATE notes'}),pet=await post('pet_profile','Moss',{householdId:house.id,species:'Dog',handling:'PRIVATE handling'}),
   second=await post('pet_profile','Fern',{householdId:house.id,species:'Dog',handling:'PRIVATE second'});
  const q1=await post('worker_qualification','Original worker',{workerId:worker.id,effectiveFrom:civil(-40),validThrough:civil(365)}),
   q2=await post('worker_qualification','Backup worker',{workerId:backup.id,effectiveFrom:civil(-40),validThrough:civil(365)});
  const r1=await post('pet_room','Original room',{roomLabel:'Original room',capacity:1,turnaroundMinutes:15}),
   r2=await post('pet_room','Alternative room',{roomLabel:'Alternative room',capacity:1,turnaroundMinutes:15});
  const make=async(p:any,packageId:string|null,startsOn:string,time:string,count:number)=>{
   const draft=await post('private_visit_series','Weekly care',{label:'Weekly care',petId:p.id,workerQualificationId:q1.id,roomId:r1.id,packageId,serviceType:'training',startsOn,startTime:time,duration:30,sessions:count,timeZone:'America/New_York'});
   return patch(draft,{status:'published'});
  };
  const source=await make(pet,null,civil(-14),'10:00',2),original=(await ordinary()).filter(r=>r.kind==='service_booking'&&r.data.visitSeriesId===source.id);
  assert.equal(original.length,2);
  const pkg=await post('visit_package','Package',{petId:second.id,serviceType:'training',noShowPolicy:'release',credits:2,validFrom:civil(-20),validThrough:civil(30)});
  const credited=await make(second,pkg.id,civil(-14),'16:00',2);
  const pin={seriesId:source.id,seriesVersion:source.version,startsOn:civil(7),sessions:3,workerQualificationId:q2.id,workerQualificationVersion:q2.version,roomId:r2.id,roomVersion:r2.version};
  check(await call('POST',endpoint+'/preview',worker,pin),404);check(await call('POST',endpoint+'/preview',foreign,pin,foreign.currentTenantId),404);
  check(await call('POST',endpoint+'/preview',manager,{...pin,seriesId:credited.id,seriesVersion:credited.version}),409);
  check(await call('POST',endpoint+'/preview',manager,{...pin,startsOn:civil(8)}),409);
  // A target slot conflicts with the room's turnaround even though another
  // worker is assigned. All source records remain unchanged.
  const blocker=await post('service_booking','Room occupant',{petId:second.id,serviceType:'training',date:civil(14),startTime:'10:35',duration:30,staff:worker.name,location:r2.title,
   instruction:'',followUp:'',workerQualificationId:q1.id,roomId:r2.id,packageId:null});
  const beforeBlock=await ordinary();check(await call('POST',endpoint+'/preview',manager,pin),409);assert.deepEqual(await ordinary(),beforeBlock);
  await patch(blocker,{status:'cancelled'});
  const before=await ordinary(),preview=check(await call('POST',endpoint+'/preview',manager,pin),200);
  assert.deepEqual(preview.dates.map((d:any)=>d.date),[civil(7),civil(14),civil(21)]);assert.equal(preview.preserved,2);assert.equal(preview.workerLabel,backup.name);assert.doesNotMatch(JSON.stringify(preview),/PRIVATE/);assert.deepEqual(await ordinary(),before);
  const stale={...pin,commandId:randomUUID(),reviewDigest:preview.reviewDigest,confirmed:true};
  await patch(original[0],{data:{startTime:'11:00'}});
  check(await call('POST',endpoint+'/commit',manager,stale),409);
  const afterStale=await ordinary();assert.equal(afterStale.filter(r=>r.kind==='private_visit_series').length,before.filter(r=>r.kind==='private_visit_series').length);
  const fresh=check(await call('POST',endpoint+'/preview',manager,pin),200),cmd={...pin,commandId:randomUUID(),reviewDigest:fresh.reviewDigest,confirmed:true};
  check(await call('POST',endpoint+'/commit',other,cmd),409);
  const both=await Promise.all([call('POST',endpoint+'/commit',manager,cmd),call('POST',endpoint+'/commit',manager,cmd)]);
  assert.deepEqual(both.map(r=>r.statusCode).sort(),[200,201]);const receipt=both[0].json().receipt;assert.deepEqual(receipt,both[1].json().receipt);
  assert.equal(receipt.visits.length,3);assert.equal(receipt.preserved,2);assert.equal(receipt.extensionVersion,2);assert.notEqual(receipt.extensionId,source.id);
  const after=await ordinary();for(const r of afterStale)assert.deepEqual(after.find(x=>x.id===r.id),r);
  const extension=after.find(r=>r.id===receipt.extensionId);assert.equal(extension.status,'published');assert.equal(extension.data.packageId,null);
  for(const v of receipt.visits){const actual=after.find(r=>r.id===v.id);assert.equal(actual.status,'booked');assert.equal(actual.data.visitSeriesId,extension.id);assert.equal(actual.data.workerQualificationId,q2.id);assert.equal(actual.data.roomId,r2.id);assert.equal(actual.data.packageId,null);}
  assert.equal(after.length,afterStale.length+4);assert.equal(after.some(r=>r.kind==='private_series_extension_receipt'),false);
  const url=endpoint+'/receipt?commandId='+cmd.commandId;assert.deepEqual(check(await call('GET',url),200).receipt,receipt);
  check(await call('GET',url,other),409);check(await call('POST',endpoint+'/preview',manager,pin),409);
  const first=after.find(r=>r.id===receipt.visits[0].id);await patch(first,{status:'cancelled'});assert.equal(check(await call('GET',url),200).receipt.visits[0].currentStatus,'cancelled');
  // The native series planner must reject skipped local times. Use the next
  // spring DST transition in a known test calendar, with a different pet/time.
  const dst=await make(second,null,'2027-02-28','02:30',2);
  const dstPin={...pin,seriesId:dst.id,seriesVersion:dst.version,startsOn:'2027-03-14',sessions:2};
  check(await call('POST',endpoint+'/preview',manager,dstPin),409);
 }finally{
  await app.close();const ids=people.map(p=>p.currentTenantId);
  if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
   if(moduleId){await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),eq(tenantUserModuleAccess.moduleId,moduleId)));await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});
