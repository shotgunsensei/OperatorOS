import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Materialized service exact resource link checks campus, whole elapsed use window, outages, overlap, freshness and role',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-campus-schedule-disposable-only';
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
    const self=base+'/campus-schedule';
    const call=(path:string,payload:Record<string,unknown>,user=owner)=>app.inject({
      method:'POST',url:self+path,headers:headers(user),payload});

    const dateRef=new Date(Date.now()+14*86400000);
    dateRef.setUTCDate(dateRef.getUTCDate()+((7-dateRef.getUTCDay())%7));
    const date=dateRef.toISOString().slice(0,10);
    const nextDate=new Date(dateRef.getTime()+86400000).toISOString().slice(0,10);
    const campus=(title:string,code:string,timeZone:string)=>post('church_campus',title,{code,timeZone});
    const main=check(await campus('Main campus','MAIN','America/New_York'),201);
    const other=check(await campus('Other campus','OTHER','America/New_York'),201);
    const series=check(await post('church_service_series','Evening service series',{campusId:main.id}),201);
    const version=check(await post('church_series_version','Evening version',{seriesId:series.id,effectiveFrom:date,
      weeklyDay:'0',time:'23:00',location:'Main Hall',serviceName:'Evening service',durationMinutes:'90'}),201);
    const reviewed=check(await call('/preview',{seriesId:series.id,date}),200).review;
    const result=check(await call('/materialize',{seriesId:series.id,date,digest:reviewed.digest}),200);
    const read=async()=>check(await list(),200).records as Array<{id:string;kind:string;status:string;version:number;data:Record<string,string>}>;
    // Exact signed list is the fresh source, not preview title/time.
    const source=(await read()).find(row=>row.id===result.serviceId)!;
    assert.equal(source.data.recurringVersionId,version.id);
    const room=(campusId:string,code:string)=>post('church_resource',code,{code,category:'room',location:'Internal room',campusId,campusTimeZone:'America/New_York'});
    const hall=check(await room(main.id,'MAIN-1'),201);
    const otherRoom=check(await room(other.id,'OTHER-1'),201);
    const spare=check(await room(main.id,'MAIN-2'),201);
    const outageRoom=check(await room(main.id,'MAIN-3'),201);
    const occupiedRoom=check(await room(main.id,'MAIN-4'),201);
    const reserveRoom=check(await room(main.id,'MAIN-5'),201);
    const data={resourceId:hall.id,date,setupStart:'22:30',useStart:'23:00',useEnd:'00:30',resetEnd:'01:00',useEndDate:nextDate,resetDate:nextDate,
      serviceId:source.id,serviceVersion:String(source.version)};
    const reserve=(title:string,fields:Record<string,unknown>=data,user=owner)=>post('resource_reservation',title,fields,user);
    check(await reserve('Member forbidden',data,staff),403);
    check(await reserve('Cross tenant link',data,outsider),404);
    check(await reserve('Wrong campus',{...data,resourceId:otherRoom.id}),409);
    check(await reserve('Stale service',{...data,serviceVersion:String(source.version+1)}),409);
    check(await reserve('Short use',{...data,useEnd:'00:00'}),409);
    const standalone={...data,resourceId:occupiedRoom.id};
    const {serviceId:_,serviceVersion:__,...plain}=standalone;
    const existing=check(await reserve('Existing approval',plain),201);
    check(await patch(existing,'approved'),200);
    check(await reserve('Conflicting link',{...data,resourceId:occupiedRoom.id}),409);
    check(await post('church_resource_outage','Maintenance outage',{resourceId:outageRoom.id,startDate:date,startTime:'22:45',
      endDate:nextDate,endTime:'00:45',reason:'maintenance'}),201);
    check(await reserve('Outage conflict',{...data,resourceId:outageRoom.id}),409);
    const pending=check(await reserve('Linked hall'),201);
    assert.equal(pending.status,'requested');
    assert.equal(pending.data.serviceId,source.id);assert.equal(pending.data.serviceVersion,String(source.version));
    check(await reserve('Duplicate retry'),409);
    const reopened=(await read()).find(row=>row.id===pending.id)!;
    assert.deepEqual(reopened.data,pending.data);assert.equal(reopened.status,'requested');
    check(await patch(pending,'approved',staff),403);
    check(await patch(pending,'approved',owner,{serviceId:'',serviceVersion:''}),409);
    const approved=check(await patch(pending,'approved'),200);
    assert.deepEqual(approved.data,pending.data);
    // A normal move may not silently detach the link or shift it away from the actual service.
    const move=(draft:Record<string,unknown>)=>app.inject({method:'POST',url:base+'/resource-reschedule/review',headers:headers(owner),payload:draft});
    check(await move({reservationId:approved.id,reservationVersion:approved.version,date,setupStart:'22:45',reason:'avoid-conflict'}),409);
    const hallOutage=check(await post('church_resource_outage','Replacement outage',{resourceId:hall.id,startDate:date,startTime:'22:45',
      endDate:nextDate,endTime:'00:45',reason:'maintenance'}),201);
    const replace=(step:string,payload:Record<string,unknown>)=>app.inject({method:'POST',url:base+'/resource-replacement/'+step,headers:headers(owner),payload});
    const replacement={reservationId:approved.id,reservationVersion:approved.version,outageId:hallOutage.id,outageVersion:hallOutage.version,candidateId:spare.id};
    const replacementReview=check(await replace('review',replacement),200).review;
    const receipt=check(await replace('confirm',{...replacement,reviewDigest:replacementReview.digest,confirmed:true}),200).receipt;
    const moved=(await read()).find(row=>row.id===receipt.replacementId)!;
    assert.equal(moved.status,'approved');
    assert.equal(moved.data.resourceId,spare.id);
    assert.equal(moved.data.serviceId,source.id);
    assert.equal(moved.data.serviceVersion,String(source.version));
    const next=check(await reserve('Pending spare',{...data,resourceId:reserveRoom.id}),201);
    // Reconcile two distinct campus services in one reviewed native pending-room batch.
    const batchService=async(campusId:string,name:string,time:string)=>{
      const b=check(await post('church_service_series',name,{campusId}),201);
      check(await post('church_series_version',name+' version',{seriesId:b.id,effectiveFrom:date,weeklyDay:'0',time,location:'Room',serviceName:name,durationMinutes:'90'}),201);
      const v=check(await call('/preview',{seriesId:b.id,date}),200).review;
      const made=check(await call('/materialize',{seriesId:b.id,date,digest:v.digest}),200);
      return (await read()).find(row=>row.id===made.serviceId)!;
    };
    const a=await batchService(main.id,'Reconcile morning','10:00'),b=await batchService(other.id,'Reconcile late','23:00');
    const ar=check(await room(main.id,'RECON-MAIN'),201),br=check(await room(other.id,'RECON-OTHER'),201);
    const reconcile=(step:string,payload:Record<string,unknown>,user=owner)=>app.inject({method:'POST',url:base+'/room-reconciliation/'+step,headers:headers(user),payload});
    const selected=[{serviceId:a.id,serviceVersion:a.version,roomId:ar.id,roomVersion:ar.version},{serviceId:b.id,serviceVersion:b.version,roomId:br.id,roomVersion:br.version}];
    const roomDraft={selections:selected,setupMinutes:15,resetMinutes:30};
    const arBlocked=check(await room(main.id,'RECON-BLOCKED'),201);
    const priorMorning=check(await reserve('Existing morning reservation',{resourceId:arBlocked.id,date,setupStart:'09:45',useStart:'10:00',useEnd:'11:30',resetEnd:'12:00'}),201);
    check(await patch(priorMorning,'approved'),200);
    const compared={serviceId:a.id,serviceVersion:a.version,setupMinutes:15,resetMinutes:30,rooms:[{roomId:ar.id,roomVersion:ar.version},{roomId:arBlocked.id,roomVersion:arBlocked.version}]};
    const countBefore=(await read()).filter(row=>row.kind==='resource_reservation').length;
    check(await reconcile('options',compared,staff),404);check(await reconcile('options',compared,outsider),404);
    check(await reconcile('options',{...compared,rooms:[compared.rooms[0],{...compared.rooms[1],roomVersion:arBlocked.version+1}]}),409);
    const optionResult=check(await reconcile('options',compared),200);
    assert.equal(optionResult.tenantId,tenant);assert.equal(optionResult.serviceId,a.id);
    assert.equal(optionResult.options.find((o:any)=>o.roomId===ar.id).available,true);
    assert.equal(optionResult.options.find((o:any)=>o.roomId===arBlocked.id).available,false);
    assert.equal((await read()).filter(row=>row.kind==='resource_reservation').length,countBefore);

    check(await reconcile('review',roomDraft,staff),404);
    check(await reconcile('review',roomDraft,outsider),404);
    const r=check(await reconcile('review',roomDraft),200).review;
    assert(r.entries.every((e:any)=>!e.reason&&e.window));
    const late=r.entries.find((e:any)=>e.serviceId===b.id);assert.equal(late.window.useEndDate,nextDate);assert.equal(late.window.useEnd,'00:30');assert.equal(late.window.resetEnd,'01:00');
    const command={...roomDraft,requestId:randomUUID(),digest:r.digest,selectedServiceIds:[a.id,b.id],confirmed:true};
    const changed={...command,setupMinutes:30};check(await reconcile('confirm',changed),409);
    const [firstConfirm,retryConfirm]=await Promise.all([reconcile('confirm',command),reconcile('confirm',command)]);
    const made=check(firstConfirm,200).receipt;assert.deepEqual(check(retryConfirm,200).receipt,made);
    assert.equal(made.entries.length,2);assert(made.entries.every((e:any)=>e.currentStatus==='requested'));
    check(await reconcile('confirm',{...command,resetMinutes:0}),409);
    const exact=(await read()).find(row=>row.id===made.entries.find((e:any)=>e.serviceId===a.id).reservationId)!;
    assert.equal(exact.data.serviceId,a.id);assert.equal(exact.data.serviceVersion,String(a.version));check(await patch(exact,'approved'),200);
    const linked=check(await reconcile('review',roomDraft),200).review;
    assert.equal(linked.entries.find((e:any)=>e.serviceId===a.id).links[0].state,'verified-hold');
    assert.equal(linked.entries.find((e:any)=>e.serviceId===b.id).links[0].state,'pending-review');
    assert(linked.entries.every((e:any)=>e.reason));
    check(await reconcile('confirm',{...command,requestId:randomUUID(),digest:linked.digest}),409);
    const history=check(await app.inject({method:'GET',url:base+'/room-reconciliation/history',headers:headers(owner)}),200).receipts[0];
    assert.equal(history.entries.find((e:any)=>e.serviceId===a.id).currentStatus,'approved');
    assert.equal(history.entries.find((e:any)=>e.serviceId===b.id).currentStatus,'requested');
    const cancelledService=check(await patch(source,'cancelled'),200);
    check(await patch(next,'approved'),409);
    check(await patch(next,'cancelled'),200);
    const latest=await read();
    assert.deepEqual(latest.find(row=>row.id===approved.id)?.data,approved.data);
    assert.equal(latest.find(row=>row.id===approved.id)?.status,'cancelled');
    assert.deepEqual(latest.find(row=>row.id===moved.id)?.data,moved.data);
    assert.equal(latest.find(row=>row.id===moved.id)?.status,'approved');
    assert.equal(latest.find(row=>row.id===cancelledService.id)?.status,'cancelled');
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
