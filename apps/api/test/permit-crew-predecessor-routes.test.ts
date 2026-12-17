import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed predecessor link blocks staff dispatch until exact native completion and preserves accepted history',async()=>{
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
    const add=(kind:string,title:string,data:Record<string,string>)=>call(owner,'POST','/industry-operations',{kind,title,data});
    const projectData={site:'Synthetic dispatch worksite',owner:'Synthetic contractor',targetDate:'2026-12-23'};
    const jobA=expectStatus(await add('project','Job A',projectData),201);
    const jobB=expectStatus(await add('project','Job B',projectData),201);
    const milestone=(projectId:string,title:string)=>add('crew_milestone',title,{projectId,crew:'Example electrical crew',
      workArea:'North hall',start:'2026-12-17',due:'2026-12-20',blocker:'',completed:'',completionNote:'',proofRef:''});
    const date=(shift:number)=>new Date(Date.now()+shift*86_400_000).toISOString().slice(0,10);
    const formMilestone=(job:string,title:string)=>add('crew_milestone',title,{projectId:job,crew:'Synthetic Crew',workArea:'Frame hall',
      start:date(-1),due:date(-1),blocker:'',completed:'',completionNote:'',proofRef:''});
    const before=expectStatus(await formMilestone(jobA.id,'Prerequisite bracket proof'),201);
    const after=expectStatus(await formMilestone(jobA.id,'Dependent assembly'),201);
    const foreign=expectStatus(await formMilestone(jobB.id,'Conflicting foreign job'),201);
    const basePath='/projects/'+jobA.id+'/crew-dispatch';
    const path=basePath+'/dependencies';
    const startsAt=new Date(Date.now()+3600_000).toISOString(),endsAt=new Date(Date.now()+7200_000).toISOString();
    const common={requestId:randomUUID(),action:'link',milestoneId:after.id,expectedMilestoneVersion:after.version,predecessorId:before.id,
      expectedPredecessorVersion:before.version,previousLinkId:null,reason:'Bracket completion is required before this assembly.'};
    expectStatus(await call(staff,'GET',path),404);
    expectStatus(await call(other,'GET',path),404);
    expectStatus(await call(staff,'POST',path,common),403);
    expectStatus(await call(owner,'POST',path,{...common,predecessorId:foreign.id}),404);
    expectStatus(await call(owner,'POST',path,{...common,predecessorId:after.id}),409);
    expectStatus(await call(owner,'POST',path,{...common,expectedPredecessorVersion:before.version+1}),409);
    const primary=expectStatus(await call(owner,'POST',path,common),201).link;
    assert.equal(primary.data.predecessorId,before.id);
    assert.equal(expectStatus(await call(owner,'POST',path,common),200).link.id,primary.id);
    expectStatus(await call(owner,'POST',path,{...common,requestId:randomUUID(),milestoneId:before.id,expectedMilestoneVersion:before.version,
      predecessorId:after.id,expectedPredecessorVersion:after.version}),409);
    const dispatch=expectStatus(await call(owner,'POST',basePath,{requestId:randomUUID(),milestoneId:after.id,assigneeId:staff.id,startsAt,endsAt,assignmentNote:''}),201).appointment;
    assert.equal(expectStatus(await call(owner,'GET',path),200).links[0].ready,false);
    const waiting=expectStatus(await call(staff,'GET',basePath),200).appointments[0];
    assert.equal(waiting.canAcknowledge,false);
    assert.equal(waiting.dependencyBlocked,true);
    const ack={action:'acknowledge',expectedVersion:dispatch.version};
    expectStatus(await call(staff,'PATCH',basePath+'/'+dispatch.id,ack),409);
    const inProgress=expectStatus(await call(owner,'PATCH','/industry-operations/'+before.id,{expectedVersion:before.version,status:'in_progress'}),200);
    const done=expectStatus(await call(owner,'PATCH','/industry-operations/'+before.id,{expectedVersion:inProgress.version,status:'complete',
      data:{completed:date(-1),completionNote:'Synthetic work completed',proofRef:'DEP-PROOF-1'}}),200);
    assert.equal(expectStatus(await call(owner,'GET',path),200).links[0].ready,true);
    assert.equal(expectStatus(await call(staff,'GET',basePath),200).appointments[0].canAcknowledge,true);
    const recorded=expectStatus(await call(staff,'PATCH',basePath+'/'+dispatch.id,ack),200).appointment;
    assert.equal(recorded.status,'acknowledged');
    assert.equal(recorded.data.dependencyLinkId,primary.id);
    assert.equal(recorded.data.predecessorVersion,done.version);
    assert.match(recorded.data.predecessorCompletionSha256,/^[a-f0-9]{64}$/);
    const removed=expectStatus(await call(owner,'POST',path,{requestId:randomUUID(),action:'clear',milestoneId:after.id,
      expectedMilestoneVersion:after.version,previousLinkId:primary.id,reason:'Reviewed separate dependency clearance.'}),201).link;
    assert.equal(removed.data.previousLinkId,primary.id);
    const historical=expectStatus(await call(owner,'GET',basePath),200).appointments[0];
    assert.equal(historical.version,recorded.version);
    assert.equal(historical.data.predecessorCompletionSha256,recorded.data.predecessorCompletionSha256);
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
