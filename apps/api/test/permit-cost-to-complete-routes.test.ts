import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed cost-to-complete receipt binds dated facts, current exact baseline and complete manager review',async()=>{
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
    const p={site:'Synthetic cost worksite',owner:'Synthetic contractor',targetDate:'2026-12-23'};
    const project=expectStatus(await add('project','Synthetic cost job',p),201);
    const sibling=expectStatus(await add('project','Synthetic neighboring job',p),201);
    const today=new Date().toISOString().slice(0,10);
    const future=new Date(Date.now()+7*86_400_000).toISOString().slice(0,10);
    const baseEstimate=(projectId:string)=>add('job_estimate','Accepted scope baseline',{projectId,scope:'Synthetic work',laborCents:'65000',
      materialCents:'25000',allowanceCents:'10000',validThrough:future,presentedOn:'',decidedOn:'',decisionBy:'',approvalRef:''});
    async function acceptBaseline(projectId:string){
      const draft=expectStatus(await baseEstimate(projectId),201);
      const presented=expectStatus(await call(owner,'PATCH','/industry-operations/'+draft.id,{expectedVersion:draft.version,status:'presented',data:{presentedOn:today}}),200);
      return expectStatus(await call(owner,'PATCH','/industry-operations/'+draft.id,{expectedVersion:presented.version,status:'accepted',
        data:{decidedOn:today,decisionBy:'Synthetic customer',approvalRef:'BASE-CUSTOMER-1'}}),200);
    }
    const estimate=await acceptBaseline(project.id),alternate=await acceptBaseline(sibling.id);
    const cost='/projects/'+project.id+'/estimates/'+estimate.id+'/cost-controls';
    const foreign='/projects/'+sibling.id+'/estimates/'+alternate.id+'/cost-controls';
    const worksheet=cost+'/cost-to-complete';
    expectStatus(await call(other,'GET',worksheet),404);
    expectStatus(await call(staff,'GET',worksheet),404);
    expectStatus(await call(owner,'GET','/projects/'+sibling.id+'/estimates/'+estimate.id+'/cost-controls/cost-to-complete'),404);
    const empty=expectStatus(await call(owner,'GET',worksheet),200);
    assert.equal(empty.status,'source_incomplete');
    assert.equal(empty.current,null);
    const commitment={action:'commit_cost',requestId:randomUUID(),trade:'Electrical',description:'Synthetic trade work',
      amountCents:80000,sourceReference:'PO-SYN-1',occurredOn:today};
    const obligation=expectStatus(await call(owner,'POST',cost,commitment),201).record;
    const unknown=expectStatus(await call(owner,'POST',foreign,{...commitment,requestId:randomUUID()}),201).record;
    const receipt={action:'record_actual',requestId:randomUUID(),commitmentId:obligation.id,amountCents:45050,sourceReference:'ACTUAL-SYN-1',occurredOn:today};
    expectStatus(await call(owner,'POST',cost,receipt),201);
    const draft=expectStatus(await call(owner,'GET',worksheet),200);
    assert.equal(draft.status,'review_required');
    assert.equal(draft.current,null);
    assert.equal(draft.source.estimateVersion,estimate.version);
    assert.equal(draft.source.commitments[0].minimumRemainingCents,34950);
    assert.equal(draft.source.commitments[0].receipts[0].reference,'ACTUAL-SYN-1');
    const review={requestId:randomUUID(),sourceSha256:draft.source.sha256,previousReviewId:null,
      confirmCompleteness:true,note:'Reviewed dated commitment and incurred reference; allowance captured separately.',uncommittedCents:18500,
      lines:[{commitmentId:obligation.id,expectedVersion:draft.source.commitments[0].version,remainingCents:39950,receiptsReviewed:true}]};
    expectStatus(await call(staff,'POST',worksheet,review),404);
    expectStatus(await call(owner,'POST',worksheet,{...review,lines:[]}),409);
    expectStatus(await call(owner,'POST',worksheet,{...review,lines:[{...review.lines[0],commitmentId:unknown.id}]}),409);
    expectStatus(await call(owner,'POST',worksheet,{...review,lines:[{...review.lines[0],remainingCents:34949}]}),409);
    expectStatus(await call(owner,'POST',worksheet,{...review,lines:[{...review.lines[0],remainingCents:39950.5}]}),400);
    expectStatus(await call(owner,'POST',worksheet,{...review,confirmCompleteness:false}),400);
    const result=expectStatus(await call(owner,'POST',worksheet,review),201).review;
    assert.equal(result.forecast.actualCents,45050);
    assert.equal(result.forecast.remainingTradeCents,39950);
    assert.equal(result.forecast.costToCompleteCents,58450);
    assert.equal(result.forecast.projectedFinalCents,103500);
    assert.equal(result.forecast.varianceCents,-3500);
    assert.equal(expectStatus(await call(owner,'POST',worksheet,review),200).review.id,result.id);
    assert.equal(expectStatus(await call(owner,'GET',worksheet),200).current.id,result.id);
    expectStatus(await call(owner,'POST',cost,{...receipt,requestId:randomUUID(),sourceReference:'ACTUAL-SYN-2',amountCents:500}),201);
    const stale=expectStatus(await call(owner,'GET',worksheet),200);
    assert.equal(stale.current,null);
    assert.equal(stale.history[0].id,result.id);
    assert.equal(stale.history[0].forecast.projectedFinalCents,103500);
    expectStatus(await call(owner,'POST',worksheet,{...review,requestId:randomUUID(),previousReviewId:result.id}),409);
    const next=expectStatus(await call(owner,'POST',worksheet,{...review,requestId:randomUUID(),sourceSha256:stale.source.sha256,
      previousReviewId:result.id,lines:[{...review.lines[0],remainingCents:39450}]}),201).review;
    assert.equal(next.previousReviewId,result.id);
    assert.equal(next.forecast.actualCents,45550);
    const close=worksheet+'/close';
    const reason='Actual work closed with recorded costs below the approved budget.';
    expectStatus(await call(owner,'POST',close,{requestId:randomUUID(),sourceSha256:next.sourceSha256,worksheetId:next.id,
      previousCloseId:null,reason,confirmClosed:true}),409);
    const topUp=expectStatus(await call(owner,'POST',cost,{...receipt,requestId:randomUUID(),sourceReference:'ACTUAL-SYN-FINAL',amountCents:34450}),201).record;
    const unpaid=expectStatus(await call(owner,'GET',worksheet),200);
    const zero={...review,requestId:randomUUID(),sourceSha256:unpaid.source.sha256,previousReviewId:next.id,uncommittedCents:0,
      lines:[{...review.lines[0],remainingCents:0}]};
    const reviewedZero=expectStatus(await call(owner,'POST',worksheet,zero),201).review;
    const command={requestId:randomUUID(),sourceSha256:unpaid.source.sha256,worksheetId:reviewedZero.id,previousCloseId:null,reason,confirmClosed:true};
    expectStatus(await call(staff,'POST',close,command),404);
    expectStatus(await call(other,'POST',close,command),404);
    expectStatus(await call(owner,'POST',foreign+'/cost-to-complete/close',command),409);
    expectStatus(await call(owner,'POST',close,{...command,sourceSha256:'f'.repeat(64)}),409);
    const closed=await Promise.all([call(owner,'POST',close,command),call(owner,'POST',close,command)]);
    assert.deepEqual(closed.map(r=>r.statusCode).sort(),[200,201]);
    const final=closed[0].json().close;
    assert.equal(closed[1].json().close.id,final.id);
    assert.equal(final.actualCents,80000);assert.equal(final.budgetCents,100000);assert.equal(final.varianceCents,20000);
    assert.equal(final.paymentRecorded,false);assert.equal(final.invoiceVerified,false);
    assert.equal(final.estimateVersion,estimate.version);assert.equal(final.worksheetId,reviewedZero.id);
    // The create response does not serialize the internal row version.
    const [topUpFact]=await db.select({id:moduleWorkflowItems.id,version:moduleWorkflowItems.version}).from(moduleWorkflowItems)
      .where(and(eq(moduleWorkflowItems.tenantId,owner.currentTenantId),eq(moduleWorkflowItems.id,topUp.id)));
    assert.ok(topUpFact&&topUpFact.version>0);
    assert.ok(final.commitments[0].receipts.some((row:{id:string;version:number})=>row.id===topUpFact.id&&row.version===topUpFact.version));
    assert.equal(expectStatus(await call(owner,'GET',worksheet),200).currentClose.id,final.id);
    expectStatus(await call(owner,'POST',cost,{...receipt,requestId:randomUUID(),sourceReference:'POST-CLOSE-ACTUAL',amountCents:1500}),201);
    const revised=expectStatus(await call(owner,'GET',worksheet),200);
    assert.equal(revised.currentClose,null);assert.equal(revised.closeHistory[0].actualCents,80000);
    expectStatus(await call(owner,'POST',close,{...command,requestId:randomUUID(),previousCloseId:final.id}),409);
    assert.equal(expectStatus(await call(owner,'POST',close,command),200).close.id,final.id);
    const review2=expectStatus(await call(owner,'POST',worksheet,{...zero,requestId:randomUUID(),
      sourceSha256:revised.source.sha256,previousReviewId:reviewedZero.id}),201).review;
    const sealed2=expectStatus(await call(owner,'POST',close,{...command,requestId:randomUUID(),sourceSha256:revised.source.sha256,
      worksheetId:review2.id,previousCloseId:final.id}),201).close;
    assert.equal(sealed2.actualCents,81500);assert.equal(sealed2.varianceCents,18500);
    assert.equal(sealed2.previousCloseId,final.id);assert.equal(sealed2.previousCloseSha256,final.sha256);
    const beforeCommitment=new Date(Date.now()-86_400_000).toISOString().slice(0,10);
    expectStatus(await call(owner,'POST',cost,{...receipt,requestId:randomUUID(),sourceReference:'ACTUAL-BAD-DATE',occurredOn:beforeCommitment}),201);
    const invalid=expectStatus(await call(owner,'GET',worksheet),200);
    assert.equal(invalid.status,'source_incomplete');
    assert.equal(invalid.current,null);
    assert.ok(invalid.source.findings.some((finding:string)=>finding.includes('out-of-order date')));
    assert.equal(invalid.history[0].id,review2.id);
    assert.equal(invalid.currentClose,null);assert.equal(invalid.closeHistory[0].id,sealed2.id);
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
