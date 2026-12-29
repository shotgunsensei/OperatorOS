import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed cost ledger uses only written change approvals and exactly accounts committed versus incurred cents',async()=>{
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
    expectStatus(await call(other,'GET',cost),404);
    expectStatus(await call(staff,'GET',cost),404);
    expectStatus(await call(owner,'GET','/projects/'+sibling.id+'/estimates/'+estimate.id+'/cost-controls'),404);
    const bidPath=cost+'/bid-reviews';
    const review={requestId:randomUUID(),estimateVersion:estimate.version,trade:'Electrical',
      note:'Compared included scope and cleanup exclusions.',confirmedReceived:true,bids:[
        {reference:'QUOTE-11',amountCents:30025,scope:'Panel installation',exclusions:'Cleanup'},
        {reference:'QUOTE-12',amountCents:29000,scope:'Panel installation',exclusions:'Disposal'},
      ]};
    expectStatus(await call(staff,'GET',bidPath),404);
    expectStatus(await call(staff,'POST',bidPath,review),404);
    expectStatus(await call(other,'GET',bidPath),404);
    expectStatus(await call(owner,'POST',bidPath,{...review,estimateVersion:estimate.version+1}),409);
    const bidResponses=await Promise.all([call(owner,'POST',bidPath,review),call(owner,'POST',bidPath,review)]);
    assert.deepEqual(bidResponses.map(r=>r.statusCode).sort(),[200,201]);
    assert.deepEqual(bidResponses[0].json().review,bidResponses[1].json().review);
    expectStatus(await call(owner,'POST',bidPath,{...review,note:'Different review detail.'}),409);
    const bidList=expectStatus(await call(owner,'GET',bidPath),200);
    assert.equal(bidList.reviews.length,1);
    assert.deepEqual(bidList.reviews[0].bids.map((bid:{spreadCents:number})=>bid.spreadCents),[1025,0]);
    assert.deepEqual(expectStatus(await call(owner,'GET',foreign+'/bid-reviews'),200).reviews,[]);
    assert.equal(expectStatus(await call(owner,'GET',cost),200).committedCents,0);
    async function seedPlan(estimateId:string,title:string,status:string,delta:string){
      const data={estimateId,scope:'Synthetic scope variation',costDeltaCents:delta,scheduleDeltaDays:'2',reason:'Synthetic scope change'};
      const response=await add('change_order_plan',title,data);
      if(response.statusCode===201){
        const draft=response.json();
        return status==='draft'?draft:expectStatus(await call(owner,'PATCH','/industry-operations/'+draft.id,
          {expectedVersion:draft.version,status}),200);
      }
      // The independent Permit draft has not mounted the central kind; the joined signed run must use the real native create above.
      expectStatus(response,400);
      assert.match(response.body,/correct record type and starting stage/);
      const [row]=await db.insert(moduleWorkflowItems).values({
        tenantId:owner.currentTenantId,createdByUserId:owner.id,moduleSlug:'permit-warranty',itemType:'industry_v1:change_order_plan',
        title,status,data,
      }).returning();
      return row;
    }
    const ready=await seedPlan(estimate.id,'Ready, not yet approved','ready_for_review','12550');
    const unsent=await seedPlan(estimate.id,'Internal unfinished proposal','draft','99999');
    const elsewhere=await seedPlan(alternate.id,'Unrelated ready proposal','ready_for_review','4500');
    const baseline=expectStatus(await call(owner,'GET',cost),200);
    assert.equal(baseline.budgetCents,100000);
    assert.equal(baseline.approvals.length,0);
    assert.equal(baseline.unapprovedPlans.length,1);
    const comparison=(id:string)=>(cost+'/changes/'+id+'/comparison');
    expectStatus(await call(staff,'GET',comparison(ready.id)),404);
    expectStatus(await call(other,'GET',comparison(ready.id)),404);
    expectStatus(await call(owner,'GET',comparison(elsewhere.id)),404);
    expectStatus(await call(owner,'GET',comparison(unsent.id)),409);
    const reviewed=expectStatus(await call(owner,'GET',comparison(ready.id)),200).comparison;
    assert.equal(reviewed.estimate.id,estimate.id);
    assert.equal(reviewed.estimate.version,estimate.version);
    assert.equal(reviewed.estimate.recordedAcceptanceReference,'BASE-CUSTOMER-1');
    assert.equal(reviewed.beforeAuthorizedCents,100000);
    assert.equal(reviewed.projectedAuthorizedCents,112550);
    assert.equal(reviewed.beforeRecordedDays,null);
    assert.equal(reviewed.proposal.scheduleDeltaDays,2);
    const discount=await seedPlan(estimate.id,'Credit approved separately','ready_for_review','-505');
    const stale=expectStatus(await call(owner,'GET',comparison(discount.id)),200).comparison;
    assert.equal(stale.projectedAuthorizedCents,99495);
    const approval={action:'approve_change',requestId:randomUUID(),planId:ready.id,expectedPlanVersion:ready.version,
      approvedBy:'Synthetic reviewer',approvalReference:'WRITTEN-CHANGE-1',occurredOn:today,expectedComparisonSha256:reviewed.sha256};
    expectStatus(await call(staff,'POST',cost,approval),404);
    expectStatus(await call(owner,'POST',cost,{...approval,planId:elsewhere.id}),404);
    expectStatus(await call(owner,'POST',cost,{...approval,planId:unsent.id}),409);
    expectStatus(await call(owner,'POST',cost,{...approval,expectedPlanVersion:ready.version+1}),409);
    const approves=await Promise.all([call(owner,'POST',cost,approval),call(owner,'POST',cost,approval)]);
    assert.deepEqual(approves.map(r=>r.statusCode).sort(),[200,201],approves.map(r=>r.body).join(' / '));
    const approved=approves[0].json().record;
    assert.equal(approved.data.costDeltaCents,12550);
    assert.equal(approved.data.scheduleDeltaDays,2);
    assert.equal(approved.data.approvalReference,'WRITTEN-CHANGE-1');
    assert.equal(approved.data.beforeAuthorizedCents,100000);
    assert.equal(approved.data.afterAuthorizedCents,112550);
    assert.equal(approved.data.comparisonSha256,reviewed.sha256);
    assert.equal(JSON.parse(approved.data.reviewedComparison).estimate.id,estimate.id);
    const begin=new Date(Date.now()+48*3600000);
    begin.setUTCHours(10,0,0,0);
    const finish=new Date(+begin+3600000).toISOString(),starts=begin.toISOString();
    const day=starts.slice(0,10);
    const crew=await add('crew_milestone','Exact schedule target',{projectId:project.id,crew:'Electrical',workArea:'Synthetic zone',
      start:day,due:new Date(+begin+3*86400000).toISOString().slice(0,10),completed:'',blocker:'',completionNote:'',proofRef:''});
    const planned=expectStatus(crew,201);
    const crewPath='/projects/'+project.id+'/crew-dispatch';
    const visit=expectStatus(await call(owner,'POST',crewPath,{requestId:randomUUID(),milestoneId:planned.id,assigneeId:staff.id,
      startsAt:starts,endsAt:finish,assignmentNote:'Synthetic schedule only.'}),201).appointment;
    const qs=(version:number)=>'?approvalVersion='+approved.version+'&appointmentId='+visit.id+'&appointmentVersion='+version;
    const impactPath=cost+'/approvals/'+approved.id+'/crew-impact';
    expectStatus(await call(staff,'GET',impactPath+qs(visit.version)),404);
    expectStatus(await call(other,'GET',impactPath+qs(visit.version)),404);
    expectStatus(await call(owner,'GET',foreign+'/approvals/'+approved.id+'/crew-impact'+qs(visit.version)),404);
    expectStatus(await call(owner,'GET',impactPath+qs(visit.version+1)),409);
    const impact=expectStatus(await call(owner,'GET',impactPath+qs(visit.version)),200);
    assert.equal(impact.original.startsAt,starts);
    assert.equal(impact.proposed.startsAt,new Date(+begin+2*86400000).toISOString());
    assert.equal(impact.windowStatus,'no_recorded_overlap');
    assert.equal(impact.authorityAppointmentVerified,false);
    assert.equal(impact.dispatched,false);assert.equal(impact.canApply,true);
    const otherDay=impact.proposed.startsAt.slice(0,10);
    const pm=expectStatus(await add('crew_milestone','Other job milestone',{projectId:sibling.id,crew:'Electrical',workArea:'Synthetic zone',
      start:otherDay,due:otherDay,completed:'',blocker:'',completionNote:'',proofRef:''}),201);
    const adjacent=expectStatus(await call(owner,'POST','/projects/'+sibling.id+'/crew-dispatch',{requestId:randomUUID(),milestoneId:pm.id,
      assigneeId:staff.id,startsAt:impact.proposed.endsAt,endsAt:new Date(Date.parse(impact.proposed.endsAt)+3600000).toISOString(),assignmentNote:''}),201).appointment;
    assert.equal(expectStatus(await call(owner,'GET',impactPath+qs(visit.version)),200).windowStatus,'no_recorded_overlap');
    const pm2=expectStatus(await add('crew_milestone','Conflict milestone',{projectId:sibling.id,crew:'Electrical',workArea:'Synthetic zone',
      start:otherDay,due:otherDay,completed:'',blocker:'',completionNote:'',proofRef:''}),201);
    const overlap=expectStatus(await call(owner,'POST','/projects/'+sibling.id+'/crew-dispatch',{requestId:randomUUID(),milestoneId:pm2.id,
      assigneeId:staff.id,startsAt:impact.proposed.startsAt,endsAt:impact.proposed.endsAt,assignmentNote:''}),201).appointment;
    const blocked=expectStatus(await call(owner,'GET',impactPath+qs(visit.version)),200);
    assert.equal(blocked.windowStatus,'recorded_overlap');assert.deepEqual(blocked.overlaps.map((row:{id:string})=>row.id),[overlap.id]);
    assert.ok(!blocked.overlaps.some((row:{id:string})=>row.id===adjacent.id||row.id===visit.id));
    assert.deepEqual(expectStatus(await call(owner,'GET',crewPath),200).appointments[0],visit);
    const turnoverPath=cost+'/approvals/'+approved.id+'/turnover-target';
    expectStatus(await call(staff,'GET',turnoverPath),404);
    expectStatus(await call(other,'GET',turnoverPath),404);
    expectStatus(await call(owner,'GET',foreign+'/approvals/'+approved.id+'/turnover-target'),404);
    const target=expectStatus(await call(owner,'GET',turnoverPath),200).review;
    assert.equal(target.project.targetDate,'2026-12-23');assert.equal(target.newTargetDate,'2026-12-25');
    assert.equal(target.approval.costDeltaCents,12550);assert.equal(target.approval.afterAuthorizedCents,112550);
    const command={requestId:randomUUID(),expectedSha256:target.sha256,reason:'Approved scope requires two additional internal days',confirmApply:true};
    expectStatus(await call(staff,'POST',turnoverPath,command),404);
    const changed=expectStatus(await call(owner,'PATCH','/industry-operations/'+project.id,{expectedVersion:project.version,data:{targetDate:'2026-12-24'}}),200);
    expectStatus(await call(owner,'POST',turnoverPath,command),409);
    const fresh=expectStatus(await call(owner,'GET',turnoverPath),200).review;
    assert.equal(fresh.project.version,changed.version);assert.equal(fresh.newTargetDate,'2026-12-26');
    const exact={...command,expectedSha256:fresh.sha256};
    const applied=await Promise.all([call(owner,'POST',turnoverPath,exact),call(owner,'POST',turnoverPath,exact)]);
    assert.deepEqual(applied.map(r=>r.statusCode).sort(),[200,201]);
    const receipt=applied[0].json().receipt;assert.deepEqual(applied[1].json().receipt,receipt);
    assert.equal(receipt.facts.newTargetDate,'2026-12-26');assert.equal(receipt.projectVersionAfter,changed.version+1);
    const updated=expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((r:{id:string})=>r.id===project.id);
    assert.equal(updated.data.targetDate,'2026-12-26');assert.equal(updated.version,receipt.projectVersionAfter);
    expectStatus(await call(owner,'POST',turnoverPath,{...exact,requestId:randomUUID()}),409);
    assert.equal(expectStatus(await call(owner,'GET',cost),200).budgetCents,112550);
    assert.deepEqual(expectStatus(await call(owner,'GET',crewPath),200).appointments[0],visit);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+project.id,{expectedVersion:updated.version,data:{targetDate:'2026-12-27'}}),200);
    const retained=expectStatus(await call(owner,'GET',turnoverPath),200);
    assert.equal(retained.current.targetDate,'2026-12-27');assert.deepEqual(retained.receipt,receipt);assert.equal(retained.review,null);
    assert.deepEqual(expectStatus(await call(owner,'POST',turnoverPath,exact),200).receipt,receipt);
    const crewApply=impactPath+'/apply',shift={approvalVersion:approved.version,appointmentId:visit.id,appointmentVersion:visit.version,requestId:randomUUID(),expectedReviewSha256:impact.reviewSha256,reason:'Verified written approval applies to this exact internal crew slot.',confirmed:true};
    expectStatus(await call(staff,'POST',crewApply,shift),404);expectStatus(await call(owner,'POST',crewApply,shift),409);
    assert.equal(blocked.canApply,false);
    expectStatus(await call(owner,'PATCH','/projects/'+sibling.id+'/crew-dispatch/'+overlap.id,{action:'cancel',expectedVersion:overlap.version,reason:'Synthetic overlap cancelled'}),200);
    const freshShift=expectStatus(await call(owner,'GET',impactPath+qs(visit.version)),200);assert.equal(freshShift.canApply,true);
    const exactShift={...shift,expectedReviewSha256:freshShift.reviewSha256};
    const shiftRace=await Promise.all([call(owner,'POST',crewApply,exactShift),call(owner,'POST',crewApply,exactShift)]);assert.deepEqual(shiftRace.map(r=>r.statusCode).sort(),[200,201],shiftRace.map(r=>r.body).join(' / '));
    const shiftReceipt=shiftRace[0].json().receipt;assert.deepEqual(shiftRace[1].json().receipt,shiftReceipt);
    assert.equal(shiftReceipt.original.id,visit.id);assert.equal(shiftReceipt.costChanged,false);assert.deepEqual(shiftReceipt.proposedWindow,impact.proposed);
    const dispatchRows=expectStatus(await call(owner,'GET',crewPath),200).appointments;
    const original=dispatchRows.find((r:{id:string})=>r.id===visit.id),successor=dispatchRows.find((r:{id:string})=>r.id===shiftReceipt.successorId);
    assert.equal(original.status,'replaced');assert.equal(original.data.replacementId,successor.id);assert.equal(successor.status,'scheduled');assert.equal(successor.data.assigneeId,staff.id);
    assert.equal(successor.data.startsAt,impact.proposed.startsAt);assert.equal(successor.data.milestoneId,planned.id);
    assert.deepEqual(expectStatus(await call(owner,'GET',crewApply),200).receipt,shiftReceipt);
    expectStatus(await call(owner,'POST',crewApply,{...exactShift,requestId:randomUUID()}),409);
    assert.equal(expectStatus(await call(owner,'GET',cost),200).budgetCents,112550);


    const credit={...approval,requestId:randomUUID(),planId:discount.id,expectedPlanVersion:discount.version,approvalReference:'WRITTEN-CREDIT-2'};
    expectStatus(await call(owner,'POST',cost,{...credit,expectedComparisonSha256:stale.sha256}),409);
    const nextComparison=expectStatus(await call(owner,'GET',comparison(discount.id)),200).comparison;
    assert.equal(nextComparison.beforeAuthorizedCents,112550);
    assert.equal(nextComparison.projectedAuthorizedCents,112045);
    assert.equal(nextComparison.beforeRecordedDays,2);
    assert.equal(nextComparison.projectedRecordedDays,4);
    assert.equal(nextComparison.approvals[0].reference,'WRITTEN-CHANGE-1');
    const creditSaved=expectStatus(await call(owner,'POST',cost,{...credit,expectedComparisonSha256:nextComparison.sha256}),201).record;
    assert.equal(creditSaved.data.afterAuthorizedCents,112045);
    assert.equal(creditSaved.data.approvalReference,'WRITTEN-CREDIT-2');

    const commitment={action:'commit_cost',requestId:randomUUID(),trade:'Electrical',description:'Synthetic trade work',
      amountCents:80000,sourceReference:'PO-SYN-1',occurredOn:today};
    expectStatus(await call(owner,'POST',cost,{...commitment,amountCents:10.5}),400);
    const obligation=expectStatus(await call(owner,'POST',cost,commitment),201).record;
    expectStatus(await call(owner,'POST',cost,{...commitment,requestId:randomUUID(),sourceReference:'po-syn-1'}),409);
    const unknown=expectStatus(await call(owner,'POST',foreign,{...commitment,requestId:randomUUID()}),201).record;
    const groupPath=foreign+'/actual-cost-group';
    expectStatus(await call(staff,'GET',groupPath),404);expectStatus(await call(other,'GET',groupPath),404);
    const groupSource=await call(owner,'GET',groupPath);assert.equal(groupSource.headers['cache-control'],'private, no-store');
    const initialGroup=expectStatus(groupSource,200);
    const actualLines=[{requestId:randomUUID(),commitmentId:unknown.id,amountCents:90050,sourceReference:'GROUP-SOURCE-1',occurredOn:today},{requestId:randomUUID(),commitmentId:unknown.id,amountCents:2000,sourceReference:'GROUP-SOURCE-2',occurredOn:today}];
    const groupCommand={sourceSha256:initialGroup.sourceSha256,lines:actualLines};
    expectStatus(await call(staff,'POST',groupPath+'/review',groupCommand),404);
    expectStatus(await call(owner,'POST',groupPath+'/review',{...groupCommand,lines:[actualLines[0],{...actualLines[1],commitmentId:obligation.id}]}),404);
    expectStatus(await call(owner,'POST',groupPath+'/review',{...groupCommand,lines:[actualLines[0],{...actualLines[1],sourceReference:'group-source-1'}]}),409);
    const groupReviewed=expectStatus(await call(owner,'POST',groupPath+'/review',groupCommand),200).review;
    assert.equal(groupReviewed.projectedActualCents,92050);assert.equal(groupReviewed.projectedExposureCents,92050);assert.equal(groupReviewed.projectedBudgetLeftCents,7950);
    const individual=expectStatus(await call(owner,'POST',foreign,{action:'record_actual',requestId:randomUUID(),commitmentId:unknown.id,amountCents:1000,sourceReference:'GROUP-INTERVENING',occurredOn:today}),201).record;
    expectStatus(await call(owner,'POST',groupPath+'/apply',{...groupCommand,expectedSha256:groupReviewed.sha256,confirmedActualReferences:true}),409);
    assert.deepEqual(expectStatus(await call(owner,'GET',foreign),200).actual.map((r:any)=>r.id),[individual.id]);
    const latestGroup=expectStatus(await call(owner,'GET',groupPath),200);
    const reviewedCommand={...groupCommand,sourceSha256:latestGroup.sourceSha256};
    const updatedGroup=expectStatus(await call(owner,'POST',groupPath+'/review',reviewedCommand),200).review;
    assert.equal(updatedGroup.projectedActualCents,93050);assert.equal(updatedGroup.projectedExposureCents,93050);
    const groupApply={...reviewedCommand,expectedSha256:updatedGroup.sha256,confirmedActualReferences:true};
    const groupSaved=expectStatus(await call(owner,'POST',groupPath+'/apply',groupApply),201).records;
    assert.deepEqual(expectStatus(await call(owner,'POST',groupPath+'/apply',groupApply),200).records,groupSaved);
    expectStatus(await call(owner,'POST',groupPath+'/apply',{...groupApply,lines:[actualLines[0]]}),409);
    assert.equal(expectStatus(await call(owner,'GET',foreign),200).actualCents,93050);
    const incurred={action:'record_actual',requestId:randomUUID(),commitmentId:obligation.id,amountCents:90050,sourceReference:'INVOICE-SYN-1',occurredOn:today};
    expectStatus(await call(owner,'POST',cost,{...incurred,commitmentId:unknown.id}),404);
    const paid=expectStatus(await call(owner,'POST',cost,incurred),201).record;
    expectStatus(await call(owner,'POST',cost,incurred),200);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+paid.id,{title:'Rewrite cost evidence',expectedVersion:1}),404);
    const result=expectStatus(await call(owner,'GET',cost),200);
    assert.equal(result.baselineCents,100000);
    assert.equal(result.changeCents,12045);
    assert.equal(result.budgetCents,112045);
    assert.equal(result.committedCents,80000);
    assert.equal(result.actualCents,90050);
    assert.equal(result.exposureCents,90050);
    assert.equal(result.budgetLeftCents,21995);
    assert.equal(result.commitments[0].actualCents,90050);
    assert.equal(result.unapprovedPlans.length,0);
    const spare=expectStatus(await call(owner,'POST',cost,{...commitment,requestId:randomUUID(),amountCents:10000,sourceReference:'PO-SYN-2'}),201).record;
    const invoice=expectStatus(await call(owner,'POST',cost,{...incurred,requestId:randomUUID(),commitmentId:spare.id,
      amountCents:2000,sourceReference:'INVOICE-SYN-2'}),201).record;
    const beforeRelease=expectStatus(await call(owner,'GET',cost),200);
    assert.equal(beforeRelease.exposureCents,100050);
    const summaryId=beforeRelease.commitments.find((r:{id:string})=>r.id===spare.id).releaseSourceSha256;
    const release={action:'release_commitment',requestId:randomUUID(),commitmentId:spare.id,expectedCommitmentVersion:spare.version,
      sourceSha256:summaryId,sourceReference:'RELEASE-SYN-2',occurredOn:today,reason:'Remaining internal planned exposure was released.'};
    expectStatus(await call(staff,'POST',cost,release),404);
    expectStatus(await call(other,'POST',cost,release),404);
    expectStatus(await call(owner,'POST',cost,{...release,expectedCommitmentVersion:spare.version+1}),409);
    expectStatus(await call(owner,'POST',cost,{...release,sourceSha256:'f'.repeat(64)}),409);
    const releaseRace=await Promise.all([call(owner,'POST',cost,release),call(owner,'POST',cost,release)]);
    assert.deepEqual(releaseRace.map(r=>r.statusCode).sort(),[200,201]);
    const releaseReceipt=releaseRace[0].json().record;
    assert.equal(releaseReceipt.data.releasedCents,8000);
    assert.equal(releaseReceipt.data.actualCentsAtReview,2000);
    assert.deepEqual(releaseRace[1].json().record,releaseReceipt);
    const afterward=expectStatus(await call(owner,'GET',cost),200);
    assert.equal(afterward.committedCents,80000);
    assert.equal(afterward.exposureCents,92050);
    const spareCurrent=afterward.commitments.find((r:{id:string})=>r.id===spare.id);
    assert.deepEqual(spareCurrent.data,spare.data);
    assert.equal(spareCurrent.release.id,releaseReceipt.id);
    const forecast=expectStatus(await call(owner,'GET',cost+'/cost-to-complete'),200).source;
    assert.equal(forecast.commitments.find((r:{id:string})=>r.id===spare.id).minimumRemainingCents,0);
    assert.ok(afterward.actual.some((r:{id:string})=>r.id===invoice.id));
    expectStatus(await call(owner,'POST',cost,{...incurred,requestId:randomUUID(),commitmentId:spare.id,
      amountCents:100,sourceReference:'LATE-SYN-1'}),201);
    const late=expectStatus(await call(owner,'GET',cost),200);
    assert.equal(late.exposureCents,92150);
    assert.equal(late.commitments.find((r:{id:string})=>r.id===spare.id).release.id,releaseReceipt.id);
    const freshBids=expectStatus(await call(owner,'GET',bidPath),200);
    const written={action:'commit_reviewed_bid',requestId:randomUUID(),reviewId:bidList.reviews[0].id,quoteReference:'QUOTE-11',
      sourceSha256:freshBids.commitmentSource.sha256,sourceReference:'WRITTEN-QUOTE-COMMIT-1',occurredOn:today,reason:'Checked exact written scope and approval.',confirmWritten:true};
    expectStatus(await call(owner,'POST',cost,{...written,sourceSha256:bidList.commitmentSource.sha256}),409);
    expectStatus(await call(staff,'POST',cost,written),404);
    expectStatus(await call(owner,'POST',foreign,written),404);
    expectStatus(await call(owner,'POST',cost,{...written,quoteReference:'NO-QUOTE'}),409);
    const committedRace=await Promise.all([call(owner,'POST',cost,written),call(owner,'POST',cost,written)]);
    assert.deepEqual(committedRace.map(r=>r.statusCode).sort(),[200,201],committedRace.map(r=>r.body).join(' / '));
    const bidCommit=committedRace[0].json().record;assert.deepEqual(committedRace[1].json().record,bidCommit);
    assert.equal(bidCommit.data.amountCents,30025);assert.equal(bidCommit.data.description,'Panel installation');
    assert.equal(bidCommit.data.bidQuoteReference,'QUOTE-11');
    const historical=JSON.parse(bidCommit.data.bidComparison);
    assert.equal(historical.exposureBeforeCents,92150);assert.equal(historical.exposureAfterCents,122175);assert.equal(historical.budgetLeftAfterCents,-10130);
    const afterBid=expectStatus(await call(owner,'GET',bidPath),200);
    assert.equal(afterBid.reviews[0].commitmentId,bidCommit.id);assert.equal(afterBid.reviews[0].canCommit,false);
    expectStatus(await call(owner,'POST',cost,{...written,requestId:randomUUID(),sourceReference:'DUPLICATE-REVIEW',sourceSha256:afterBid.commitmentSource.sha256}),409);
    assert.equal(expectStatus(await call(owner,'GET',cost),200).exposureCents,122175);
    const bidActual=expectStatus(await call(owner,'POST',cost,{...incurred,requestId:randomUUID(),commitmentId:bidCommit.id,amountCents:1000,sourceReference:'ACTUAL-BID-1'}),201).record;
    assert.equal(bidActual.data.commitmentId,bidCommit.id);
    assert.equal(expectStatus(await call(owner,'GET',cost+'/cost-to-complete'),200).source.commitments.find((r:{id:string})=>r.id===bidCommit.id).minimumRemainingCents,29025);
    const records=expectStatus(await call(owner,'GET','/industry-operations'),200).records as Array<{id:string;status:string;version:number}>;
    assert.equal(records.find(x=>x.id===estimate.id)?.version,estimate.version);
    assert.equal(records.find(x=>x.id===estimate.id)?.status,'accepted');
    assert.ok(!records.some(x=>[approved.id,obligation.id,paid.id].includes(x.id)));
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
