import assert from 'node:assert/strict';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Church manual historical contribution is off by default and exact finance principals retain original after reviewed reversal',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-manual-contribution-disposable-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default(),off=(await import('fastify')).default();
  const {registerChurchManualContributionPilot}=await import('../src/routes/church-manual-contribution-pilot-routes.js');
  const actors:Actor[]=[];
  const actor=async()=>{const next=await createTestUser();actors.push(next);return next;};
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  try {
    const owner=await actor(),recorder=await actor(),reviewer=await actor(),peerReviewer=await actor(),outsider=await actor();
    const tenant=owner.currentTenantId;
    const module=fixture=await createTestModule(slug);
    await db.insert(tenantUsers).values([recorder,reviewer,peerReviewer].map(user=>({tenantId:tenant,userId:user.id,role:'member' as const})));
    await db.insert(tenantModules).values([tenant,outsider.currentTenantId].map(tenantId=>({
      tenantId,moduleId:module.id,source:'admin' as const,allowAllMembers:false,status:'enabled' as const,
    })));
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:owner.id,moduleId:module.id,accessLevel:'manager'});
    const headers=(user:Actor)=>({authorization:'Bearer '+signToken({
      userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
    }),'x-tenant-id':user.id===outsider.id?user.currentTenantId:tenant});
    await app.register((await import('@fastify/cookie')).default);
    await registerIndustryOperationsRoutes(app);
    const allowlist=JSON.stringify({tenantId:tenant,recorders:[recorder.id],reviewers:[reviewer.id,peerReviewer.id]});
    assert.equal(process.env.PARITY_DATABASE_IS_DISPOSABLE,'1');
    await registerChurchManualContributionPilot(app,allowlist);
    await registerChurchManualContributionPilot(off,allowlist,{});
    await app.ready();
    await off.ready();
    const list=(user=owner)=>app.inject({method:'GET',url:base,headers:headers(user)});
    function check(r:{statusCode:number;body:string;json:()=>any},status:number) {
      assert.equal(r.statusCode,status,r.body);return r.json();
    }
    const self=base+'/manual-contributions';
    const api=(user:Actor,path='',payload?:unknown)=>app.inject({
      method:payload?'POST':'GET',url:self+path,headers:headers(user),...(payload?{payload:payload as Record<string,unknown>}:{})});
    assert.equal((await off.inject({method:'GET',url:self})).statusCode,404);
    check(await api(owner),404);
    check(await api(outsider),404);
    check(await list(recorder),403);
    const date=new Date(Date.now()-2*86_400_000).toISOString().slice(0,10);
    const entry={entryRef:'ENTRY-ABC123',occurredOn:date,grossCents:1043,feeCents:43,netCents:1000,
      allocations:[{code:'GENERAL',cents:1000},{code:'PROGRAM',cents:43}]};
    const input={batchRef:'BATCH-ABC123',entries:[entry]};
    check(await api(reviewer,'',input),404);
    check(await api(recorder,'',{...input,entries:[{...entry,donorEmail:'synthetic@example.test'}]}),400);
    check(await api(recorder,'',{...input,entries:[{...entry,netCents:1001}]}),400);
    const open=check(await api(recorder,'',input),201).record;
    const listPrivate=await api(reviewer);
    assert.equal(listPrivate.headers['cache-control'],'no-store');
    assert.equal(check(listPrivate,200).records[0].id,open.id);
    assert.deepEqual(check(await api(recorder,'',input),200).record,open);
    check(await api(recorder,'',{...input,batchRef:'BATCH-ABC456'}),409);
    check(await api(recorder,'/'+open.id+'/review',{expectedVersion:open.version,decision:'accept'}),404);
    check(await api(reviewer,'/'+open.id+'/review',{expectedVersion:open.version+1,decision:'accept'}),409);
    const accepted=check(await api(reviewer,'/'+open.id+'/review',{expectedVersion:open.version,decision:'accept'}),200).record;
    assert.deepEqual(accepted.evidence.totals,{grossCents:1043,feeCents:43,netCents:1000,allocatedCents:1043});
    const correction={originalId:open.id,originalVersion:accepted.version,correctionRef:'CORR-ABC123',reason:'source-reconciliation'};
    const staged=check(await api(recorder,'/correction',correction),201).record;
    assert.deepEqual(staged.evidence.totals,{grossCents:-1043,feeCents:-43,netCents:-1000,allocatedCents:-1043});
    check(await api(recorder,'/correction',{...correction,correctionRef:'CORR-ABC456'}),409);
    const reviewPath='/'+staged.id+'/reversal-review', decisionPath='/'+staged.id+'/review';
    check(await api(recorder,reviewPath),404);
    check(await api(owner,reviewPath),404);
    check(await api(outsider,reviewPath),404);
    check(await api(reviewer,'/'+open.id+'/reversal-review'),404);
    const comparison=check(await api(reviewer,reviewPath),200);
    const peer=check(await api(peerReviewer,reviewPath),200);
    assert.equal(comparison.status,'pending');
    assert.equal(comparison.witnessed,false);
    assert.notEqual(peer.review.digest,comparison.review.digest);
    assert.deepEqual(comparison.review.funds,[
      {code:'GENERAL',originalCents:1000,reversalCents:-1000,netCents:0},
      {code:'PROGRAM',originalCents:43,reversalCents:-43,netCents:0},
    ]);
    assert.equal(comparison.review.source.reference,'BATCH-ABC123');
    assert.equal(comparison.review.source.version,accepted.version);
    assert.equal(comparison.review.correction.reason,'source-reconciliation');
    assert.equal(comparison.review.correction.version,staged.version);
    const exactDecision={expectedVersion:staged.version,decision:'accept',witness:{
      confirmed:true,originalVersion:comparison.review.source.version,digest:comparison.review.digest}};
    check(await api(reviewer,decisionPath,{expectedVersion:staged.version,decision:'accept'}),409);
    check(await api(peerReviewer,decisionPath,exactDecision),409);
    check(await api(reviewer,decisionPath,{...exactDecision,witness:{...exactDecision.witness,originalVersion:accepted.version+1}}),409);
    const approved=check(await api(reviewer,decisionPath,exactDecision),200).record;
    assert.equal(approved.witnessed,true);
    assert.deepEqual(check(await api(reviewer,decisionPath,exactDecision),200).record,approved);
    check(await api(reviewer,decisionPath,{...exactDecision,witness:{...exactDecision.witness,digest:'0'.repeat(64)}}),409);
    const trace=check(await api(peerReviewer,reviewPath),200);
    assert.equal(trace.status,'accepted');
    assert.equal(trace.witnessed,true);
    assert.deepEqual(trace.review,comparison.review);
    assert.equal(approved.originalId,open.id);
    const visible=check(await api(reviewer),200).records as Array<{id:string;status:string;evidence:unknown}>;
    assert.deepEqual(visible.find(row=>row.id===open.id)?.evidence,accepted.evidence);
    assert.equal(visible.find(row=>row.id===open.id)?.status,'accepted');
    check(await api(reviewer,'/'+open.id+'/review',{expectedVersion:accepted.version,decision:'decline'}),409);
    const generic=check(await list(),200).records as Array<{id:string;kind:string}>;
    assert.equal(generic.some(row=>row.id===open.id||row.id===staged.id),false);
  } finally {
    await app.close();
    await off.close();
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
