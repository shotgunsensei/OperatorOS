import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import {assertDisposableMilestoneBytes,createDisposableMilestoneBytes,registerDisposableMilestoneBytes} from './_permit-milestone-bytes-fixture.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed milestone PNG uses separate current-assignment receipts and project-local physical byte dedupe',async()=>{
  assertDisposableMilestoneBytes();
  await ensureSchemaReady();
  const fixture=await createDisposableMilestoneBytes();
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
    let scanner:'clean'|'unavailable'|'hold'='clean',entered:(()=>void)|undefined,release:(()=>void)|undefined,scans=0;
    registerDisposableMilestoneBytes(app,fixture,(r)=>{
      const request=r as {tenantModuleAccessLevel?:string;tenantContext?:{role:string}};
      return request.tenantModuleAccessLevel==='manager'||(request.tenantModuleAccessLevel==='user'&&
        ['owner','admin'].includes(request.tenantContext?.role??''));
    },async ()=>{
      scans++;
      if(scanner==='hold'){entered?.();await new Promise<void>(done=>{release=done;});return 'clean';}
      return scanner;
    });
    await app.ready();
    const add=(kind:string,title:string,data:Record<string,string>)=>call(owner,'POST','/industry-operations',{kind,title,data});
    const projectData={site:'Synthetic dispatch worksite',owner:'Synthetic contractor',targetDate:'2026-12-23'};
    const jobA=expectStatus(await add('project','Job A',projectData),201);
    const jobB=expectStatus(await add('project','Job B',projectData),201);
    const milestone=(projectId:string,title:string)=>add('crew_milestone',title,{projectId,crew:'Example electrical crew',
      workArea:'North hall',start:'2026-12-17',due:'2026-12-20',blocker:'',completed:'',completionNote:'',proofRef:''});

    const pending=expectStatus(await milestone(jobA.id,'Exact same job milestone A'),201);
    const m1=expectStatus(await call(owner,'PATCH','/industry-operations/'+pending.id,{expectedVersion:pending.version,status:'in_progress'}),200);
    const m2=expectStatus(await milestone(jobA.id,'Other same job milestone B'),201);
    const m3=expectStatus(await milestone(jobB.id,'Cross job milestone C'),201);
    const m4=expectStatus(await milestone(jobB.id,'In-flight revoke fixture'),201);
    const from=(h:number)=>new Date(Date.now()+h*3600_000).toISOString();
    async function dispatch(job:string,work:{id:string},worker:Actor,start:number){
      const basePath='/projects/'+job+'/crew-dispatch';
      const a=expectStatus(await call(owner,'POST',basePath,{requestId:randomUUID(),milestoneId:work.id,assigneeId:worker.id,
        startsAt:from(start),endsAt:from(start+1),assignmentNote:''}),201).appointment;
      return {basePath,a,async ack(){return expectStatus(await call(worker,'PATCH',basePath+'/'+a.id,
        {action:'acknowledge',expectedVersion:a.version}),200).appointment;}};
    }
    const first=await dispatch(jobA.id,m1,staff,2),second=await dispatch(jobA.id,m2,unassigned,4),
      third=await dispatch(jobB.id,m3,staff,6),fourth=await dispatch(jobB.id,m4,staff,8);
    const path=(job:string,work:string,appointment:string)=>'/projects/'+job+'/crew-milestones/'+work+'/dispatch/'+appointment+'/disposable-byte-proof';
    const a=path(jobA.id,m1.id,first.a.id),b=path(jobA.id,m2.id,second.a.id),c=path(jobB.id,m3.id,third.a.id),d=path(jobB.id,m4.id,fourth.a.id);
    const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgZGIGAAAOAAfXb+R4AAAAAElFTkSuQmCC','base64'),alternate=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYWUDAAAgABC75asMAAAAAElFTkSuQmCC','base64'),metadata=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADnRFWHR0ZXN0AHN5bnRoZXRpY2Gk3AAAAAAMSURBVHicY2BkYgYAAA4AB9dv5HgAAAAASUVORK5CYII=','base64');
    const cmd=(source:Buffer,milestoneVersion:number,dispatchVersion:number)=>({mime:'image/png',contentBase64:source.toString('base64'),
      expectedMilestoneVersion:milestoneVersion,expectedDispatchVersion:dispatchVersion,sha256:createHash('sha256').update(source).digest('hex')});
    const versions=(m:number,x:number)=>'?expectedMilestoneVersion='+m+'&expectedDispatchVersion='+x;
    expectStatus(await call(staff,'POST',a,cmd(bytes,m1.version,first.a.version)),403);
    const firstAck=await first.ack(),secondAck=await second.ack(),thirdAck=await third.ack(),fourthAck=await fourth.ack();
    const input=cmd(bytes,m1.version,firstAck.version);
    expectStatus(await call(owner,'POST',a,input),403);
    expectStatus(await call(unassigned,'POST',a,input),404);
    expectStatus(await call(other,'POST',a,input),404);
    expectStatus(await call(staff,'POST',path(jobB.id,m1.id,first.a.id),input),404);
    expectStatus(await call(staff,'POST',a,{...input,mime:'image/svg+xml'}),400);
    expectStatus(await call(staff,'POST',a,cmd(metadata,m1.version,firstAck.version)),400);
    expectStatus(await call(staff,'POST',a,{...input,sha256:'0'.repeat(64)}),409);
    assert.equal(scans,0);
    scanner='unavailable';
    expectStatus(await call(staff,'POST',a,input),503);
    assert.deepEqual(await fixture.counts(),{blobs:0,receipts:0});
    scanner='clean';
    const race=await Promise.all([call(staff,'POST',a,input),call(staff,'POST',a,input)]);
    assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,201],race.map(r=>r.body).join(' / '));
    const saved=race[0].json().file;
    assert.deepEqual(saved,race[1].json().file);
    assert.deepEqual(Object.keys(saved).sort(),['id','mime','sha256','sizeBytes']);
    expectStatus(await call(staff,'POST',a,cmd(alternate,m1.version,firstAck.version)),409);
    const duplicate=expectStatus(await call(unassigned,'POST',b,cmd(bytes,m2.version,secondAck.version)),201).file;
    assert.notEqual(saved.id,duplicate.id);
    assert.deepEqual(await fixture.counts(),{blobs:1,receipts:2});
    const independent=expectStatus(await call(staff,'POST',c,cmd(bytes,m3.version,thirdAck.version)),201).file;
    assert.notEqual(saved.id,independent.id);
    assert.deepEqual(await fixture.counts(),{blobs:2,receipts:3});
    const original=a+'/'+saved.id+'/content'+versions(m1.version,firstAck.version);
    expectStatus(await call(other,'GET',original),404);
    expectStatus(await call(unassigned,'GET',original),404);
    expectStatus(await call(staff,'GET',c+'/'+saved.id+'/content'+versions(m3.version,thirdAck.version)),404);
    expectStatus(await call(unassigned,'GET',b+'/'+saved.id+'/content'+versions(m2.version,secondAck.version)),404);
    for(const actor of [staff,owner]){
      const downloaded=await call(actor,'GET',original);
      assert.equal(downloaded.statusCode,200,downloaded.body);
      assert.deepEqual(downloaded.rawPayload,bytes);
      assert.equal(downloaded.headers['cache-control'],'private, no-store');
      assert.equal(downloaded.headers['content-disposition'],'attachment; filename="permit-milestone-proof.png"');
      assert.equal(downloaded.headers['x-content-type-options'],'nosniff');
      assert.equal(downloaded.headers['x-evidence-sha256'],input.sha256);
    }
    const decision=(p:string,id:string,m:number,d:number)=>p+'/'+id+'/decision'+versions(m,d);
    const action=decision(b,duplicate.id,m2.version,secondAck.version);
    const review={action:'review',expectedSha256:duplicate.sha256};
    expectStatus(await call(unassigned,'POST',action,review),404);
    expectStatus(await call(other,'POST',action,review),404);
    expectStatus(await call(owner,'POST',action,{...review,expectedSha256:'f'.repeat(64)}),409);
    const reviewed=expectStatus(await call(owner,'POST',action,review),200);
    assert.equal(reviewed.state,'reviewed');
    assert.match(reviewed.reviewedAt,/Z$/);
    assert.deepEqual(expectStatus(await call(owner,'POST',action,review),200),reviewed);
    const independentAction=decision(c,independent.id,m3.version,thirdAck.version);
    expectStatus(await call(owner,'POST',independentAction,{...review,action:'revoke'}),409);
    expectStatus(await call(owner,'POST',independentAction,review),200);
    expectStatus(await call(owner,'POST',independentAction,{...review,action:'revoke'}),200);
    assert.deepEqual(await fixture.counts(),{blobs:1,receipts:2});
    const activeReview=decision(a,saved.id,m1.version,firstAck.version);
    expectStatus(await call(owner,'POST',activeReview,{action:'review',expectedSha256:saved.sha256}),200);
    const custody=a+'/'+saved.id+'/completion-custody'+versions(m1.version,firstAck.version)+
      '&expectedCompletedVersion='+(m1.version+1)+'&expectedSha256='+saved.sha256;
    expectStatus(await call(owner,'POST',custody,{}),404);
    const changed=expectStatus(await call(owner,'PATCH','/industry-operations/'+m1.id,{
      expectedVersion:m1.version,status:'complete',data:{completed:'2026-12-20',completionNote:'Completed synthetic work with verified capture.',proofRef:'permit-proof:'+saved.id},
    }),200);
    assert.equal(changed.status,'complete');
    expectStatus(await call(staff,'GET',custody),404);
    expectStatus(await call(other,'GET',custody),404);
    expectStatus(await call(owner,'GET',custody),404);
    const wrong=path(jobB.id,m1.id,first.a.id)+'/'+saved.id+'/completion-custody'+versions(m1.version,firstAck.version)+
      '&expectedCompletedVersion='+changed.version+'&expectedSha256='+saved.sha256;
    expectStatus(await call(owner,'POST',wrong,{}),404);
    expectStatus(await call(owner,'POST',custody.replace('expectedCompletedVersion='+changed.version,'expectedCompletedVersion='+(changed.version+1)),{}),409);
    expectStatus(await call(owner,'POST',custody.replace(saved.sha256,'f'.repeat(64)),{}),409);
    const custodyRace=await Promise.all([call(owner,'POST',custody,{}),call(owner,'POST',custody,{})]);
    assert.deepEqual(custodyRace.map(r=>r.statusCode).sort(),[200,201]);
    assert.deepEqual(custodyRace[0].json().file,custodyRace[1].json().file);
    const surrendered=await call(owner,'GET',custody);
    assert.equal(surrendered.statusCode,200,surrendered.body);
    assert.deepEqual(surrendered.rawPayload,bytes);
    assert.equal(surrendered.headers['cache-control'],'private, no-store');
    assert.equal(surrendered.headers['content-disposition'],'attachment; filename="permit-milestone-proof.png"');
    assert.equal(surrendered.headers['x-evidence-sha256'],saved.sha256);
    // The current custody holder cannot unilaterally revoke the completed proof.
    const revoke={action:'revoke',requestId:randomUUID(),reason:'retention_due'};
    expectStatus(await call(owner,'POST',custody,revoke),403);
    expectStatus(await call(unassigned,'POST',custody,revoke),404);
    expectStatus(await call(other,'POST',custody,revoke),404);
    // A second already authenticated organization member is explicitly granted manager for this disposable test.
    await db.update(tenantUserModuleAccess).set({accessLevel:'manager'}).where(and(eq(tenantUserModuleAccess.tenantId,owner.currentTenantId),
      eq(tenantUserModuleAccess.userId,unassigned.id),eq(tenantUserModuleAccess.moduleId,fixtureModule!.id)));
    expectStatus(await call(unassigned,'POST',custody.replace(saved.sha256,'f'.repeat(64)),revoke),409);
    const removal=await Promise.all([call(unassigned,'POST',custody,revoke),call(unassigned,'POST',custody,revoke)]);
    assert.deepEqual(removal.map(r=>r.statusCode),[200,200]);
    assert.deepEqual(removal.map(r=>r.json().replayed).sort(),[false,true]);
    assert.equal(expectStatus(await call(unassigned,'POST',custody,revoke),200).replayed,true);
    expectStatus(await call(unassigned,'POST',custody,{...revoke,requestId:randomUUID()}),409);
    expectStatus(await call(owner,'GET',custody),404);
    expectStatus(await call(owner,'POST',custody,{}),409);
    assert.deepEqual(await fixture.counts(),{blobs:1,receipts:1});
    const sibling=await call(unassigned,'GET',b+'/'+duplicate.id+'/content'+versions(m2.version,secondAck.version));
    assert.equal(sibling.statusCode,200,sibling.body);assert.deepEqual(sibling.rawPayload,bytes);
    expectStatus(await call(owner,'POST',action,{...review,action:'revoke'}),200);
    assert.deepEqual(await fixture.counts(),{blobs:0,receipts:0});
    // With a current named dispatch, the completed version cannot find an active capture receipt.
    const completedCapture=a+'/'+saved.id+'/content'+versions(changed.version,firstAck.version);
    const absent=await call(owner,'GET',completedCapture);
    expectStatus(absent,404);
    assert.equal(absent.headers['x-evidence-sha256'],undefined);
    // Cancelling the dispatch changes the scope check before any lookup of bytes or revocation.
    expectStatus(await call(owner,'PATCH',first.basePath+'/'+first.a.id,
      {action:'cancel',expectedVersion:firstAck.version,reason:'Synthetic linked assignment revoked after completion.'}),200);
    expectStatus(await call(owner,'GET',custody),404);
    expectStatus(await call(staff,'GET',original),409);
    const staleCapture=await call(owner,'GET',completedCapture);
    assert.deepEqual(expectStatus(staleCapture,409),{error:'The exact milestone or active named assignment changed.'});
    assert.equal(staleCapture.headers['x-evidence-sha256'],undefined);
    assert.equal(staleCapture.headers['content-disposition'],undefined);
    expectStatus(await call(other,'GET',completedCapture),404);
    assert.deepEqual(await fixture.counts(),{blobs:0,receipts:0});
    scanner='hold';
    const scanning=new Promise<void>(resolve=>{entered=resolve;});
    const request=Promise.resolve(call(staff,'POST',d,cmd(alternate,m4.version,fourthAck.version)));
    await scanning;
    try{
      expectStatus(await call(owner,'PATCH',fourth.basePath+'/'+fourth.a.id,
        {action:'cancel',expectedVersion:fourthAck.version,reason:'Synthetic assignment revocation during image verification.'}),200);
    }finally{release?.();}
    expectStatus(await request,409);
    assert.deepEqual(await fixture.counts(),{blobs:0,receipts:0});
  }finally{
    await app.close();
    await fixture.dispose();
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
