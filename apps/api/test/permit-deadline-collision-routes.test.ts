import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed mixed deadline desk preserves exact triage, denies staff and demotes changed sources',async()=>{
  await ensureSchemaReady();
  const fastify=(await import('fastify')).default;
  const cookie=(await import('@fastify/cookie')).default;
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=fastify();
  type Actor=Awaited<ReturnType<typeof createTestUser>>;
  const actors:Actor[]=[];
  const memberships:{tenantId:string;userId:string}[]=[];
  let fixtureModule:Awaited<ReturnType<typeof createTestModule>>|undefined;
  const base='/v1/modules/permit-warranty';
  const auth=(u:Actor)=>({
    authorization:'Bearer '+signToken({userId:u.id,email:u.email,role:u.role,tokenVersion:u.tokenVersion,sessionType:'platform'}),
    'x-tenant-id':u.currentTenantId,
  });
  const call=(u:Actor,method:'GET'|'POST'|'PATCH',path:string,payload?:Record<string,unknown>)=>
    app.inject({method,url:base+path,headers:auth(u),payload});
  const expectStatus=(r:Awaited<ReturnType<typeof call>>,status:number)=>{
    assert.equal(r.statusCode,status,r.body);return r.json();
  };
  try{
    const owner=await createTestUser();actors.push(owner);
    const other=await createTestUser();actors.push(other);
    const staffAccount=await createTestUser();actors.push(staffAccount);
    const staff={...staffAccount,currentTenantId:owner.currentTenantId};
    const unrelatedAccount=await createTestUser();actors.push(unrelatedAccount);
    const unassigned={...unrelatedAccount,currentTenantId:owner.currentTenantId};
    memberships.push({tenantId:owner.currentTenantId,userId:staff.id},{tenantId:owner.currentTenantId,userId:unassigned.id});
    fixtureModule=await createTestModule('permit-warranty');
    await db.insert(tenantModules).values([owner,other].map(u=>({
      tenantId:u.currentTenantId,moduleId:fixtureModule!.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUsers).values(memberships.map(m=>({...m,role:'member' as const})));
    await db.insert(tenantUserModuleAccess).values(memberships.map(m=>({...m,moduleId:fixtureModule!.id,accessLevel:'user' as const})));
    await app.register(cookie);
    await registerIndustryOperationsRoutes(app);
    // The root registration passes its existing effective manager resolver.
    if(!app.hasRoute({method:'POST',url:base+'/projects/:projectId/closeout-packets'})){
      registerConstructionCloseoutRoutes(app,(raw:unknown)=>{
        const request=raw as {tenantModuleAccessLevel?:string;tenantContext?:{role:string}};
        return request.tenantModuleAccessLevel==='manager'||(request.tenantModuleAccessLevel==='user'&&
          ['owner','admin'].includes(request.tenantContext?.role??''));
      });
    }
    await app.ready();
    const add=(u:Actor,kind:string,title:string,data:Record<string,string>)=>call(u,'POST','/industry-operations',{kind,title,data});
    const asOf='2026-12-13',p={site:'Synthetic exception worksite',owner:'Synthetic contractor',targetDate:'2026-12-23'};
    const project=(u:Actor,title:string)=>add(u,'project',title,p);
    const a=expectStatus(await project(owner,'Synthetic job A'),201);
    const b=expectStatus(await project(owner,'Synthetic job B'),201);
    const outside=expectStatus(await project(other,'Other tenant job'),201);
    const patch=(u:Actor,row:{id:string;version:number},status:string,data:Record<string,string>={})=>
      call(u,'PATCH','/industry-operations/'+row.id,{expectedVersion:row.version,status,data});
    async function correction(u:Actor,jobId:string,worker:string,due:string,reference:string){
      const permit=expectStatus(await add(u,'permit','Synthetic permit',{projectId:jobId,authority:'Synthetic County',
        number:'',nextDate:'2026-12-10',note:''}),201);
      const check=expectStatus(await add(u,'inspection','Synthetic inspection',{permitId:permit.id,date:'2026-12-09',inspector:'',result:''}),201);
      const failure=expectStatus(await add(u,'inspection_attempt','Failure '+reference,{inspectionId:check.id,occurred:'2026-12-09',inspector:'Synthetic',
        outcome:'corrections_required',findings:'Default note not shown',correctionDue:due,reference}),201);
      const baseCorrection='/projects/'+jobId+'/inspection-corrections';
      const c=expectStatus(await call(u,'POST',baseCorrection,{action:'assign',failureId:failure.id,assigneeId:worker,
        instructions:'Sensitive synthetic note not shown'}),201).record;
      return {baseCorrection,c,check,failure};
    }
    const inspection=await correction(owner,a.id,staff.id,'2026-12-13','REF-COLLISION');
    await correction(other,outside.id,other.id,'2026-12-13','REF-OTHER-TENANT');
    const warranty=async(due:string)=>expectStatus(await add(owner,'warranty','Callback follow-up',{projectId:b.id,reported:'2026-12-10',due,
      contact:'Never expose customer details',note:'Never expose private callback notes',resolution:''}),201);
    const claim=await warranty('2026-12-13');
    await warranty('2026-12-15');
    const path='/deadline-collisions';
    expectStatus(await call(staff,'GET',path+'?asOf='+asOf),404);
    expectStatus(await call(unassigned,'GET',path+'?asOf='+asOf),404);
    assert.deepEqual(expectStatus(await call(other,'GET',path+'?asOf='+asOf),200).groups,[]);
    const result=expectStatus(await call(owner,'GET',path+'?asOf='+asOf),200);
    assert.equal(result.groups.length,1);
    const group=result.groups[0];
    assert.equal(group.due,asOf);
    assert.equal(group.jobCount,2);
    assert.deepEqual(group.deadlines.map((r:{id:string})=>r.id),[inspection.c.id,claim.id]);
    assert.ok(!JSON.stringify(result).match(/private callback notes|customer details|REF-OTHER-TENANT|Sensitive synthetic/i));
    const review={requestId:randomUUID(),expectedSha256:group.sha256,previousReviewId:null,decision:'triage_plan_recorded',
      note:'Lead will reconcile the inspection correction and warranty dispatch during internal review.'};
    const uri=path+'/'+group.due+'/review';
    expectStatus(await call(staff,'POST',uri,review),404);
    expectStatus(await call(other,'POST',uri,review),404);
    const first=expectStatus(await call(owner,'POST',uri,review),201).review;
    assert.equal(first.actorId,owner.id);
    assert.equal(first.sourceSha256,group.sha256);
    assert.equal(expectStatus(await call(owner,'POST',uri,review),200).review.id,first.id);
    expectStatus(await call(owner,'POST',uri,{...review,requestId:randomUUID()}),409);
    assert.equal(expectStatus(await call(owner,'GET',path+'?asOf='+asOf),200).groups[0].current.id,first.id);
    const inbox=path+'/follow-through/inbox',handoff=path+'/'+group.due+'/follow-through';
    const dispatch={requestId:randomUUID(),reviewId:first.id,expectedSha256:group.sha256,correctionId:inspection.c.id,
      expectedCorrectionVersion:inspection.c.version,instruction:'Confirm the assigned correction coordination.'};
    expectStatus(await call(staff,'POST',handoff,dispatch),404);
    expectStatus(await call(owner,'POST',handoff,{...dispatch,expectedCorrectionVersion:inspection.c.version+1}),409);
    const created=expectStatus(await call(owner,'POST',handoff,dispatch),201);
    const task=created.task;
    assert.deepEqual({requestId:created.requestId,reviewId:created.reviewId,sourceSha256:created.sourceSha256},
      {requestId:dispatch.requestId,reviewId:dispatch.reviewId,sourceSha256:dispatch.expectedSha256});
    assert.deepEqual(expectStatus(await call(owner,'POST',handoff,dispatch),200),{...created,replayed:true});
    assert.equal(task.status,'assigned');
    assert.deepEqual(expectStatus(await call(unassigned,'GET',inbox),200).tasks,[]);
    assert.deepEqual(expectStatus(await call(other,'GET',inbox),200).tasks,[]);
    const workerIndex=await call(staff,'GET',inbox);
    assert.equal(workerIndex.headers['cache-control'],'private, no-store');
    assert.deepEqual(expectStatus(workerIndex,200).tasks,[task]);
    assert.doesNotMatch(workerIndex.body,/Callback follow-up|Synthetic job B|REF-COLLISION|Sensitive synthetic/);
    const resolve=path+'/follow-through/'+task.id,ack={action:'acknowledge',expectedVersion:task.version,note:'Confirmed same-job coordination.'};
    expectStatus(await call(unassigned,'PATCH',resolve,ack),404);
    expectStatus(await call(owner,'PATCH',resolve,ack),404);
    const response=expectStatus(await call(staff,'PATCH',resolve,ack),200).task;
    assert.equal(response.status,'acknowledged');assert.equal(response.workerNote,ack.note);
    assert.deepEqual(expectStatus(await call(staff,'PATCH',resolve,ack),200).task,response);
    const close={action:'resolve',expectedVersion:response.version,note:'Independent manager reviewed the worker response.'};
    expectStatus(await call(staff,'PATCH',resolve,close),404);
    expectStatus(await call(owner,'PATCH',resolve,{...close,expectedVersion:task.version}),409);
    const done=expectStatus(await call(owner,'PATCH',resolve,close),200).task;
    assert.equal(done.status,'resolved');assert.equal(done.workerNote,ack.note);assert.equal(done.managerNote,close.note);
    const native=expectStatus(await call(owner,'GET',inspection.baseCorrection),200);
    assert.match(JSON.stringify(native),new RegExp(inspection.c.id));
    const nextClaim=expectStatus(await patch(owner,claim,'scheduled'),200);
    const stale=expectStatus(await call(owner,'GET',path+'?asOf='+asOf),200).groups[0];
    assert.equal(stale.current,null);
    assert.notEqual(stale.sha256,group.sha256);
    assert.equal(stale.history[0].id,first.id);
    expectStatus(await call(owner,'POST',uri,{...review,requestId:randomUUID(),previousReviewId:first.id}),409);
    const second=expectStatus(await call(owner,'POST',uri,{...review,requestId:randomUUID(),previousReviewId:first.id,
      decision:'exception_open',expectedSha256:stale.sha256,note:'Newly scheduled callback needs follow-up.'}),201).review;
    assert.equal(second.previousReviewId,first.id);
    const task2=expectStatus(await call(owner,'POST',handoff,{...dispatch,requestId:randomUUID(),expectedSha256:stale.sha256,reviewId:second.id}),201).task;
    const returnTask=path+'/follow-through/'+task2.id;
    const returned=expectStatus(await call(staff,'PATCH',returnTask,{action:'return',expectedVersion:task2.version,note:'Assigned work needs a new manager plan.'}),200).task;
    assert.equal(returned.status,'returned');
    const resolved=expectStatus(await patch(owner,nextClaim,'resolved',{resolution:'Actual separately recorded resolution'}),200);
    assert.equal(resolved.status,'resolved');
    const closed=expectStatus(await call(owner,'GET',path+'?asOf='+asOf),200);
    assert.deepEqual(closed.groups,[]);
    expectStatus(await call(owner,'PATCH',returnTask,{...close,expectedVersion:returned.version}),409);
    assert.equal(expectStatus(await call(staff,'GET',inbox),200).tasks[0].current,false);
    assert.deepEqual(closed.historical[0].reviews.map((r:{id:string})=>r.id),[second.id,first.id]);
  }finally{
    await app.close();
    for(const membership of memberships){
      await db.delete(tenantUserModuleAccess).where(and(eq(tenantUserModuleAccess.tenantId,membership.tenantId),eq(tenantUserModuleAccess.userId,membership.userId)));
      await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,membership.tenantId),eq(tenantUsers.userId,membership.userId)));
    }
    const ids=actors.map(u=>u.currentTenantId);
    if(ids.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));
    }
    for(const user of [...actors].reverse())await cleanupUser(user.id);
    if(fixtureModule)await cleanupModule(fixtureModule.id);
  }
});
