import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Archived service handoff stays unaltered and only the exact owner acknowledges then completes',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-service-handoff-disposable-only';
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
    const api=(user:Actor,path='',payload?:Record<string,unknown>)=>app.inject({
      method:payload?'POST':'GET',url:self+path,headers:headers(user),...(payload?{payload}:{})});
    const date='2027-12-05';
    const service=check(await post('service','Original service',{date,time:'09:00',location:'Hall',handoff:'Private original free-form handoff'}),201);
    const cue=check(await post('service_cue','Private cue title',{serviceId:service.id,time:'09:20',owner:'Private named cue owner',
      instruction:'Private cue instructions'}),201);
    const done=check(await patch(cue,'done'),200);
    const details={serviceId:service.id,ownerUserId:assignee.id,team:'Sound',due:'2027-12-06',task:'Review operational timing'};
    const assign=(data=details,user=owner)=>post('church_service_followup','Synthetic follow-up',data,user);
    check(await assign(),409);
    const lookupPath='/manager/'+service.id+'/owner-lookup';
    check(await api(owner,lookupPath,{email:assignee.email}),404);
    const held=check(await patch(service,'completed'),200);
    const reference=check(await api(owner,'/manager/'+service.id+'/archive'),200).archive;
    assert.deepEqual(reference.cues,[{id:cue.id,status:'done',version:done.version,time:'09:20'}]);
    assert.equal(reference.title,'Original service');
    assert.equal(reference.serviceVersion,held.version);
    assert.equal(reference.cueArchiveTruncated,false);
    assert.equal(reference.date,date);
    const ownerLookup=check(await api(owner,lookupPath,{email:assignee.email.toUpperCase()}),200);
    assert.equal(ownerLookup.id,assignee.id);assert.equal(ownerLookup.archiveId,reference.id);
    assert.equal(ownerLookup.tenantId,tenant);assert.equal(ownerLookup.serviceId,service.id);
    assert.equal(Object.hasOwn(ownerLookup,'email'),false);
    assert([403,404].includes((await api(assignee,lookupPath,{email:other.email})).statusCode));
    check(await api(owner,lookupPath,{email:outsider.email}),404);

    assert.equal(JSON.stringify(reference).includes('Private'),false);
    check(await patch(held,'completed',owner,{date:'2027-12-07'},'Later edited title'),200);
    assert.deepEqual(check(await api(owner,'/manager/'+service.id+'/archive'),200).archive,reference);
    check(await assign(details,assignee),403);
    check(await assign({...details,ownerUserId:outsider.id}),404);
    const task=check(await assign(),201);
    const hidden=check(await assign({...details,ownerUserId:other.id}),201);
    assert.deepEqual(check(await api(assignee),200).tasks.map((r:{id:string})=>r.id),[task.id]);
    check(await api(other,'/'+task.id+'/archive'),404);
    check(await api(outsider,'/'+task.id+'/archive'),404);
    check(await api(assignee,'/'+hidden.id+'/archive'),404);
    check(await list(assignee),403);
    assert.deepEqual(check(await api(assignee,'/'+task.id+'/archive'),200).archive,reference);
    check(await api(assignee,'/'+task.id+'/action',{action:'complete',expectedVersion:task.version}),409);
    const acknowledgement={action:'acknowledge',expectedVersion:task.version};
    check(await api(other,'/'+task.id+'/action',acknowledgement),404);
    const twice=await Promise.all([api(assignee,'/'+task.id+'/action',acknowledgement),api(assignee,'/'+task.id+'/action',acknowledgement)]);
    const ack=check(twice[0],200).task;
    assert.deepEqual(check(twice[1],200).task,ack);
    assert.equal(ack.status,'acknowledged');
    assert.ok(ack.acknowledgedAt);
    const complete=check(await api(assignee,'/'+task.id+'/action',{action:'complete',expectedVersion:ack.version}),200).task;
    assert.equal(complete.status,'completed');
    assert.equal(complete.acknowledgedAt,ack.acknowledgedAt);
    assert.ok(complete.completedAt);
    const managerRows=check(await list(),200).records as Array<{kind:string;id:string;status:string}>;
    assert.equal(managerRows.some(row=>row.kind==='church_service_archive'),false);
    assert.equal(managerRows.find(row=>row.id===task.id)?.status,'completed');
    const reviewPath='/manager/task/'+task.id+'/operational-review';
    const returning={expectedVersion:complete.version,expectedCompletedAt:complete.completedAt,archiveId:reference.id,
      ownerId:assignee.id,requestId:randomUUID(),sourceReviewed:true,decision:'return',reason:'required-step-unverified'};
    assert.notEqual((await api(assignee,reviewPath,returning)).statusCode,201);
    assert.notEqual((await api(outsider,reviewPath,returning)).statusCode,201);
    check(await api(owner,reviewPath,{...returning,archiveId:randomUUID()}),409);
    const returned=check(await api(owner,reviewPath,returning),201).receipt;
    assert.equal(returned.decision,'return');assert.equal(returned.completedAt,complete.completedAt);
    assert.deepEqual(check(await api(owner,reviewPath+'?requestId='+returning.requestId),200).receipt,returned);
    assert.deepEqual(check(await api(owner,reviewPath,returning),200).receipt,returned);
    const reopened=check(await api(assignee),200).tasks.find((r:any)=>r.id===task.id);
    assert.equal(reopened.status,'assigned');assert.equal(reopened.acknowledgedAt,null);assert.equal(reopened.completedAt,null);
    assert.equal(reopened.returned.receiptId,returned.id);assert.equal(reopened.returned.priorCompletedAt,complete.completedAt);
    assert.equal(reopened.due,complete.due);assert.equal(reopened.task,complete.task);
    const nextAck=check(await api(assignee,'/'+task.id+'/action',{action:'acknowledge',expectedVersion:reopened.version}),200).task;
    const nextComplete=check(await api(assignee,'/'+task.id+'/action',{action:'complete',expectedVersion:nextAck.version}),200).task;
    const verify={expectedVersion:nextComplete.version,expectedCompletedAt:nextComplete.completedAt,archiveId:reference.id,ownerId:assignee.id,
      requestId:randomUUID(),sourceReviewed:true,decision:'verify',outcomeVerified:true};
    check(await api(owner,reviewPath,{...returning,requestId:randomUUID(),expectedVersion:nextComplete.version,expectedCompletedAt:nextComplete.completedAt}),409);
    const verified=check(await api(owner,reviewPath,verify),201).receipt;
    assert.equal(verified.decision,'verify');assert.deepEqual(check(await api(owner,reviewPath+'?requestId='+verify.requestId),200).receipt,verified);
    const after=check(await api(assignee),200).tasks.find((r:any)=>r.id===task.id);
    assert.equal(after.status,'completed');assert.equal(after.completedAt,nextComplete.completedAt);assert.equal(after.verifiedReceiptId,verified.id);
    assert.deepEqual(check(await api(assignee,'/'+task.id+'/archive'),200).archive,reference);
    const ownTask=check(await assign({...details,ownerUserId:owner.id}),201);
    const ownAck=check(await api(owner,'/'+ownTask.id+'/action',{action:'acknowledge',expectedVersion:ownTask.version}),200).task;
    const ownDone=check(await api(owner,'/'+ownTask.id+'/action',{action:'complete',expectedVersion:ownAck.version}),200).task;
    check(await api(owner,'/manager/task/'+ownTask.id+'/operational-review',{...verify,expectedVersion:ownDone.version,expectedCompletedAt:ownDone.completedAt,ownerId:owner.id,requestId:randomUUID()}),409);
    const batchPath='/manager/'+service.id+'/batch';
    const batch={archiveId:reference.id,lines:[
      {title:'Synthetic follow-up A',team:'Audio',due:'2027-12-08',task:'Review exact sound timing.',ownerEmail:assignee.email},
      {title:'Synthetic follow-up B',team:'Hospitality',due:'2027-12-09',task:'Review operational handoff.',ownerEmail:other.email}
    ]};
    assert([403,404].includes((await api(assignee,batchPath+'/review',batch)).statusCode));
    check(await api(owner,batchPath+'/review',{...batch,lines:[batch.lines[0],batch.lines[0]]}),409);
    const reviewedBatch=check(await api(owner,batchPath+'/review',batch),200);
    assert.deepEqual(reviewedBatch.rows.map((r:any)=>r.ownerId),[assignee.id,other.id]);
    const cmd={...batch,requestId:randomUUID(),digest:reviewedBatch.digest,confirmed:true};
    check(await api(owner,batchPath+'/confirm',{...cmd,digest:'0'.repeat(64)}),409);
    const createdBatch=check(await api(owner,batchPath+'/confirm',cmd),200);
    assert.equal(createdBatch.rows.length,2);
    assert.deepEqual(check(await api(owner,batchPath+'/confirm',cmd),200),createdBatch);
    assert.deepEqual(check(await api(owner,batchPath+'/receipt/'+cmd.requestId),200),createdBatch);
    assert(check(await api(assignee),200).tasks.some((r:any)=>r.id===createdBatch.rows[0].id&&r.status==='assigned'));
    assert(check(await api(other),200).tasks.some((r:any)=>r.id===createdBatch.rows[1].id&&r.status==='assigned'));
    assert.equal(JSON.stringify(createdBatch).includes(assignee.email),false);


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
