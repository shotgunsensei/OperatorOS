import assert from 'node:assert/strict';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Late callout assigns one qualified reserve from the exact event release without confirming attendance',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-resource-outage-disposable-only';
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
    const sunday=new Date(Date.now()+14*86_400_000);
    sunday.setUTCDate(sunday.getUTCDate()+((7-sunday.getUTCDay())%7));
    const date=sunday.toISOString().slice(0,10);
    const campus=check(await post('church_campus','Eastern campus',{code:'EAST',timeZone:'America/New_York'}),201);
    const asset=check(await post('church_resource','Event room',{code:'ROOM-EVENT',category:'room',location:'East Hall',
      campusId:campus.id,campusTimeZone:'America/New_York'}),201);
    const proposed=check(await post('resource_reservation','Exact venue booking',{resourceId:asset.id,date,
      setupStart:'10:00',useStart:'10:15',useEnd:'12:00',resetEnd:'12:30'}),201);
    const room=check(await patch(proposed,'approved'),200);
    const series=check(await post('church_service_series','Event adult staffing',{campusId:campus.id}),201);
    check(await post('church_series_version','Exact event crew shift',{seriesId:series.id,effectiveFrom:date,weeklyDay:'0',
      time:'10:00',durationMinutes:'120',location:'East Hall',serviceName:'Opening crew'}),201);
    const cad=(step:string,payload:Record<string,unknown>)=>app.inject({method:'POST',url:base+'/campus-schedule'+step,headers:headers(owner),payload});
    const query={seriesId:series.id,date};
    const scoped=check(await cad('/preview',query),200).review;
    const serviceId=check(await cad('/materialize',{...query,digest:scoped.digest}),200).serviceId;
    const worker=check(await post('volunteer','Synthetic trained adult opener',{team:'Ops',roleNotes:'Not returned'}),201);
    const proof=check(await post('volunteer_qualification','Synthetic operational proof',{volunteerId:worker.id,code:'EVENT-DESK',
      from:date,through:date,proofRef:'QF-EXACTEVENT',adultAttestation:'verified'}),201);
    const vacancy=check(await post('coverage','Opening desk duty',{serviceId,assignment:'',volunteerId:'',handoff:'',
      qualificationCode:'EVENT-DESK'}),201);
    const assigned=check(await patch(vacancy,'assigned',owner,{assignment:'Synthetic trained adult opener',volunteerId:worker.id}),200);
    const duty=check(await patch(assigned,'confirmed'),200);
    const draft=check(await post('church_free_event','Synthetic event',{date,time:'10:30',location:'East Hall',capacity:'20'}),201);
    const event=check(await patch(draft,'open'),200);
    const memberView=()=>app.inject({method:'GET',url:base+'/free-events',headers:headers(staff)});
    const untouched=check(await memberView(),200);
    const path=base+'/free-events-readiness/'+event.id;
    const api=(step:string,payload?:Record<string,unknown>,user=owner)=>app.inject({method:payload?'POST':'GET',
      url:path+step,headers:headers(user),...(payload?{payload}:{})});
    const plan={eventVersion:event.version,roomReservationId:room.id,roomReservationVersion:room.version,serviceId,serviceVersion:1,
      coverageId:duty.id,coverageVersion:duty.version,durationMinutes:60,verifiedSeatLimit:20,deskPlan:'alternate-desk-verified',
      adultLeadVerified:true,seatLimitVerified:true};
    check(await api('/review',plan,staff),404);
    check(await api('/review',plan,outsider),404);
    check(await api('/review',{...plan,durationMinutes:120}),409);
    check(await api('/review',{...plan,verifiedSeatLimit:19}),409);
    check(await api('/review',{...plan,coverageVersion:duty.version-1}),409);
    const first=check(await api('/review',plan),200).review;
    assert.equal(first.checks.deskPlan,'alternate-desk-verified');
    assert.equal(first.checks.seats,20);
    assert.equal(first.checks.room,'Event room');
    const confirmation={...plan,expectedDigest:first.digest,confirmed:true};
    check(await api('/release',{...confirmation,confirmed:false}),400);
    check(await api('/release',{...confirmation,expectedDigest:'0'.repeat(64)}),409);
    const race=await Promise.all([api('/release',confirmation),api('/release',confirmation)]);
    assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,201]);
    const receipt=race[0].json().receipt;
    assert.deepEqual(race[1].json().receipt,receipt);
    const latestResponse=await api('/latest');
    assert.equal(latestResponse.headers['cache-control'],'private, no-store');
    const latest=check(latestResponse,200);
    assert.equal(latest.current,true);
    assert.equal(latest.receipt.id,receipt.id);
    assert.doesNotMatch(latestResponse.body,/Synthetic trained adult opener|Not returned/);
    check(await patch(proof,'revoked'),200);
    const nowBlocked=check(await api('/latest'),200);
    assert.equal(nowBlocked.current,false);
    assert.match(nowBlocked.reason,/qualification/i);
    check(await api('/release',confirmation),409);
    const reserve=check(await post('volunteer','Synthetic exact reserve',{team:'Ops',roleNotes:''}),201);
    const request={releaseId:receipt.id,coverageVersion:duty.version,candidateId:reserve.id,candidateVersion:reserve.version,
      reportedUnavailable:true,adultReserveVerified:true};
    check(await api('/reserve/review',request,staff),404);
    check(await api('/reserve/review',request,outsider),404);
    check(await api('/reserve/review',{...request,releaseId:crypto.randomUUID()}),409);
    check(await api('/reserve/review',{...request,candidateVersion:reserve.version+1}),409);
    check(await api('/reserve/review',{...request,candidateId:worker.id,candidateVersion:worker.version}),409);
    check(await api('/reserve/review',request),409);
    check(await post('volunteer_qualification','Synthetic reserve qualification',{volunteerId:reserve.id,code:'EVENT-DESK',
      from:date,through:date,proofRef:'QF-RESEVENT',adultAttestation:'verified'}),201);
    const canPrepare=check(await api('/reserve/review',request),200).review;
    assert.equal(canPrepare.resultState,'assigned-awaiting-confirmation');
    assert.equal(canPrepare.qualificationCode,'EVENT-DESK');
    const sameBefore=check(await list(),200).records.find((r:{id:string})=>r.id===duty.id);
    assert.deepEqual(sameBefore,duty);
    const blackout=check(await post('volunteer_blackout','Synthetic unavailable reserve',{volunteerId:reserve.id,from:date,through:date}),201);
    const action={...request,expectedDigest:canPrepare.digest,confirmed:true};
    const cannotConfirm=check(await api('/reserve/confirm',action),409);
    assert.match(cannotConfirm.error,/unavailable/i);
    assert.deepEqual(check(await list(),200).records.find((r:{id:string})=>r.id===duty.id),duty);
    check(await patch(blackout,'withdrawn'),200);
    const preview=check(await api('/reserve/review',request),200).review;
    check(await api('/reserve/confirm',{...action,expectedDigest:'0'.repeat(64)}),409);
    const both=await Promise.all([api('/reserve/confirm',{...action,expectedDigest:preview.digest}),
      api('/reserve/confirm',{...action,expectedDigest:preview.digest})]);
    assert.deepEqual(both.map(r=>r.statusCode).sort(),[200,201]);
    const replacement=both[0].json().receipt;
    assert.deepEqual(both[1].json().receipt,replacement);
    const current=check(await api('/latest'),200);
    assert.equal(current.current,false);
    assert.deepEqual(current.receipt,receipt);
    assert.deepEqual(current.replacementReceipt,replacement);
    const history=check(await list(),200).records as Array<{id:string;kind:string;status:string;version:number;data:Record<string,unknown>}>;
    const finalDuty=history.find(r=>r.id===duty.id);
    assert.equal(finalDuty?.status,'assigned');
    assert.equal(finalDuty?.version,duty.version+1);
    assert.equal(finalDuty?.data.volunteerId,reserve.id);
    assert.equal(finalDuty?.data.qualificationCode,'EVENT-DESK');
    assert.equal(history.find(r=>r.id===replacement.coverageReceiptId)?.data.previousVolunteerId,worker.id);
    assert.equal(history.find(r=>r.id===replacement.coverageReceiptId)?.data.fromStatus,'confirmed');
    assert.equal(history.some(r=>r.kind==='volunteer_attendance'),false);
    check(await api('/reserve/confirm',{...action,expectedDigest:preview.digest,candidateId:worker.id}),409);
    check(await post('church_resource_outage','Synthetic interruption',{resourceId:asset.id,startDate:date,startTime:'10:45',
      endDate:date,endTime:'11:00',reason:'maintenance'}),201);
    const conflict=check(await api('/review',plan),409);
    assert.match(conflict.error,/out of service/i);
    assert.deepEqual(check(await memberView(),200),untouched);
    assert.equal(check(await list(),200).records.some((r:{id:string})=>r.id===receipt.id),false);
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
