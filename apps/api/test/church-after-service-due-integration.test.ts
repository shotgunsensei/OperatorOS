import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Manager due queue uses archived service campus date and preserves exact owner acknowledgement/completion',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-after-service-due-queue-disposable-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default();
  const actors:Actor[]=[];
  const actor=async()=>{const next=await createTestUser();actors.push(next);return next;};
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  try {
    const owner=await actor(),assignee=await actor(),other=await actor(),outsider=await actor();
    const tenant=owner.currentTenantId;
    const module=fixture=await createTestModule(slug);
    await db.insert(tenantUsers).values([assignee,other].map(user=>({tenantId:tenant,userId:user.id,role:'member' as const})));
    await db.insert(tenantModules).values([tenant,outsider.currentTenantId].map(tenantId=>({
      tenantId,moduleId:module.id,source:'admin' as const,allowAllMembers:false,status:'enabled' as const,
    })));
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:owner.id,moduleId:module.id,accessLevel:'manager'});
    const headers=(user:Actor)=>({authorization:'Bearer '+signToken({
      userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
    }),'x-tenant-id':user.id===outsider.id?user.currentTenantId:tenant});
    await app.register((await import('@fastify/cookie')).default);
    await registerIndustryOperationsRoutes(app);
    await app.ready();
    const post=(kind:string,title:string,data:Record<string,unknown>,user=owner,status?:string)=>
      app.inject({method:'POST',url:base,headers:headers(user),payload:{kind,title,data,...(status?{status}:{})}});
    const patch=(record:{id:string;version:number},status:string,user=owner,data?:Record<string,unknown>,title?:string)=>
      app.inject({method:'PATCH',url:base+'/'+record.id,headers:headers(user),payload:{status,expectedVersion:record.version,...(data?{data}:{}),...(title?{title}:{})}});
    const list=(user=owner)=>app.inject({method:'GET',url:base,headers:headers(user)});
    function check(r:{statusCode:number;body:string;json:()=>any},status:number) {
      assert.equal(r.statusCode,status,r.body);return r.json();
    }
    const self=base+'/service-followups';
    const api=(user:Actor,path:string,payload?:Record<string,unknown>)=>app.inject({method:payload?'POST':'GET',
      url:self+path,headers:headers(user),...(payload?{payload}:{})});
    const now=Date.now(),date=(days:number)=>new Date(now+days*86_400_000).toISOString().slice(0,10);
    const nextSunday=new Date(now+14*86_400_000);
    nextSunday.setUTCDate(nextSunday.getUTCDate()+((7-nextSunday.getUTCDay())%7));
    const future=nextSunday.toISOString().slice(0,10);
    const campus=check(await post('church_campus','Synthetic Eastern campus',{code:'DUECAMP',timeZone:'America/New_York'}),201);
    const series=check(await post('church_service_series','Synthetic recurring service',{campusId:campus.id}),201);
    check(await post('church_series_version','Synthetic series version',{seriesId:series.id,effectiveFrom:future,weeklyDay:'0',
      time:'09:00',durationMinutes:'60',location:'Sensitive actual location',serviceName:'Original campus service'}),201);
    const schedule=(path:string,payload:Record<string,unknown>)=>app.inject({method:'POST',url:base+'/campus-schedule'+path,headers:headers(owner),payload});
    const reviewed=check(await schedule('/preview',{seriesId:series.id,date:future}),200).review;
    const created=check(await schedule('/materialize',{seriesId:series.id,date:future,digest:reviewed.digest}),200).serviceId;
    const original=check(await patch({id:created,version:1},'planned',owner,{date:date(-7),handoff:'Sensitive private briefing'}),200);
    const held=check(await patch(original,'completed'),200);
    const legacy=check(await post('service','Original unzoned service',{date:date(-7),time:'09:00',location:'Legacy hall',handoff:''}),201);
    check(await patch(legacy,'completed'),200);
    const source=check(await api(owner,'/manager/'+held.id+'/archive'),200).archive;
    const make=(id:string,title:string,due:string,assignment=assignee)=>post('church_service_followup',title,{
      serviceId:id,ownerUserId:assignment.id,team:'Sound',due,task:'Review the recorded operational handoff',
    });
    const overdue=check(await make(held.id,'Recorded late item',date(-5)),201);
    const next=check(await make(held.id,'Recorded upcoming item',date(5),other),201);
    const unknown=check(await make(legacy.id,'Unverified legacy clock',date(-6),other),201);
    check(await api(assignee,'/manager/queue'),403);
    check(await api(outsider,'/manager/queue'),403);
    const initial=await api(owner,'/manager/queue');
    assert.equal(initial.headers['cache-control'],'no-store');
    const queue=check(initial,200);
    assert.deepEqual(queue.tasks.map((row:{id:string})=>row.id),[overdue.id,next.id,unknown.id]);
    assert.equal(queue.nextDueId,next.id);
    assert.equal(queue.tasks[0].due.state,'overdue');
    assert.equal(queue.tasks[0].due.dueDate,date(-5));
    assert.equal(queue.tasks[0].due.timeZone,'America/New_York');
    assert.equal(queue.tasks[0].ownerUserId,assignee.id);
    assert.equal(queue.tasks[0].ownerCurrentMember,true);
    assert.equal(queue.tasks[0].source.archiveId,source.id);
    assert.equal(queue.tasks[0].source.serviceVersion,held.version);
    assert.equal(queue.tasks[0].source.date,date(-7));
    assert.equal(queue.tasks[1].due.state,'upcoming');
    assert.deepEqual(queue.tasks[2].due,{state:'clock-unverified',dueDate:date(-6),localToday:null,timeZone:null});
    assert.equal(JSON.stringify(queue).includes('Sensitive'),false);
    check(await patch(held,'completed',owner,{date:date(100)},'Edited service title'),200);
    const afterEdit=check(await api(owner,'/manager/queue'),200);
    assert.deepEqual(afterEdit.tasks[0].source,queue.tasks[0].source);
    const acknowledged=check(await api(assignee,'/'+overdue.id+'/action',{action:'acknowledge',expectedVersion:overdue.version}),200).task;
    assert.equal(check(await api(owner,'/manager/queue'),200).tasks[0].status,'acknowledged');
    const revision={expectedVersion:acknowledged.version,expectedOwnerId:assignee.id,archiveId:source.id,expectedDue:date(-5),
      newDue:date(2),requestId:randomUUID(),reason:'agreed-work-window',confirmed:true};
    const changePath='/manager/task/'+overdue.id+'/revise-due';
    check(await api(assignee,changePath,revision),403);
    check(await api(owner,changePath,{...revision,newDue:date(-3)}),409);
    check(await api(owner,changePath,{...revision,archiveId:randomUUID()}),409);
    const changed=check(await api(owner,changePath,revision),200).receipt;
    assert.equal(changed.previousDue,date(-5));assert.equal(changed.newDue,date(2));
    assert.deepEqual(check(await api(owner,changePath,revision),200).receipt,changed);
    const latest=check(await api(assignee,''),200).tasks.find((row:any)=>row.id===overdue.id);
    assert.equal(latest.due,date(2));assert.equal(latest.status,'acknowledged');
    assert.equal(latest.acknowledgedAt,acknowledged.acknowledgedAt);
    assert.equal(latest.dueRevision.receiptId,changed.id);
    check(await api(assignee,'/'+overdue.id+'/action',{action:'complete',expectedVersion:acknowledged.version}),409);
    check(await api(assignee,'/'+overdue.id+'/action',{action:'complete',expectedVersion:latest.version}),200);
    const outstanding=check(await api(owner,'/manager/queue'),200);
    assert.deepEqual(outstanding.tasks.map((row:{id:string})=>row.id),[next.id,unknown.id]);
    assert.equal(outstanding.nextDueId,next.id);
    assert.equal(check(await list(),200).records.find((row:{id:string})=>row.id===overdue.id).status,'completed');
    // Acknowledged ordinary task transfer retains the original archive and due,
    // revokes the former owner's view, and forces the new owner to acknowledge.
    const priorOwnerAck=check(await api(other,'/'+next.id+'/action',{action:'acknowledge',expectedVersion:next.version}),200).task;
    const transfer={expectedVersion:priorOwnerAck.version,expectedOwnerId:other.id,newOwnerId:assignee.id,archiveId:source.id,
      requestId:randomUUID(),verifiedAdult:true,confirmed:true,reason:'coverage-handoff'};
    const transferPath='/manager/task/'+next.id+'/reassign-operational';
    check(await api(other,transferPath,transfer),403);
    check(await api(owner,transferPath,{...transfer,newOwnerId:outsider.id}),404);
    check(await api(owner,transferPath,{...transfer,archiveId:randomUUID()}),409);
    const transferred=check(await api(owner,transferPath,transfer),200).receipt;
    assert.equal(transferred.previousStage,'acknowledged');
    assert.deepEqual(check(await api(owner,transferPath,transfer),200).receipt,transferred);
    check(await api(other,'/'+next.id+'/archive'),404);
    assert.ok(!check(await api(other,''),200).tasks.some((row:any)=>row.id===next.id));
    const current=check(await api(assignee,''),200).tasks.find((row:any)=>row.id===next.id);
    assert.equal(current.status,'assigned');assert.equal(current.acknowledgedAt,null);assert.equal(current.due,date(5));
    assert.equal(current.ownerTransfer.receiptId,transferred.id);
    check(await api(assignee,'/'+next.id+'/action',{action:'complete',expectedVersion:current.version}),409);
    const newAck=check(await api(assignee,'/'+next.id+'/action',{action:'acknowledge',expectedVersion:current.version}),200).task;
    assert.equal(newAck.status,'acknowledged');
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
