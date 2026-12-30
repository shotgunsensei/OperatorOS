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

test('signed assigned trainer records exact physical class arrival without changing seat or attendance',async()=>{
 await ensureSchemaReady();const app=fastify(),people:Awaited<ReturnType<typeof createTestUser>>[]=[];
 const create=async()=>{const u=await createTestUser();people.push(u);return u;};let moduleId:string|undefined;
 try{
  const manager=await create(),trainer=await create(),other=await create();
  const tenant=manager.currentTenantId,mod=await createTestModule('pet-service-manager');moduleId=mod.id;
  await db.insert(tenantModules).values({tenantId:tenant,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true});
  await db.insert(tenantUsers).values([{tenantId:tenant,userId:trainer.id,role:'member'},{tenantId:tenant,userId:other.id,role:'member'}]);
  await app.register(cookie);await registerIndustryOperationsRoutes(app);
  const ops='/v1/modules/pet-service-manager/industry-operations',endpoint=ops+'/class-staffing',arrival=endpoint+'/check-in';
  const req=(method:'GET'|'POST'|'PATCH',url:string,a=manager,payload?:Record<string,unknown>)=>app.inject({method,url,payload,headers:{'x-tenant-id':tenant,authorization:'Bearer '+signToken({userId:a.id,email:a.email,role:a.role,tokenVersion:a.tokenVersion,sessionType:'platform'})}});
  const check=(r:{statusCode:number;body:string;json():any},status:number)=>{assert.equal(r.statusCode,status,r.body);return r.json();};
  const post=async(kind:string,title:string,data:Record<string,unknown>)=>check(await req('POST',ops,manager,{kind,title,data}),201);
  const hour=new Date().getUTCHours(),offset=12-hour,zone=offset===0?'UTC':'Etc/GMT'+(offset<0?'+':'-')+Math.abs(offset);
  const future=new Date(Math.floor(Date.now()/60000)*60000+12*60000),civil=new Date(future.getTime()+offset*3600000).toISOString(),date=civil.slice(0,10),startTime=civil.slice(11,16);
  const qualification=await post('worker_qualification','Assigned trainer',{workerId:trainer.id,effectiveFrom:date,validThrough:date});
  const series=await post('class_series','Synthetic arrival class',{classLabel:'Synthetic arrival class',startsOn:date,startTime,duration:30,capacity:3,sessions:2,timeZone:zone});
  check(await req('PATCH',ops+'/'+series.id,manager,{expectedVersion:series.version,status:'published'}),200);
  const cls=check(await req('GET',ops),200).records.find((x:any)=>x.kind==='group_class'&&x.data.seriesId===series.id&&x.data.date===date);
  const key={classId:cls.id,classVersion:cls.version},claim=check(await req('POST',endpoint,manager,{...key,action:'confirm',qualificationId:qualification.id,qualificationVersion:qualification.version}),201);
  const house=await post('household','Synthetic household',{handoff:'PRIVATE HOUSEHOLD NOTES'}),pet=await post('pet_profile','Moss',{householdId:house.id,species:'Dog',handling:'PRIVATE PET NOTES'});
  const seat=await post('class_enrollment','Reserved seat',{classId:cls.id,petId:pet.id});
  const path=arrival+'?'+new URLSearchParams({classId:cls.id,classVersion:String(cls.version)});
  const command={...key,staffingId:claim.staffingId,reservationId:seat.id,reservationVersion:seat.version,confirmed:true};
  check(await req('GET',path,other),404);check(await req('POST',arrival,manager,command),404);
  const initial=check(await req('GET',path,trainer),200);assert.equal(initial.entries[0].canRecord,false);
  check(await req('POST',arrival,trainer,command),409);
  check(await req('POST',endpoint+'/mine',trainer,{...key,staffingId:claim.staffingId,decision:'acknowledged',confirmed:true}),200);
  const minePath=endpoint+'/mine?date='+date;
  const upcoming=check(await req('GET',minePath,trainer),200).assignments[0];assert.equal(upcoming.classId,cls.id);assert.equal(upcoming.arrivalWindow,true);assert.equal(upcoming.responseOpen,true);
  assert.equal(check(await req('GET',minePath,other),200).assignments.length,0);
  const realNow=Date.now;
  try{
   Date.now=()=>future.getTime()+60_000;
   const active=check(await req('GET',minePath,trainer),200).assignments[0];assert.equal(active.staffingId,claim.staffingId);assert.equal(active.arrivalWindow,true);assert.equal(active.responseOpen,false);
   assert.doesNotMatch(JSON.stringify(active),/PRIVATE|householdId|reservationId|workerId/);
   check(await req('POST',endpoint+'/mine',trainer,{...key,staffingId:claim.staffingId,decision:'acknowledged',confirmed:true}),409);
   Date.now=()=>future.getTime()+31*60_000;
   assert.equal(check(await req('GET',minePath,trainer),200).assignments.length,0);
  }finally{Date.now=realNow;}
  const ready=check(await req('GET',path,trainer),200);assert.equal(ready.entries[0].canRecord,true);
  const arrived=check(await req('POST',arrival,trainer,command),200);assert.ok(arrived.entries[0].arrival.id);
  assert.deepEqual(check(await req('POST',arrival,trainer,command),200),arrived);
  check(await req('POST',arrival,trainer,{...command,reservationVersion:seat.version+1}),409);
  const reviewed=check(await req('GET',path,manager),200);assert.equal(reviewed.entries[0].arrival.id,arrived.entries[0].arrival.id);assert.equal(reviewed.entries[0].canRecord,false);
  assert.doesNotMatch(JSON.stringify(reviewed),/PRIVATE|householdId|membershipId|workerId|qualificationId/);
  const [unchanged]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,seat.id));assert.equal(unchanged.status,'reserved');assert.equal(unchanged.version,seat.version);assert.deepEqual(unchanged.data,seat.data);
  const [classUnchanged]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,cls.id));assert.equal(classUnchanged.status,'open');assert.equal(classUnchanged.version,cls.version);
  const otherPet=await post('pet_profile','Clover',{householdId:house.id,species:'Dog',handling:'PRIVATE SECOND PET NOTES'}),thirdPet=await post('pet_profile','Fern',{householdId:house.id,species:'Dog',handling:'PRIVATE THIRD PET NOTES'});
  const secondSeat=await post('class_enrollment','Second reserved seat',{classId:cls.id,petId:otherPet.id}),thirdSeat=await post('class_enrollment','Third reserved seat',{classId:cls.id,petId:thirdPet.id});
  const cohortPath=endpoint+'/check-in-cohort',cohort={...key,staffingId:claim.staffingId,commandId:randomUUID(),selection:[{reservationId:secondSeat.id,reservationVersion:secondSeat.version},{reservationId:thirdSeat.id,reservationVersion:thirdSeat.version}],confirmed:true};
  check(await req('POST',cohortPath,manager,cohort),404);check(await req('POST',cohortPath,other,cohort),404);
  check(await req('POST',cohortPath+'/recover',trainer,cohort),409);
  check(await req('POST',cohortPath,trainer,{...cohort,selection:[cohort.selection[0],{...cohort.selection[1],reservationVersion:thirdSeat.version+1}]}),409);
  check(await req('POST',cohortPath,trainer,{...cohort,selection:[cohort.selection[0],{reservationId:seat.id,reservationVersion:seat.version}]}),409);
  const beforeCohort=check(await req('GET',path,trainer),200);assert.equal(beforeCohort.entries.filter((e:any)=>!!e.arrival).length,1);
  const cohortRace=await Promise.all([req('POST',cohortPath,trainer,cohort),req('POST',cohortPath,trainer,cohort)]);
  assert.deepEqual(cohortRace.map(r=>r.statusCode).sort(),[200,201],cohortRace.map(r=>r.body).join('\n'));const receipt=cohortRace[0].json();
  assert.deepEqual(receipt,cohortRace[1].json());assert.equal(receipt.commandId,cohort.commandId);assert.equal(receipt.entries.filter((e:any)=>!!e.arrival).length,3);
  assert.deepEqual(check(await req('POST',cohortPath+'/recover',trainer,{...cohort,selection:[...cohort.selection].reverse()}),200),receipt);
  check(await req('POST',cohortPath+'/recover',other,cohort),404);
  assert.doesNotMatch(JSON.stringify(receipt),/PRIVATE|householdId|membershipId|workerId|qualificationId/);
  for(const s of [secondSeat,thirdSeat]){const [retained]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,s.id));assert.equal(retained.status,'reserved');assert.equal(retained.version,s.version);assert.deepEqual(retained.data,s.data);}
  const departure={...command,departureArrivalId:arrived.entries[0].arrival.id};
  try{
   Date.now=()=>future.getTime()+60_000;
   check(await req('POST',arrival,manager,departure),404);
   check(await req('POST',arrival,other,departure),404);
   check(await req('POST',arrival,trainer,{...departure,departureArrivalId:randomUUID()}),409);
   const left=check(await req('POST',arrival,trainer,departure),201);
   const exact=left.entries.find((e:any)=>e.reservationId===seat.id);
   assert.ok(exact.departure.id);assert.equal(exact.arrival.id,departure.departureArrivalId);assert.equal(exact.canRecordDeparture,false);
   assert.deepEqual(check(await req('POST',arrival,trainer,departure),200),left);
   const activityPath=endpoint+'/activity',start={...key,staffingId:claim.staffingId,commandId:randomUUID(),previousId:null,activity:'started',confirmed:true};
   check(await req('POST',activityPath,manager,start),404);check(await req('POST',activityPath,other,start),404);
   const started=check(await req('POST',activityPath,trainer,start),201);assert.equal(started.activityState,'running');
   const pause={...start,commandId:randomUUID(),previousId:started.activityEvents[0].id,activity:'paused',reason:'rest_needed'};
   check(await req('POST',activityPath,trainer,{...pause,previousId:randomUUID()}),409);
   const paused=check(await req('POST',activityPath,trainer,pause),201);assert.equal(paused.activityState,'paused');
   assert.deepEqual(check(await req('POST',activityPath,trainer,pause),200),paused);
   const stopped=check(await req('POST',activityPath,trainer,{...start,commandId:randomUUID(),previousId:paused.activityEvents.at(-1).id,activity:'ended_early',reason:'operational_limit'}),201);
   assert.equal(stopped.activityState,'ended_early');assert.deepEqual(stopped.availableActivity,[]);
   check(await req('POST',activityPath,trainer,{...start,commandId:randomUUID(),previousId:stopped.activityEvents.at(-1).id,activity:'resumed'}),409);

   const managerView=check(await req('GET',path,manager),200);
   assert.equal(managerView.entries.find((e:any)=>e.reservationId===seat.id).departure.id,exact.departure.id);assert.equal(managerView.activityState,'ended_early');assert.deepEqual(managerView.availableActivity,[]);
   const [stillReserved]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,seat.id));assert.equal(stillReserved.status,'reserved');assert.equal(stillReserved.version,seat.version);assert.deepEqual(stillReserved.data,seat.data);
  }finally{Date.now=realNow;}
  assert.equal(check(await req('GET',ops),200).records.some((x:any)=>['private_class_reservation_arrival','private_class_reservation_departure'].includes(x.kind)),false);
 }finally{
  await app.close();const ids=people.map(p=>p.currentTenantId);if(ids.length){await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));if(moduleId)await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));}
  for(const p of people.reverse())await cleanupUser(p.id);if(moduleId)await cleanupModule(moduleId);
 }
});
