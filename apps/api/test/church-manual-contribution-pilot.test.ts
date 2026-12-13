import assert from 'node:assert/strict';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Synthetic fiscal close seals exact typed allocations and posts one reversible correction in the next open period',async()=>{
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
    const owner=await actor(),recorder=await actor(),reviewer=await actor(),closer=await actor(),outsider=await actor();
    const tenant=owner.currentTenantId;
    const module=fixture=await createTestModule(slug);
    await db.insert(tenantUsers).values([recorder,reviewer,closer].map(user=>({tenantId:tenant,userId:user.id,role:'member' as const})));
    await db.insert(tenantModules).values([tenant,outsider.currentTenantId].map(tenantId=>({
      tenantId,moduleId:module.id,source:'admin' as const,allowAllMembers:false,status:'enabled' as const,
    })));
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:owner.id,moduleId:module.id,accessLevel:'manager'});
    const headers=(user:Actor)=>({authorization:'Bearer '+signToken({
      userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
    }),'x-tenant-id':user.id===outsider.id?user.currentTenantId:tenant});
    await app.register((await import('@fastify/cookie')).default);
    await registerIndustryOperationsRoutes(app);
    const month=(offset:number)=>{
      const now=new Date();
      return new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()+offset,1)).toISOString().slice(0,7);
    };
    const firstMonth=month(-2),secondMonth=month(-1);
    const funds=[{code:'GENERAL',classification:'unrestricted'},{code:'PROGRAM',classification:'earmarked'}];
    const allowlist=JSON.stringify({tenantId:tenant,recorders:[recorder.id],reviewers:[reviewer.id],closingReviewers:[closer.id],firstMonth,funds});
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
    const date=firstMonth+'-03';
    const entry={entryRef:'ENTRY-ABC123',occurredOn:date,grossCents:1043,feeCents:43,netCents:1000,
      allocations:[{code:'GENERAL',cents:1000},{code:'PROGRAM',cents:43}]};
    const input={batchRef:'BATCH-ABC123',entries:[entry]};
    check(await api(reviewer,'',input),404);
    check(await api(recorder,'',{...input,entries:[{...entry,donorEmail:'synthetic@example.test'}]}),400);
    check(await api(recorder,'',{...input,entries:[{...entry,netCents:1001}]}),400);
    for(const cents of [999,1001])check(await api(recorder,'',{...input,entries:[{...entry,
      allocations:[{code:'GENERAL',cents},{code:'PROGRAM',cents:43}]}]}),400);
    check(await api(recorder,'',{...input,entries:[{...entry,allocations:[{code:'NOT-TYPED',cents:1043}]}]}),400);
    check(await api(recorder,'',{...input,entries:[entry,{...entry,entryRef:'ENTRY-OUTSIDE',occurredOn:secondMonth+'-03'}]}),400);
    const prep=(who:Actor,month:string,custodyRef:string,syntheticCustodyNetCents:number)=>api(who,'/period-close/prepare',
      {month,custodyRef,syntheticCustodyNetCents});
    const seal=(who:Actor,row:{id:string;version:number;digest:string})=>api(who,'/period-close/'+row.id+'/seal',
      {confirmed:true,expectedVersion:row.version,digest:row.digest});
    const open=check(await api(recorder,'',input),201).record;
    const listPrivate=await api(reviewer);
    assert.equal(listPrivate.headers['cache-control'],'no-store');
    assert.equal(check(listPrivate,200).records[0].id,open.id);
    assert.deepEqual(check(await api(recorder,'',input),200).record,open);
    check(await api(recorder,'',{...input,batchRef:'BATCH-ABC456'}),409);
    check(await api(recorder,'/'+open.id+'/review',{expectedVersion:open.version,decision:'accept'}),404);
    check(await api(reviewer,'/'+open.id+'/review',{expectedVersion:open.version+1,decision:'accept'}),409);
    check(await prep(recorder,firstMonth,'RECON-PENDING',1000),409);
    const accepted=check(await api(reviewer,'/'+open.id+'/review',{expectedVersion:open.version,decision:'accept'}),200).record;
    assert.deepEqual(accepted.evidence.totals,{grossCents:1043,feeCents:43,netCents:1000,allocatedCents:1043});
    const correction={originalId:open.id,originalVersion:accepted.version,correctionRef:'CORR-ABC123',reason:'source-reconciliation'};
    check(await api(recorder,'/correction',correction),409);
    check(await prep(recorder,secondMonth,'RECON-WRONGPERIOD',1000),409);
    check(await prep(recorder,firstMonth,'RECON-WRONGNET',999),409);
    check(await prep(closer,firstMonth,'RECON-CLOSER',1000),404);
    const prepared=check(await prep(recorder,firstMonth,'RECON-CUSTODY01',1000),201).receipt;
    assert.equal(prepared.fundsMoved,false);
    assert.equal(prepared.status,'prepared');
    assert.deepEqual(prepared.summary.fundTotals,[{code:'GENERAL',classification:'unrestricted',cents:1000},
      {code:'PROGRAM',classification:'earmarked',cents:43}]);
    check(await seal(recorder,prepared),404);
    check(await seal(reviewer,prepared),404);
    check(await seal(outsider,prepared),404);
    const concurrent=await Promise.all([seal(closer,prepared),seal(closer,prepared)]);
    assert.deepEqual(concurrent.map(r=>r.statusCode).sort(),[200,409]);
    const closed=concurrent.find(r=>r.statusCode===200)!.json().receipt;
    assert.equal(closed.status,'sealed');
    assert.deepEqual(closed.summary,prepared.summary);
    check(await api(recorder,'',{batchRef:'BATCH-OLDLATE',entries:[{...entry,entryRef:'ENTRY-OLDLATE'}]}),409);
    const staged=check(await api(recorder,'/correction',correction),201).record;
    assert.equal(staged.postingMonth,secondMonth);
    assert.equal(staged.originalCloseId,closed.id);
    assert.deepEqual(staged.evidence.totals,{grossCents:-1043,feeCents:-43,netCents:-1000,allocatedCents:-1043});
    check(await api(recorder,'/correction',{...correction,correctionRef:'CORR-ABC456'}),409);
    const approved=check(await api(reviewer,'/'+staged.id+'/review',{expectedVersion:staged.version,decision:'accept'}),200).record;
    assert.equal(approved.originalId,open.id);
    check(await prep(recorder,secondMonth,'RECON-CUSTODY01',-1000),409);
    const negative=check(await prep(recorder,secondMonth,'RECON-CUSTODY02',-1000),201).receipt;
    const nextClosed=check(await seal(closer,negative),200).receipt;
    assert.equal(nextClosed.month,secondMonth);
    assert.deepEqual(nextClosed.summary.fundTotals,[{code:'GENERAL',classification:'unrestricted',cents:-1000},
      {code:'PROGRAM',classification:'earmarked',cents:-43}]);
    const observed=check(await api(closer,'/period-close'),200).receipts;
    assert.deepEqual(observed.find((each:{id:string})=>each.id===closed.id),closed);
    check(await api(owner,'/period-close'),404);
    const visible=check(await api(reviewer),200).records as Array<{id:string;status:string;evidence:unknown}>;
    assert.deepEqual(visible.find(row=>row.id===open.id)?.evidence,accepted.evidence);
    assert.equal(visible.find(row=>row.id===open.id)?.status,'accepted');
    check(await api(reviewer,'/'+open.id+'/review',{expectedVersion:accepted.version,decision:'decline'}),409);
    const generic=check(await list(),200).records as Array<{id:string;kind:string}>;
    assert.equal(generic.some(row=>row.id===open.id||row.id===staged.id||row.id===closed.id||row.id===nextClosed.id),false);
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
