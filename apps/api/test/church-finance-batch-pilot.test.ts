import assert from 'node:assert/strict';
import test from 'node:test';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers, users } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Synthetic Church batch retains immutable prepare, independently reviewed acceptance, and separate current net witness',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-manual-contribution-disposable-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default(),off=(await import('fastify')).default();
  const {registerChurchFinanceAuthorityPilot}=await import('../src/routes/church-finance-authority-pilot-routes.js');
  const actors:Actor[]=[];
  const actor=async()=>{const next=await createTestUser();actors.push(next);return next;};
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  try {
    const owner=await actor(),recorder=await actor(),reviewer=await actor(),reconciler=await actor(),outsider=await actor();
    const tenant=owner.currentTenantId;
    const module=fixture=await createTestModule(slug);
    await db.update(users).set({emailVerifiedAt:new Date('2026-01-01T00:00:00.000Z')}).where(inArray(users.id,actors.map(a=>a.id)));
    await db.insert(tenantUsers).values([recorder,reviewer,reconciler].map(user=>({tenantId:tenant,userId:user.id,role:'member' as const})));
    await db.insert(tenantModules).values([tenant,outsider.currentTenantId].map(tenantId=>({
      tenantId,moduleId:module.id,source:'admin' as const,allowAllMembers:false,status:'enabled' as const,
    })));
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:owner.id,moduleId:module.id,accessLevel:'manager'});
    const headers=(user:Actor)=>({authorization:'Bearer '+signToken({
      userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
    }),'x-tenant-id':user.id===outsider.id?user.currentTenantId:tenant});
    await app.register((await import('@fastify/cookie')).default);
    await registerIndustryOperationsRoutes(app);
    const finance='/v1/modules/church-ops/finance-authority-pilot',batches=finance+'/batches';
    const config={syntheticOnly:true,recorders:[recorder.id],knownFunds:['GENERAL','PROGRAM']};
    await registerChurchFinanceAuthorityPilot(app,tenant,process.env,config);
    await registerChurchFinanceAuthorityPilot(off,tenant,{},config);
    await app.ready();await off.ready();
    assert.equal((await off.inject({method:'GET',url:batches})).statusCode,404);
    assert.ok(app.hasRoute({method:'GET',url:batches}),'run against an explicitly disposable, named loopback database');
    const call=(user:Actor,url:string,payload?:unknown)=>app.inject({
      method:payload?'POST':'GET',url,headers:headers(user),...(payload?{payload:payload as Record<string,unknown>}:{})});
    const check=(r:{statusCode:number;body:string;json:()=>any},status:number)=>{
      assert.equal(r.statusCode,status,r.body);return r.json();
    };
    const appointment={action:'appoint',userId:reviewer.id};
    check(await call(owner,finance+'/designations',{...appointment,userId:recorder.id}),404);
    check(await call(recorder,finance+'/designations',appointment),403);
    check(await call(owner,batches),404);
    check(await call(reviewer,batches),404);
    check(await call(outsider,batches),404);
    const granted=check(await call(owner,finance+'/designations',appointment),200);
    const occurredOn=new Date(Date.now()-2*86_400_000).toISOString().slice(0,10);
    const entry={entryRef:'ENTRY-SYN0001',occurredOn,grossCents:1043,feeCents:43,netCents:1000,
      allocations:[{code:'GENERAL',cents:1000},{code:'PROGRAM',cents:43}]};
    const payload={batchRef:'BATCH-SYN0001',entries:[entry]};
    check(await call(reviewer,batches,payload),404);
    check(await call(recorder,batches,{...payload,batchRef:'BATCH-REAL01'}),400);
    check(await call(recorder,batches,{...payload,entries:[{...entry,grossCents:1043.5}]}),400);
    check(await call(recorder,batches,{...payload,entries:[{...entry,donorEmail:'synthetic@example.test'}]}),400);
    check(await call(recorder,batches,{...payload,entries:[{...entry,netCents:1001}]}),400);
    check(await call(recorder,batches,{...payload,entries:[{...entry,allocations:[{code:'UNKNOWN',cents:1043}]}]}),400);
    check(await call(recorder,batches,{...payload,entries:[{...entry,allocations:[{code:'GENERAL',cents:1044}]}]}),400);
    check(await call(recorder,batches,{...payload,entries:[{...entry,allocations:[{code:'GENERAL',cents:1042}]}]}),400);
    const ready=check(await call(recorder,batches,payload),201).batch,exact=batches+'/'+ready.id;
    const stored=async()=>{
      const [row]=await db.select().from(moduleWorkflowItems).where(and(
        eq(moduleWorkflowItems.id,ready.id),eq(moduleWorkflowItems.tenantId,tenant),
        eq(moduleWorkflowItems.moduleSlug,'church-finance-authority-pilot'),eq(moduleWorkflowItems.itemType,'synthetic-manual-batch'),
      ));
      return row;
    };
    // Use a direct read immediately after HTTP 201, without an advisory lock,
    // signed follow-on read, or retry that could hide an early acknowledgment.
    const original=await stored();
    assert.ok(original,'HTTP 201 must not be delivered before the exact batch is committed.');
    assert.equal(original.status,'prepared');
    assert.equal(original.data.digest,ready.digest);
    const visible=await call(reviewer,batches);
    assert.equal(visible.headers['cache-control'],'private, no-store');
    assert.deepEqual(check(visible,200).batches,[{id:ready.id,reference:payload.batchRef}]);
    assert.doesNotMatch(visible.body,/gross|ENTRY-SYN|GENERAL/);
    assert.deepEqual(check(await call(reviewer,exact),200).batch,ready);
    assert.deepEqual(ready.evidence.totals,{grossCents:1043,feeCents:43,netCents:1000,allocatedCents:1043});
    check(await call(recorder,batches,{...payload,batchRef:'BATCH-SYN0002'}),409);
    assert.deepEqual(check(await call(recorder,batches,payload),200).batch,ready);
    const command={expectedVersion:1,digest:ready.digest,decision:'accept'};
    check(await call(reviewer,exact+'/review',{...command,digest:'e'.repeat(64)}),409);
    check(await call(recorder,exact+'/review',command),404);
    const revoke={action:'revoke',userId:reviewer.id,designationId:granted.designationId};
    check(await call(owner,finance+'/designations',revoke),200);
    check(await call(reviewer,batches),404);
    check(await call(reviewer,exact),404);
    check(await call(reviewer,exact+'/review',command),404);
    const renewed=check(await call(owner,finance+'/designations',appointment),200);
    assert.notEqual(renewed.designationId,granted.designationId);
    const approvals=await Promise.all([call(reviewer,exact+'/review',command),call(reviewer,exact+'/review',command)]);
    const reviewed=check(approvals[0],200).batch;
    assert.deepEqual(check(approvals[1],200).batch,reviewed);
    assert.equal(reviewed.status,'accepted');
    assert.equal(reviewed.limits.fundsMoved,false);
    assert.deepEqual(reviewed.evidence,ready.evidence);
    assert.deepEqual(await stored(),original); // acceptance creates a distinct immutable receipt
    check(await call(reviewer,exact+'/review',{...command,decision:'decline'}),409);
    assert.equal(check(await call(recorder,exact),200).batch.receipt.id,reviewed.receipt.id);
    const reconAppointment={action:'appoint',userId:reconciler.id};
    const designated=check(await call(owner,finance+'/designations',reconAppointment),200);
    const reconcile=exact+'/reconcile';
    const observation={acceptanceId:reviewed.receipt.id,digest:ready.digest,depositRef:'DEPOSIT-SYN0001',observedNetCents:1000,confirmed:true};
    const originalDecision=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,reviewed.receipt.id)).then(rows=>rows[0]);
    assert.ok(originalDecision);
    check(await call(reviewer,reconcile,observation),404); // the accepting reviewer cannot reconcile
    check(await call(recorder,reconcile,observation),404);
    check(await call(outsider,reconcile,observation),404);
    check(await call(reconciler,reconcile,{...observation,acceptanceId:crypto.randomUUID()}),409);
    check(await call(reconciler,reconcile,{...observation,depositRef:'REAL-REF-123'}),400);
    check(await call(reconciler,reconcile,{...observation,observedNetCents:1001}),409);
    assert.equal(check(await call(reconciler,exact),200).batch.netWitness,null);
    check(await call(owner,finance+'/designations',{action:'revoke',userId:reconciler.id,designationId:designated.designationId}),200);
    check(await call(reconciler,exact),404);
    check(await call(reconciler,reconcile,observation),404);
    const renewedWitness=check(await call(owner,finance+'/designations',reconAppointment),200);
    assert.notEqual(renewedWitness.designationId,designated.designationId);
    const pair=await Promise.all([call(reconciler,reconcile,observation),call(reconciler,reconcile,observation)]);
    const closed=check(pair[0],200).batch;
    assert.deepEqual(check(pair[1],200).batch,closed);
    assert.equal(closed.netWitness.observedNetCents,1000);
    assert.equal(closed.status,'accepted');
    assert.ok(closed.netWitness.id);
    assert.equal(closed.limits.fundsMoved,false);
    assert.deepEqual(await stored(),original);
    assert.deepEqual(await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,reviewed.receipt.id)).then(rows=>rows[0]),originalDecision);
    assert.doesNotMatch((await call(recorder,exact)).body,/DEPOSIT-SYN|designationId/);
    check(await call(reconciler,reconcile,{...observation,depositRef:'DEPOSIT-SYN0002'}),409);

    const different=check(await call(recorder,batches,{batchRef:'BATCH-SYN0003',entries:[{...entry,entryRef:'ENTRY-SYN0003'}]}),201).batch;
    const secondBatch=batches+'/'+different.id;
    const secondObservation={...observation,digest:different.digest};
    check(await call(reconciler,secondBatch+'/reconcile',secondObservation),409); // pending is not accepted evidence
    const secondDecision=check(await call(reviewer,secondBatch+'/review',{...command,digest:different.digest}),200).batch;
    check(await call(reconciler,secondBatch+'/reconcile',{...secondObservation,acceptanceId:secondDecision.receipt.id}),409);
    assert.equal(check(await call(reconciler,secondBatch),200).batch.netWitness,null);
    const contested=check(await call(recorder,batches,{batchRef:'BATCH-SYN0004',entries:[{...entry,entryRef:'ENTRY-SYN0004'}]}),201).batch;
    const contestedPath=batches+'/'+contested.id;
    const contestedReview=contestedPath+'/review';
    const batchBefore=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,contested.id)).then(rows=>rows[0]);
    assert.ok(batchBefore);
    // Both reviewers currently hold distinct explicit designations. Start by
    // giving each the same exact prepared version and send opposing decisions.
    for(const author of [reviewer,reconciler])
      assert.equal(check(await call(author,contestedPath),200).batch.digest,contested.digest);
    const proposals=[
      {actor:reviewer,body:{expectedVersion:1,digest:contested.digest,decision:'accept'}},
      {actor:reconciler,body:{expectedVersion:1,digest:contested.digest,decision:'decline'}},
    ];
    const decisions=await Promise.all(proposals.map(p=>call(p.actor,contestedReview,p.body)));
    assert.deepEqual(decisions.map(result=>result.statusCode).sort(),[200,409]);
    const winningIndex=decisions.findIndex(result=>result.statusCode===200);
    const winner=proposals[winningIndex]!;
    const loser=proposals[1-winningIndex]!;
    const acceptedRace=check(decisions[winningIndex]!,200).batch;
    assert.equal(acceptedRace.status,winner.body.decision==='accept'?'accepted':'declined');
    const decisionRows=()=>db.select().from(moduleWorkflowItems).where(and(
      eq(moduleWorkflowItems.tenantId,tenant),eq(moduleWorkflowItems.moduleSlug,'church-finance-authority-pilot'),
      eq(moduleWorkflowItems.itemType,'synthetic-batch-decision'),sql`${moduleWorkflowItems.data}->>'batchId'=${contested.id}`,
    ));
    const [signed]=await decisionRows();
    assert.ok(signed,'decision must be committed before HTTP success');
    assert.equal(signed.id,acceptedRace.receipt.id);
    assert.equal(signed.createdByUserId,winner.actor.id);
    assert.equal(signed.data.decision,winner.body.decision);
    assert.deepEqual(await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,contested.id)).then(rows=>rows[0]),batchBefore);
    assert.deepEqual(check(await call(winner.actor,contestedReview,winner.body),200).batch,acceptedRace);
    check(await call(loser.actor,contestedReview,loser.body),409);
    check(await call(loser.actor,contestedReview,winner.body),409);
    assert.deepEqual(await decisionRows(),[signed]);
    const generic=check(await call(owner,base),200).records as Array<{id:string}>;
    assert.equal(generic.some(row=>row.id===ready.id||row.id===reviewed.receipt.id||row.id===closed.netWitness.id),false);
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
