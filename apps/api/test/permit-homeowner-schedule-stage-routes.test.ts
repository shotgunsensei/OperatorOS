import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed manager stages private homeowner wording while stale and foreign sources are refused',async()=>{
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

    const project=expectStatus(await add('project','Synthetic planning job',data),201);
    const neighbor=expectStatus(await add('project','Synthetic other job',data),201);
    const addWork=(projectId:string)=>add('crew_milestone','Internal electrical title', {projectId,crew:'Do not release crew',
      workArea:'Internal work area',start:'2026-12-16',due:'2026-12-20',blocker:'',completed:'',completionNote:'',proofRef:''});
    const task=expectStatus(await addWork(project.id),201),outside=expectStatus(await addWork(neighbor.id),201);
    const route='/projects/'+project.id+'/homeowner-schedule-stage';
    const body={requestId:randomUUID(),expectedProjectVersion:project.version,previousDraftId:null,confirmed:true,
      entries:[{milestoneId:task.id,expectedVersion:task.version,label:'Lighting work',selectionPrompt:'Choose fixture finish'}]};
    expectStatus(await call(staff,'GET',route),404);
    expectStatus(await call(other,'GET',route),404);
    expectStatus(await call(staff,'POST',route,body),404);
    expectStatus(await call(owner,'POST',route,{...body,entries:[{...body.entries[0],milestoneId:outside.id}]}),404);
    expectStatus(await call(owner,'POST',route,{...body,entries:[{...body.entries[0],expectedVersion:task.version+1}]}),409);
    const racing=await Promise.all([call(owner,'POST',route,body),call(owner,'POST',route,body)]);
    assert.deepEqual(racing.map(r=>r.statusCode).sort(),[200,201]);
    const saved=racing[0].json().draft;
    assert.equal(saved.id,racing[1].json().draft.id);
    assert.equal(saved.released,false);
    assert.deepEqual(saved.display,[{label:'Lighting work',selectionPrompt:'Choose fixture finish',plannedStart:'2026-12-16',plannedThrough:'2026-12-20'}]);
    const shown=await call(owner,'GET',route);
    assert.equal(shown.headers['cache-control'],'private, no-store');
    assert.equal(expectStatus(shown,200).current.id,saved.id);
    assert.doesNotMatch(shown.body,/Internal electrical title|Do not release crew|Internal work area|Example address|Example contractor/);
    assert.ok(!shown.body.includes(task.id));
    const revised=expectStatus(await call(owner,'PATCH','/industry-operations/'+task.id,{expectedVersion:task.version,data:{due:'2026-12-21'}}),200);
    const stale=expectStatus(await call(owner,'GET',route),200);
    assert.equal(stale.status,'historical');assert.equal(stale.current,null);assert.equal(stale.history[0].id,saved.id);
    const next=expectStatus(await call(owner,'POST',route,{...body,requestId:randomUUID(),previousDraftId:saved.id,
      entries:[{...body.entries[0],expectedVersion:revised.version}]}),201).draft;
    assert.equal(next.display[0].plannedThrough,'2026-12-21');assert.notEqual(next.id,saved.id);
    expectStatus(await call(owner,'GET',route+'/owner'),404);
    const started=expectStatus(await call(owner,'PATCH','/industry-operations/'+task.id,{expectedVersion:revised.version,status:'in_progress'}),200);
    const complete=expectStatus(await call(owner,'PATCH','/industry-operations/'+task.id,{expectedVersion:started.version,status:'complete',
      data:{completed:'2026-12-21',completionNote:'Synthetic work complete.',proofRef:'PRIVATE CREW REF'}}),200);
    const turnover=expectStatus(await add('closeout','Private closeout document title',{projectId:project.id,due:'2026-12-22',signedBy:'',note:'PRIVATE DOCUMENT REF'}),201);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+turnover.id,{expectedVersion:turnover.version,status:'signed',
      data:{signedBy:'PRIVATE RECORDER'}}),200);
    const packetRoute='/projects/'+project.id+'/closeout-packets';
    const review=expectStatus(await call(owner,'GET',packetRoute+'/review'),200);
    const packet=expectStatus(await call(owner,'POST',packetRoute,{expectedVersion:review.expectedVersion,expectedSourceSha256:review.sourceSha256,
      expectedPreviousSha256:review.expectedPreviousSha256,requestId:randomUUID()}),201).packet;
    const candidates=await call(owner,'GET',route);
    const docSource=expectStatus(candidates,200).documentCandidates;
    assert.equal(docSource.id,packet.id);assert.equal(docSource.digest,packet.digest);
    assert.equal(docSource.entries.length,1);assert.equal(docSource.entries[0].id,turnover.id);
    assert.doesNotMatch(candidates.body,/PRIVATE DOCUMENT REF|PRIVATE CREW REF|PRIVATE RECORDER|Private closeout document title/);
    const d=docSource.entries[0],selection={id:d.id,sourceVersion:d.sourceVersion,sha256:d.sha256,label:'Final work review'};
    const ready={...body,requestId:randomUUID(),previousDraftId:next.id,entries:[{...body.entries[0],expectedVersion:complete.version}],
      documents:{packetId:packet.id,packetSha256:packet.digest,selections:[selection]}};
    expectStatus(await call(owner,'POST',route,{...ready,documents:{...ready.documents,packetId:randomUUID()}}),409);
    expectStatus(await call(owner,'POST',route,{...ready,documents:{...ready.documents,selections:[{...selection,sourceVersion:d.sourceVersion+1}]}}),409);
    const combined=expectStatus(await call(owner,'POST',route,ready),201).draft;
    assert.deepEqual(combined.documents,[{label:'Final work review',availability:'reference_only'}]);
    assert.equal(combined.released,false);
    assert.equal(expectStatus(await call(owner,'GET',route),200).current.id,combined.id);
    expectStatus(await add('closeout','Separate requirement changes reviewed facts',{projectId:project.id,due:'2026-12-22',signedBy:'',note:''}),201);
    const withheld=expectStatus(await call(owner,'GET',route),200);
    assert.equal(withheld.status,'historical');assert.equal(withheld.current,null);assert.equal(withheld.documentCandidates,null);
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
