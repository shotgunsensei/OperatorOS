import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Staffed adult check-in retains exactly one immutable current-role receipt under concurrent verification',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-adult-attendance-disposable-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default();
  const actors:Actor[]=[];
  const actor=async()=>{const next=await createTestUser();actors.push(next);return next;};
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  try {
    const owner=await actor(),staff=await actor(),outsider=await actor();
    const tenant=owner.currentTenantId;
    const module=fixture=await createTestModule(slug);
    await db.insert(tenantUsers).values({tenantId:tenant,userId:staff.id,role:'member'});
    await db.insert(tenantModules).values([tenant,outsider.currentTenantId].map(tenantId=>({
      tenantId,moduleId:module.id,source:'admin' as const,allowAllMembers:true,status:'enabled' as const,
    })));
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:staff.id,moduleId:module.id,accessLevel:'user'});
    const headers=(user:Actor)=>({authorization:'Bearer '+signToken({
      userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
    }),'x-tenant-id':user.id===outsider.id?user.currentTenantId:tenant});
    await app.register((await import('@fastify/cookie')).default);
    await registerIndustryOperationsRoutes(app);
    await app.ready();
    const post=(kind:string,title:string,data:Record<string,unknown>,user=owner,status?:string)=>
      app.inject({method:'POST',url:base,headers:headers(user),payload:{kind,title,data,...(status?{status}:{})}});
    const patch=(record:{id:string;version:number},status:string,user=owner,data?:Record<string,unknown>)=>
      app.inject({method:'PATCH',url:base+'/'+record.id,headers:headers(user),payload:{status,expectedVersion:record.version,...(data?{data}:{})}});
    const list=(user=owner)=>app.inject({method:'GET',url:base,headers:headers(user)});
    function check(r:{statusCode:number;body:string;json:()=>any},status:number) {
      assert.equal(r.statusCode,status,r.body);return r.json();
    }
    const date='2027-12-05';
    const service=check(await post('service','Sunday',{date,time:'09:00',location:'Fixture Hall',handoff:''}),201);
    const adult=check(await post('volunteer','Verified adult',{team:'AV',roleNotes:''}),201);
    const foreign=check(await post('volunteer','Other tenant adult',{team:'AV',roleNotes:''},outsider),201);
    const open=check(await post('coverage','Sound desk',{serviceId:service.id,assignment:'',handoff:'',volunteerId:''}),201);
    const assigned=check(await patch(open,'assigned',owner,{assignment:'Verified adult',volunteerId:adult.id}),200);
    const data={serviceId:service.id,serviceDate:date,serviceVersion:String(service.version),coverageId:assigned.id,
      coverageVersion:String(assigned.version),volunteerId:adult.id};
    const arrival=(evidence:Record<string,unknown>,actor=owner,title='Sound desk')=>post('volunteer_attendance',title,evidence,actor);
    check(await arrival(data,staff),403);
    check(await arrival(data,outsider),404);
    check(await arrival({...data,volunteerId:foreign.id}),404);
    check(await arrival(data),409);
    const confirmed=check(await patch(assigned,'confirmed'),200);
    check(await arrival(data),409);
    const exact={...data,coverageVersion:String(confirmed.version)};
    check(await arrival(exact,owner,'Different role'),409);
    const blackout=check(await post('volunteer_blackout','Unavailable',{volunteerId:adult.id,from:date,through:date}),201);
    check(await arrival(exact),409);
    check(await patch(blackout,'withdrawn'),200);
    const races=await Promise.all([arrival(exact),arrival(exact)]);
    assert.deepEqual(races.map(r=>r.statusCode).sort(),[201,409]);
    const receipt=races.find(r=>r.statusCode===201)!.json();
    assert.equal(receipt.status,'checked_in');
    assert.deepEqual(receipt.data,exact);
    check(await patch(receipt,'checked_in'),409);
    assert.equal(check(await list(),200).records.filter((r:{kind:string})=>r.kind==='volunteer_attendance').length,1);
    assert.equal(check(await list(staff),200).records.some((r:{id:string})=>r.id===receipt.id),false);
    assert.equal(check(await list(outsider),200).records.some((r:{id:string})=>r.id===receipt.id),false);
    check(await patch(service,'completed'),200);
    check(await arrival(exact),409);

    const campus=check(await post('church_campus','Eastern service campus',{code:'EAST',timeZone:'America/New_York'}),201);
    const series=check(await post('church_service_series','Overnight service series',{campusId:campus.id}),201);
    const night='2027-12-12',following='2027-12-13';
    check(await post('church_series_version','Exact overnight service version',{seriesId:series.id,effectiveFrom:night,
      weeklyDay:'0',time:'23:30',durationMinutes:'90',location:'Hall',serviceName:'Overnight service'}),201);
    const cadence=(step:string,input:Record<string,unknown>)=>app.inject({method:'POST',url:base+'/campus-schedule'+step,headers:headers(owner),payload:input});
    const query={seriesId:series.id,date:night};
    const review=check(await cadence('/preview',query),200).review;
    const nightlyId=check(await cadence('/materialize',{...query,digest:review.digest}),200).serviceId;
    const nightly=check(await list(),200).records.find((r:{id:string})=>r.id===nightlyId);
    assert.equal(nightly.data.recurringCampusId,campus.id);
    const openNight=check(await post('coverage','Overnight sound desk',{serviceId:nightlyId,assignment:'',handoff:'',volunteerId:''}),201);
    const assignedNight=check(await patch(openNight,'assigned',owner,{assignment:adult.title,volunteerId:adult.id}),200);
    const confirmedNight=check(await patch(assignedNight,'confirmed'),200);
    const nighttimeArrival={serviceId:nightlyId,serviceVersion:String(nightly.version),serviceDate:night,coverageId:confirmedNight.id,
      coverageVersion:String(confirmedNight.version),volunteerId:adult.id};
    const nightBlock=check(await post('volunteer_blackout','Unavailable on final occupied day',{
      volunteerId:adult.id,from:following,through:following,
    }),201);
    const denied=check(await arrival(nighttimeArrival,owner,'Overnight sound desk'),409);
    assert.match(denied.error,/unavailable during the occupied service dates/);
    const untouched=check(await list(),200).records;
    assert.deepEqual(untouched.find((r:{id:string})=>r.id===confirmedNight.id),confirmedNight);
    assert.deepEqual(untouched.filter((r:{kind:string})=>r.kind==='volunteer_attendance'),[receipt]);
    check(await patch(nightBlock,'withdrawn'),200);
    const recordedNight=check(await arrival(nighttimeArrival,owner,'Overnight sound desk'),201);
    assert.deepEqual(recordedNight.data,nighttimeArrival);
    check(await arrival(nighttimeArrival,owner,'Overnight sound desk'),409);

    // Same durable current-role guard for a real manager-observed cohort.
    const groupDate='2027-12-19',groupService=check(await post('service','Morning adult arrivals',{date:groupDate,time:'10:00',location:'Fixture Hall',handoff:''}),201);
    const groupRows=[];
    for(const role of ['Door volunteer','Music volunteer']){
      const person=check(await post('volunteer','Adult '+role,{team:'Service',roleNotes:''}),201);
      const slot=check(await post('coverage',role,{serviceId:groupService.id,assignment:'',handoff:'',volunteerId:''}),201);
      const assignedSlot=check(await patch(slot,'assigned',owner,{assignment:person.title,volunteerId:person.id}),200);
      const exactSlot=check(await patch(assignedSlot,'confirmed'),200);
      groupRows.push({coverageId:exactSlot.id,coverageVersion:exactSlot.version,volunteerId:person.id});
    }
    const batchPath=base+'/adult-attendance-batch/'+groupService.id;
    const batch={requestId:randomUUID(),serviceVersion:groupService.version,serviceDate:groupDate,observedEachAdult:true,rows:groupRows};
    const submit=(payload:unknown,user=owner)=>app.inject({method:'POST',url:batchPath,headers:headers(user),payload});
    check(await submit(batch,staff),404);check(await submit(batch,outsider),404);
    check(await submit({...batch,rows:[groupRows[0],{...groupRows[1],coverageVersion:groupRows[1].coverageVersion+1}]}),409);
    const initialRows=check(await list(),200).records;assert.equal(initialRows.filter((r:{kind:string;data:{serviceId?:string}})=>r.kind==='volunteer_attendance'&&r.data.serviceId===groupService.id).length,0);
    const groupRaces=await Promise.all([submit(batch),submit(batch)]);assert.deepEqual(groupRaces.map(r=>r.statusCode).sort(),[200,201]);
    const groupReceipt=groupRaces.find(r=>r.statusCode===201)!.json();assert.equal(groupReceipt.rows.length,2);assert.deepEqual(groupRaces.find(r=>r.statusCode===200)!.json(),groupReceipt);
    check(await submit({...batch,rows:[...groupRows].reverse()}),409);check(await submit({...batch,requestId:randomUUID()}),409);
    const recovery=await app.inject({method:'GET',url:batchPath+'/receipts/'+batch.requestId,headers:headers(owner)});assert.deepEqual(check(recovery,200),groupReceipt);
    check(await app.inject({method:'GET',url:batchPath+'/receipts/'+batch.requestId,headers:headers(staff)}),404);
    const savedRows=check(await list(),200).records.filter((r:{kind:string;data:{serviceId?:string}})=>r.kind==='volunteer_attendance'&&r.data.serviceId===groupService.id);
    assert.equal(savedRows.length,2);assert.deepEqual(savedRows.map((r:{id:string})=>r.id).sort(),groupReceipt.rows.map((r:{id:string})=>r.id).sort());

  } finally {
    await app.close();
    const ids=actors.map(user=>user.currentTenantId);
    if(ids.length) {
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      if(fixture) {
        await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),inArray(tenantUserModuleAccess.moduleId,[fixture.id])));
        await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),inArray(tenantModules.moduleId,[fixture.id])));
      }
    }
    for(const user of actors.reverse())await cleanupUser(user.id);
    if(fixture)await cleanupModule(fixture.id);
  }
});
