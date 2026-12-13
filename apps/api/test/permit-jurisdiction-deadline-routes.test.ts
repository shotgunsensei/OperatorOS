import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed jurisdiction deadline queue uses only explicit references, invalidates stale reviews and preserves seen history',async(t)=>{
  await ensureSchemaReady();
  const fastify=(await import('fastify')).default;
  const cookie=(await import('@fastify/cookie')).default;
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=fastify();
  type Actor=Awaited<ReturnType<typeof createTestUser>>;
  const actors:Actor[]=[];
  let membership:{tenantId:string;userId:string}|undefined;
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
    membership={tenantId:owner.currentTenantId,userId:staff.id};
    fixtureModule=await createTestModule('permit-warranty');
    await db.insert(tenantModules).values([owner,other].map(u=>({
      tenantId:u.currentTenantId,moduleId:fixtureModule!.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUsers).values({...membership,role:'member'});
    await db.insert(tenantUserModuleAccess).values({...membership,moduleId:fixtureModule.id,accessLevel:'user'});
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
    const data={site:'Example address',owner:'Example contractor',targetDate:'2026-12-23'};
    const project=expectStatus(await add('project','Synthetic closeout job',data),201);
    const neighborJob=expectStatus(await add('project','Different job',data),201);
    const permit=expectStatus(await add('permit','Synthetic permit',{projectId:project.id,authority:'Recorded jurisdiction',number:'',nextDate:'2026-12-01',note:''}),201);
    const check=expectStatus(await add('inspection','Synthetic inspection',{permitId:permit.id,date:'2026-12-02',inspector:'',result:''}),201);
    const desk='/jurisdiction-deadlines';
    const record='/projects/'+project.id+'/jurisdiction-deadlines';
    const wrong='/projects/'+neighborJob.id+'/jurisdiction-deadlines';
    const command={requestId:randomUUID(),sourceId:check.id,sourceVersion:check.version,permitVersion:permit.version,
      purpose:'inspection_response',deadline:'2026-12-14',reference:'SYN-JUR-1',previousId:null};
    assert.deepEqual(expectStatus(await call(owner,'GET',desk),200).rows,[]);
    expectStatus(await call(staff,'GET',desk),404);
    expectStatus(await call(staff,'POST',record,command),403);
    expectStatus(await call(other,'POST',record,command),404);
    expectStatus(await call(owner,'POST',wrong,command),404);
    expectStatus(await call(owner,'POST',record,{...command,deadline:'2026-02-30'}),400);
    const a=expectStatus(await call(owner,'POST',record,command),201).deadline;
    assert.equal(a.data.deadline,'2026-12-14');
    assert.equal(expectStatus(await call(owner,'POST',record,command),200).deadline.id,a.id);
    assert.equal(expectStatus(await call(owner,'GET',desk),200).rows[0].stage,'unreviewed');
    const review='/projects/'+project.id+'/jurisdiction-deadlines/'+a.id+'/review';
    const ack={requestId:randomUUID(),sourceVersion:check.version,permitVersion:permit.version,
      deadlineSha256:a.data.sha256,previousReviewId:null,decision:'acknowledged',note:'Reviewed the exact recorded notice.'};
    expectStatus(await call(staff,'POST',review,ack),403);
    expectStatus(await call(owner,'POST',review,{...ack,deadlineSha256:'0'.repeat(64)}),409);
    const seen=expectStatus(await call(owner,'POST',review,ack),201).review;
    assert.equal(expectStatus(await call(owner,'POST',review,ack),200).review.id,seen.id);
    const esc={...ack,requestId:randomUUID(),previousReviewId:seen.id,decision:'escalated',note:'Flagged for internal follow-up.'};
    const escalated=expectStatus(await call(owner,'POST',review,esc),201).review;
    assert.equal(escalated.data.previousReviewId,seen.id);
    assert.equal(expectStatus(await call(owner,'GET',desk),200).rows[0].stage,'escalated');
    const movedTo=new Date(Date.now()+2*86_400_000).toISOString().slice(0,10);
    const move=expectStatus(await call(owner,'POST','/projects/'+project.id+'/inspections/'+check.id+'/schedule-moves',{
      requestId:randomUUID(),expectedVersion:check.version,expectedPermitVersion:permit.version,expectedDate:'2026-12-02',
      expectedAuthorityAttemptId:null,newDate:movedTo,reason:'Synthetic internal move invalidates the previously reviewed source.'}),201).move;
    const updated={version:move.inspectionVersionAfter};
    assert.equal(expectStatus(await call(owner,'GET',desk),200).rows[0].stage,'source_changed');
    expectStatus(await call(owner,'POST',review,{...esc,requestId:randomUUID()}),409);
    const b=expectStatus(await call(owner,'POST',record,{...command,requestId:randomUUID(),sourceVersion:updated.version,deadline:'2026-12-18',previousId:a.id}),201).deadline;
    assert.equal(b.data.previousId,a.id);
    const row=expectStatus(await call(owner,'GET',desk),200).rows[0];
    assert.equal(row.stage,'unreviewed');
    assert.equal(row.edition.data.deadline,'2026-12-18');
    assert.equal(row.history[1].edition.id,a.id);
    assert.deepEqual(row.history[1].reviews.map((v:{id:string})=>v.id),[escalated.id,seen.id]);
    assert.deepEqual(expectStatus(await call(other,'GET',desk),200).rows,[]);
    const simulatedFailure=t.mock.method(db,'transaction',async()=>{throw new Error('Synthetic internal database detail: SELECT PRIVATE_SENTINEL');});
    try{
      const failed=await call(owner,'GET',desk);
      assert.equal(failed.statusCode,500);
      assert.deepEqual(failed.json(),{code:'PERMIT_JURISDICTION_DEADLINE_UNAVAILABLE',error:'Jurisdiction deadline review is temporarily unavailable.'});
      assert.doesNotMatch(failed.body,/PRIVATE_SENTINEL|SELECT|parameters|database detail/);
      assert.equal(failed.headers['cache-control'],'private, no-store');
    }finally{simulatedFailure.mock.restore();}
  }finally{
    await app.close();
    if(membership){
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
