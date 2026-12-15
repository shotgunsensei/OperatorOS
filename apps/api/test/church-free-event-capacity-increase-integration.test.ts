import assert from 'node:assert/strict';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers, users } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('One exact internal free-event registration increase promotes current eligible FIFO and makes prior readiness historical',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-resource-outage-disposable-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default();
  const actors:Actor[]=[];
  const actor=async()=>{const next=await createTestUser();actors.push(next);return next;};
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  try {
    const owner=await actor(),staff=await actor(),retired=await actor(),suspended=await actor(),
      nextA=await actor(),nextB=await actor(),stillWaiting=await actor(),outsider=await actor();
    const tenant=owner.currentTenantId;
    const module=fixture=await createTestModule(slug);
    await db.insert(tenantUsers).values([staff,retired,suspended,nextA,nextB,stillWaiting].map(user=>({tenantId:tenant,userId:user.id,role:'member' as const})));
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
    check(await post('volunteer_qualification','Synthetic operational proof',{volunteerId:worker.id,code:'EVENT-DESK',
      from:date,through:date,proofRef:'QF-EXACTEVENT',adultAttestation:'verified'}),201);
    const vacancy=check(await post('coverage','Opening desk duty',{serviceId,assignment:'',volunteerId:'',handoff:'',
      qualificationCode:'EVENT-DESK'}),201);
    const assigned=check(await patch(vacancy,'assigned',owner,{assignment:'Synthetic trained adult opener',volunteerId:worker.id}),200);
    const duty=check(await patch(assigned,'confirmed'),200);
    const draft=check(await post('church_free_event','Synthetic event',{date,time:'10:30',location:'East Hall',capacity:'1'}),201);
    const event=check(await patch(draft,'open'),200);
    const memberView=()=>app.inject({method:'GET',url:base+'/free-events',headers:headers(staff)});
    const path=base+'/free-events-readiness/'+event.id;
    const api=(step:string,payload?:Record<string,unknown>,user=owner)=>app.inject({method:payload?'POST':'GET',
      url:path+step,headers:headers(user),...(payload?{payload}:{})});
    const plan={eventVersion:event.version,roomReservationId:room.id,roomReservationVersion:room.version,serviceId,serviceVersion:1,
      coverageId:duty.id,coverageVersion:duty.version,durationMinutes:60,verifiedSeatLimit:1,deskPlan:'alternate-desk-verified',
      adultLeadVerified:true,seatLimitVerified:true};
    check(await api('/review',plan,staff),404);
    check(await api('/review',plan,outsider),404);
    check(await api('/review',{...plan,durationMinutes:120}),409);
    check(await api('/review',{...plan,coverageVersion:duty.version-1}),409);
    const first=check(await api('/review',plan),200).review;
    assert.equal(first.checks.deskPlan,'alternate-desk-verified');
    assert.equal(first.checks.seats,1);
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
    const join=(who:Actor)=>app.inject({method:'POST',url:base+'/free-events/request',headers:headers(who),payload:{
      action:'register',eventId:event.id,eventVersion:event.version,requestId:crypto.randomUUID(),
    }});
    const firstSeat=check(await join(staff),200);
    assert.equal(firstSeat.status,'confirmed');
    for(const who of [retired,suspended,nextA,nextB,stillWaiting])assert.equal(check(await join(who),200).status,'waitlisted');
    await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,retired.id)));
    await db.update(users).set({status:'suspended'}).where(eq(users.id,suspended.id));
    const route=base+'/free-events/'+event.id+'/coordinator';
    const queue=()=>app.inject({method:'GET',url:route,headers:headers(owner)});
    const original=check(await queue(),200).registrations as Array<{id:string;userId:string;status:string}>;
    const fifo=original.filter(row=>row.status==='waitlisted'&&row.userId!==retired.id&&row.userId!==suspended.id).map(row=>row.id);
    assert.equal(fifo.length,3);
    const command={eventVersion:event.version,expectedCapacity:1,capacity:3,requestId:crypto.randomUUID(),
      seatLimitVerified:true,confirmed:true,reason:'seating-plan-reviewed'};
    const change=(body:Record<string,unknown>,actor=owner)=>app.inject({method:'POST',url:route+'/increase-capacity',headers:headers(actor),payload:body});
    check(await change(command,staff),403);
    assert.notEqual((await change(command,outsider)).statusCode,200);
    check(await change({...command,seatLimitVerified:false}),400);
    check(await change({...command,expectedCapacity:3,capacity:2}),409);
    check(await change({...command,eventVersion:event.version-1}),409);
    const competing={...command,requestId:crypto.randomUUID()};
    const changes=await Promise.all([change(command),change(competing)]);
    assert.deepEqual(changes.map(result=>result.statusCode).sort(),[200,409]);
    const index=changes[0].statusCode===200?0:1;
    const raised=check(changes[index],200);
    assert.deepEqual(check(await change(index===0?command:competing),200),raised);
    assert.deepEqual(raised,{receiptId:raised.receiptId,capacity:3,newVersion:event.version+1,promotedCount:2});
    const revised=check(await queue(),200).registrations as Array<{id:string;userId:string;status:string}>;
    assert.deepEqual(revised.filter(row=>row.status==='confirmed').map(row=>row.id),[
      original.find(row=>row.userId===staff.id)!.id,...fifo.slice(0,2),
    ]);
    assert.ok(revised.some(row=>row.userId===retired.id&&row.status==='waitlisted'));
    assert.ok(revised.some(row=>row.userId===suspended.id&&row.status==='waitlisted'));
    assert.equal(revised.find(row=>row.id===fifo[2])?.status,'waitlisted');
    assert.equal(check(await memberView(),200).events[0].registrationId,original.find(row=>row.userId===staff.id)!.id);
    const old=check(await api('/latest'),200);
    assert.equal(old.current,false);
    assert.deepEqual(old.receipt,receipt);
    check(await api('/review',plan),409);
    const reviewAgain=check(await api('/review',{...plan,eventVersion:raised.newVersion,verifiedSeatLimit:3}),200).review;
    assert.equal(reviewAgain.checks.seats,3);
    const raw=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenant),
      eq(moduleWorkflowItems.itemType,'industry_v1:church_free_event_capacity_increase')));
    assert.equal(raw.length,1);
    assert.equal(raw[0].data.oldCapacity,1);
    assert.equal(raw[0].data.originalConfirmedCount,1);
    assert.equal(raw[0].data.promotedCount,2);
    const visible=check(await list(),200).records as Array<{id:string;version:number;data:Record<string,unknown>}>;
    assert.equal(visible.some(row=>row.id===raised.receiptId||row.id===receipt.id),false);
    assert.deepEqual(visible.find(row=>row.id===room.id)?.data,room.data);
    const closed=check(await patch({id:event.id,version:raised.newVersion},'closed'),200);
    check(await change({...command,eventVersion:closed.version,expectedCapacity:3,capacity:4,requestId:crypto.randomUUID()}),409);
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
