import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed named warranty service preserves arrival, repair and acknowledgment evidence when reopened',async()=>{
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
    const reviewerAccount=await createTestUser();actors.push(reviewerAccount);
    const reviewer={...reviewerAccount,currentTenantId:owner.currentTenantId};
    const staffAccount=await createTestUser();actors.push(staffAccount);
    const staff={...staffAccount,currentTenantId:owner.currentTenantId};
    const unrelatedAccount=await createTestUser();actors.push(unrelatedAccount);
    const unassigned={...unrelatedAccount,currentTenantId:owner.currentTenantId};
    memberships.push({tenantId:owner.currentTenantId,userId:staff.id},{tenantId:owner.currentTenantId,userId:unassigned.id},{tenantId:owner.currentTenantId,userId:reviewer.id});
    fixtureModule=await createTestModule('permit-warranty');
    await db.insert(tenantModules).values([owner,other].map(u=>({
      tenantId:u.currentTenantId,moduleId:fixtureModule!.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUsers).values(memberships.map(m=>({...m,role:'member' as const})));
    await db.insert(tenantUserModuleAccess).values(memberships.map(m=>({...m,moduleId:fixtureModule!.id,accessLevel:m.userId===reviewer.id?'manager' as const:'user' as const})));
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
    const today=new Date().toISOString().slice(0,10),h=3600_000;
    const offset=(ms:number)=>new Date(Date.now()+ms).toISOString();
    const target=offset(7*24*h).slice(0,10);
    const project=(title:string)=>add('project',title,{site:'Synthetic site',owner:'Synthetic contact',targetDate:target});
    const job=expectStatus(await project('Synthetic service job'),201);
    const neighbor=expectStatus(await project('Second service job'),201);
    const claim=(projectId:string,title:string)=>add('warranty',title,{projectId,reported:today,due:target,
      contact:'Synthetic customer is not exposed to the service API',note:'Private generic claim note',resolution:''});
    const original=expectStatus(await claim(job.id,'Synthetic warranty issue'),201);
    const separate=expectStatus(await claim(neighbor.id,'Other warranty issue'),201);
    const path=(p:string,c:string)=>'/projects/'+p+'/warranty/'+c+'/service-dispatch';
    const scope=path(job.id,original.id),outside=path(neighbor.id,separate.id);
    const crewPath='/projects/'+neighbor.id+'/crew-dispatch';
    const milestone=async(title:string)=>expectStatus(await add('crew_milestone',title,{projectId:neighbor.id,crew:'Fixture team',
      workArea:'Synthetic work area',start:today,due:target,blocker:'',completed:'',completionNote:'',proofRef:''}),201);
    const cancelCrew=(row:{id:string;version:number})=>call(owner,'PATCH',crewPath+'/'+row.id,{
      action:'cancel',expectedVersion:row.version,reason:'Synthetic schedule opened for warranty work.'});
    {
      const crossClaim=expectStatus(await claim(job.id,'Cross-calendar callback'),201),cross=path(job.id,crossClaim.id);
      const crewMilestone=await milestone('Crew first cross-calendar appointment');
      const start=offset(5*24*h),end=new Date(Date.parse(start)+h).toISOString();
      const timing={assigneeId:staff.id,startsAt:start,endsAt:end};
      const work={requestId:randomUUID(),milestoneId:crewMilestone.id,...timing,assignmentNote:''};
      const crew=expectStatus(await call(owner,'POST',crewPath,work),201).appointment;
      const warranty={requestId:randomUUID(),...timing,workNote:'Synthetic callback.'};
      const conflict=expectStatus(await call(owner,'POST',cross,warranty),409);
      assert.match(conflict.error,/scheduled crew assignment/);
      assert.deepEqual(expectStatus(await call(owner,'GET',cross),200).visits,[]);
      expectStatus(await cancelCrew(crew),200);
      const service=expectStatus(await call(owner,'POST',cross,warranty),201).visit;
      const second=await milestone('Warranty first cross-calendar appointment');
      const blockedCrew=expectStatus(await call(owner,'POST',crewPath,{...work,requestId:randomUUID(),milestoneId:second.id}),409);
      assert.match(blockedCrew.error,/warranty visit/);
      // Half-open exact adjacent windows remain possible.
      const adjacent=expectStatus(await call(owner,'POST',crewPath,{...work,requestId:randomUUID(),milestoneId:second.id,
        startsAt:end,endsAt:new Date(Date.parse(end)+h).toISOString()}),201).appointment;
      assert.equal(service.data.endsAt,adjacent.data.startsAt);
      expectStatus(await cancelCrew(adjacent),200);
      // Cross-module writes use the same tenant lock: only one winner.
      const racingClaim=expectStatus(await claim(job.id,'Competing warranty callback'),201),racingPath=path(job.id,racingClaim.id);
      const raceMilestone=await milestone('Competing crew appointment');
      const start2=offset(6*24*h),end2=new Date(Date.parse(start2)+h).toISOString();
      const [crewRace,warrantyRace]=await Promise.all([
        call(owner,'POST',crewPath,{...work,requestId:randomUUID(),milestoneId:raceMilestone.id,startsAt:start2,endsAt:end2}),
        call(owner,'POST',racingPath,{...warranty,requestId:randomUUID(),startsAt:start2,endsAt:end2})
      ]);
      assert.deepEqual([crewRace.statusCode,warrantyRace.statusCode].sort(),[201,409]);
      const visits=expectStatus(await call(owner,'GET',racingPath),200).visits;
      assert.equal(visits.length,warrantyRace.statusCode===201?1:0);
      assert.equal(expectStatus(await call(owner,'GET',crewPath),200).appointments.filter((v:{data:{milestoneId:string}})=>
        v.data.milestoneId===raceMilestone.id).length,crewRace.statusCode===201?1:0);
      // Retrying an already recorded exact request never changes its visit.
      assert.equal(expectStatus(await call(owner,'POST',cross,warranty),200).visit.id,service.id);
    }

    {
      const replacementClaim=expectStatus(await claim(job.id,'Synthetic unstarted visit'),201);
      const p=path(job.id,replacementClaim.id);
      const d={requestId:randomUUID(),assigneeId:staff.id,startsAt:offset(24*10*h),endsAt:offset((24*10+1)*h),workNote:'Synthetic replacement rehearsal.'};
      const old=expectStatus(await call(owner,'POST',p,d),201).visit;
      const cmd={...d,assigneeId:unassigned.id,requestId:randomUUID(),expectedVersion:old.version,expectedAssigneeId:staff.id,
        expectedClaimVersion:replacementClaim.version,reason:'Technician unexpectedly unavailable.'};
      const replace=p+'/'+old.id+'/replace-unstarted';
      expectStatus(await call(staff,'POST',replace,cmd),403);
      expectStatus(await call(other,'POST',replace,cmd),404);
      expectStatus(await call(owner,'POST',replace,{...cmd,expectedVersion:old.version+1}),409);
      expectStatus(await call(owner,'POST',replace,{...cmd,expectedClaimVersion:replacementClaim.version+1}),409);
      expectStatus(await call(owner,'POST',replace,{...cmd,assigneeId:staff.id}),409);
      const writes=await Promise.all([call(owner,'POST',replace,cmd),call(owner,'POST',replace,cmd)]);
      assert.deepEqual(writes.map(r=>r.statusCode).sort(),[200,201]);
      const next=writes[0].json().visit;
      assert.equal(next.id,writes[1].json().visit.id);
      const [newest,preserved]=expectStatus(await call(owner,'GET',p),200).visits;
      assert.equal(newest.id,next.id);assert.equal(newest.data.assigneeId,unassigned.id);
      assert.equal(preserved.id,old.id);assert.equal(preserved.data.startsAt,d.startsAt);
      assert.equal(preserved.data.assigneeId,staff.id);assert.equal(preserved.data.handbackBy,undefined);
      assert.equal(preserved.data.supersessionKind,'manager_replaced_unstarted');
      expectStatus(await call(staff,'PATCH',p+'/'+old.id,{action:'arrive',expectedVersion:old.version}),409);
      assert.equal(expectStatus(await call(unassigned,'GET',p),200).visits[0].canArrive,true);
      const stillOpen=expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((r:{id:string})=>r.id===replacementClaim.id);
      assert.equal(stillOpen.version,replacementClaim.version);assert.equal(stillOpen.status,replacementClaim.status);
      const raceClaim=expectStatus(await claim(neighbor.id,'Synthetic arrival race'),201);
      const raceRoute=path(neighbor.id,raceClaim.id);
      const raceOriginal=expectStatus(await call(owner,'POST',raceRoute,{...d,requestId:randomUUID(),
        assigneeId:reviewer.id,startsAt:offset(h),endsAt:offset(2*h)}),201).visit;
      const raceCommand={...cmd,requestId:randomUUID(),expectedVersion:raceOriginal.version,expectedAssigneeId:reviewer.id,
        expectedClaimVersion:raceClaim.version,startsAt:offset(24*11*h),endsAt:offset((24*11+1)*h)};
      const [replacementRace,arrivalRace]=await Promise.all([
        call(owner,'POST',raceRoute+'/'+raceOriginal.id+'/replace-unstarted',raceCommand),
        call(reviewer,'PATCH',raceRoute+'/'+raceOriginal.id,{action:'arrive',expectedVersion:raceOriginal.version})
      ]);
      const raceVisits=expectStatus(await call(owner,'GET',raceRoute),200).visits;
      if(replacementRace.statusCode===201){
        expectStatus(arrivalRace,409);assert.equal(raceVisits.length,2);
        const archived=raceVisits.find((v:{id:string})=>v.id===raceOriginal.id);
        assert.equal(archived.data.arrivedAt,undefined);
        assert.equal(archived.data.supersessionKind,'manager_replaced_unstarted');
      }else{
        expectStatus(replacementRace,409);expectStatus(arrivalRace,200);assert.equal(raceVisits.length,1);
        assert.equal(raceVisits[0].status,'arrived');assert.equal(raceVisits[0].data.arrivedBy,reviewer.id);
      }
    }
    const data={requestId:randomUUID(),assigneeId:staff.id,startsAt:offset(-h),endsAt:offset(h),workNote:'Inspect the synthetic work area.'};
    expectStatus(await call(other,'GET',scope),404);
    expectStatus(await call(staff,'POST',scope,data),403);
    expectStatus(await call(owner,'POST',path(neighbor.id,original.id),data),404);
    expectStatus(await call(owner,'POST',scope,{...data,assigneeId:other.id}),409);
    expectStatus(await call(owner,'POST',scope,{...data,endsAt:data.startsAt}),409);
    const assigned=expectStatus(await call(owner,'POST',scope,data),201).visit;
    assert.deepEqual(expectStatus(await call(owner,'POST',scope,data),200).visit,assigned);
    expectStatus(await call(owner,'POST',outside,{...data,requestId:randomUUID()}),409);
    const list=await call(staff,'GET',scope);
    assert.equal(list.headers['cache-control'],'private, no-store');
    assert.equal(expectStatus(list,200).visits[0].canArrive,true);
    assert.doesNotMatch(list.body,/Synthetic customer|Private generic claim note/);
    assert.deepEqual(expectStatus(await call(unassigned,'GET',scope),200).visits,[]);
    const myService='/my-warranty-service';
    const mine=await call(staff,'GET',myService);assert.equal(mine.headers['cache-control'],'private, no-store');
    const exact=expectStatus(mine,200).work.find((w:any)=>w.visitId===assigned.id);assert.ok(exact);
    assert.equal(exact.claimId,original.id);assert.equal(exact.projectId,job.id);assert.equal(exact.canArrive,true);
    assert.doesNotMatch(mine.body,/Synthetic customer|Private generic claim note/);
    for(const actor of [owner,unassigned,other])assert.ok(!expectStatus(await call(actor,'GET',myService),200).work.some((w:any)=>w.visitId===assigned.id));
    const firstPath=scope+'/'+assigned.id;
    expectStatus(await call(unassigned,'PATCH',firstPath,{action:'arrive',expectedVersion:assigned.version}),404);
    expectStatus(await call(owner,'PATCH',firstPath,{action:'arrive',expectedVersion:assigned.version}),403);
    expectStatus(await call(owner,'PATCH',outside+'/'+assigned.id,{action:'arrive',expectedVersion:assigned.version}),404);
    expectStatus(await call(staff,'PATCH',firstPath,{action:'submit_proof',expectedVersion:assigned.version,
      repairSummary:'Synthetic repaired bracket',proofReference:'TOO-EARLY'}),409);
    const ackDispatch={action:'acknowledge_dispatch',expectedVersion:assigned.version};
    expectStatus(await call(unassigned,'PATCH',firstPath,ackDispatch),404);expectStatus(await call(owner,'PATCH',firstPath,ackDispatch),403);expectStatus(await call(other,'PATCH',firstPath,ackDispatch),404);
    const dispatchAcknowledged=expectStatus(await call(staff,'PATCH',firstPath,ackDispatch),200).visit;
    assert.equal(dispatchAcknowledged.status,'assigned');assert.equal(dispatchAcknowledged.version,assigned.version+1);assert.equal(dispatchAcknowledged.data.dispatchAcknowledgedBy,staff.id);assert.ok(dispatchAcknowledged.data.dispatchAcknowledgedAt);assert.equal(dispatchAcknowledged.data.arrivedAt,undefined);
    assert.equal(dispatchAcknowledged.data.workNote,assigned.data.workNote);assert.equal(dispatchAcknowledged.canAcknowledgeDispatch,false);
    assert.deepEqual(expectStatus(await call(staff,'PATCH',firstPath,ackDispatch),200).visit,dispatchAcknowledged);
    expectStatus(await call(staff,'PATCH',firstPath,{...ackDispatch,expectedVersion:dispatchAcknowledged.version}),409);
    const dispatchReadback=expectStatus(await call(owner,'GET',scope),200).visits[0];assert.equal(dispatchReadback.data.dispatchAcknowledgedBy,staff.id);assert.equal(dispatchReadback.data.dispatchAcknowledgedAt,dispatchAcknowledged.data.dispatchAcknowledgedAt);
    assert.equal(expectStatus(await call(staff,'GET',myService),200).work.find((w:any)=>w.visitId===assigned.id).canAcknowledgeDispatch,false);
    const arrived=expectStatus(await call(staff,'PATCH',firstPath,{action:'arrive',expectedVersion:dispatchAcknowledged.version}),200).visit;
    assert.equal(arrived.data.dispatchAcknowledgedAt,dispatchAcknowledged.data.dispatchAcknowledgedAt);
    assert.equal(arrived.data.arrivedBy,staff.id);
    assert.equal(expectStatus(await call(staff,'GET',myService),200).work.find((w:any)=>w.visitId===assigned.id).canSubmit,true);
    assert.match(arrived.data.arrivedAt,/^\d{4}-\d{2}-\d{2}T/);
    expectStatus(await call(staff,'PATCH',firstPath,{action:'hand_back',expectedVersion:arrived.version,
      reasonCode:'scheduled_window_missed',detail:'Do not replace a recorded arrival.'}),409);
    expectStatus(await call(staff,'PATCH',firstPath,{action:'arrive',expectedVersion:assigned.version}),409);
    const proof=expectStatus(await call(staff,'PATCH',firstPath,{action:'submit_proof',expectedVersion:arrived.version,
      repairSummary:'Synthetic repaired bracket',proofReference:'REPAIR-REFERENCE-1'}),200).visit;
    assert.equal(proof.data.proofSubmittedBy,staff.id);
    assert.equal(expectStatus(await call(staff,'GET',myService),200).work.find((w:any)=>w.visitId===assigned.id).status,'proof_submitted');
    assert.equal(proof.data.proofReference,'REPAIR-REFERENCE-1');
    const reviewWork='/warranty-review-work';
    const queue=expectStatus(await call(owner,'GET',reviewWork),200);
    const queued=queue.work.find((w:any)=>w.visitId===proof.id);
    assert.equal(queued.claimId,original.id);assert.equal(queued.visitVersion,proof.version);assert.equal(queued.status,'proof_submitted');
    assert.ok(!JSON.stringify(queued).includes('Synthetic customer'));
    expectStatus(await call(staff,'GET',reviewWork),404);
    assert.ok(!expectStatus(await call(other,'GET',reviewWork),200).work.some((w:any)=>w.visitId===proof.id));

    const accept={action:'accept',expectedVersion:proof.version,ackDate:String(proof.data.proofSubmittedAt).slice(0,10),ackReference:'RECORDED-ACK-1'};
    expectStatus(await call(staff,'PATCH',firstPath,accept),403);
    expectStatus(await call(owner,'PATCH',firstPath,{...accept,ackDate:'2000-01-01'}),409);
    const accepted=expectStatus(await call(owner,'PATCH',firstPath,accept),200).visit;
    assert.equal(accepted.data.acceptedBy,owner.id);
    assert.ok(!expectStatus(await call(owner,'GET',reviewWork),200).work.some((w:any)=>w.visitId===proof.id));
    assert.ok(!expectStatus(await call(staff,'GET',myService),200).work.some((w:any)=>w.visitId===assigned.id));
    assert.equal(accepted.data.ackReference,'RECORDED-ACK-1');
    expectStatus(await call(owner,'POST',scope,{...data,requestId:randomUUID()}),409);
    expectStatus(await call(staff,'PATCH',firstPath,{action:'submit_proof',expectedVersion:accepted.version,
      repairSummary:'Rewrite attempted',proofReference:'FORBIDDEN'}),409);
    const close=firstPath+'/resolve-callback';
    const command={requestId:randomUUID(),expectedClaimVersion:original.version,expectedVisitVersion:accepted.version};
    expectStatus(await call(staff,'POST',close,command),403);
    expectStatus(await call(other,'POST',close,command),404);
    expectStatus(await call(owner,'POST',outside+'/'+accepted.id+'/resolve-callback',command),404);
    expectStatus(await call(owner,'POST',close,{...command,expectedVisitVersion:proof.version}),409);
    const closeResponses=await Promise.all([call(owner,'POST',close,command),call(owner,'POST',close,command)]);
    assert.deepEqual(closeResponses.map(r=>r.statusCode).sort(),[200,201]);
    const resolution=closeResponses[0].json().receipt;
    assert.equal(resolution.id,closeResponses[1].json().receipt.id);
    assert.equal(resolution.visitId,accepted.id);
    const resolvedClaim=expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((r:{id:string})=>r.id===original.id);
    assert.equal(resolvedClaim.status,'resolved');assert.equal(resolvedClaim.version,original.version+1);
    assert.match(resolvedClaim.data.resolution,new RegExp(resolution.id));
    assert.doesNotMatch(resolvedClaim.data.resolution,/Private generic claim note|RECORDED-ACK-1/);
    const reopen={...data,requestId:randomUUID(),assigneeId:unassigned.id,startsAt:offset(24*h),endsAt:offset(25*h),
      reason:'A separate concern needs a follow-up.',expectedVersion:accepted.version};
    expectStatus(await call(staff,'POST',firstPath+'/reopen',reopen),403);
    expectStatus(await call(owner,'POST',firstPath+'/reopen',{...reopen,expectedVersion:proof.version}),409);
    const recurring={...reopen,expectedClaimVersion:resolvedClaim.version,reportReference:'ACTUAL-RECURRENCE-1',reportDate:accepted.data.ackDate};
    expectStatus(await call(owner,'POST',firstPath+'/reopen',reopen),409);
    expectStatus(await call(staff,'POST',firstPath+'/recur',recurring),403);
    expectStatus(await call(owner,'POST',firstPath+'/recur',{...recurring,expectedClaimVersion:resolvedClaim.version+1}),409);
    const reopeningMilestone=await milestone('Crew conflict with reopened warranty');
    const reopeningCrew=expectStatus(await call(owner,'POST',crewPath,{requestId:randomUUID(),milestoneId:reopeningMilestone.id,
      assigneeId:reopen.assigneeId,startsAt:reopen.startsAt,endsAt:reopen.endsAt,assignmentNote:''}),201).appointment;
    assert.match(expectStatus(await call(owner,'POST',firstPath+'/recur',recurring),409).error,/scheduled crew assignment/);
    const unchanged=expectStatus(await call(owner,'GET',scope),200).visits.find((row:{id:string})=>row.id===accepted.id);
    assert.equal(unchanged.status,'accepted');assert.equal(unchanged.version,accepted.version);
    expectStatus(await cancelCrew(reopeningCrew),200);
    const simultaneous=await Promise.all([call(owner,'POST',firstPath+'/recur',recurring),call(owner,'POST',firstPath+'/recur',recurring)]);
    assert.deepEqual(simultaneous.map(r=>r.statusCode).sort(),[200,201],simultaneous.map(r=>r.body).join(' / '));
    const followUp=simultaneous[0].json().visit;
    assert.deepEqual(simultaneous[1].json().visit,followUp);
    const reopenedClaim=expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((r:{id:string})=>r.id===original.id);
    assert.equal(reopenedClaim.status,'reported');assert.equal(reopenedClaim.version,resolvedClaim.version+1);
    assert.equal(followUp.data.priorResolutionReceiptId,resolution.id);assert.equal(followUp.data.recurrenceReference,recurring.reportReference);
    const historyPath=scope+'/private-history?expectedClaimVersion='+reopenedClaim.version;
    expectStatus(await call(staff,'GET',historyPath),404);
    expectStatus(await call(other,'GET',historyPath),404);
    expectStatus(await call(owner,'GET',scope+'/private-history?expectedClaimVersion='+resolvedClaim.version),409);
    const serviceHistory=expectStatus(await call(owner,'GET',historyPath),200);
    assert.equal(serviceHistory.visitCount,2);assert.equal(serviceHistory.closureCount,1);
    assert.equal(createHash('sha256').update(serviceHistory.content).digest('hex'),serviceHistory.sha256);
    const historyBody=JSON.parse(serviceHistory.content);
    assert.equal(historyBody.claimStatus,'reported');assert.equal(historyBody.visits[0].closure.id,resolution.id);
    assert.equal(historyBody.visits[0].repairReference,'REPAIR-REFERENCE-1');assert.equal(historyBody.visits[1].recurrenceReference,recurring.reportReference);
    for(const secret of ['commandDigest','requestId','Private generic claim note','Synthetic customer',staff.id,owner.id])assert.ok(!serviceHistory.content.includes(secret));

    expectStatus(await call(owner,'POST',close,{...command,requestId:randomUUID(),expectedClaimVersion:reopenedClaim.version}),409);
    assert.equal(followUp.data.reopensVisitId,accepted.id);
    assert.equal(followUp.data.assigneeId,unassigned.id);
    assert.equal(followUp.data.proofReference,undefined);
    const prior=expectStatus(await call(owner,'GET',scope),200).visits.find((r:{id:string})=>r.id===accepted.id);
    assert.equal(prior.status,'reopened');
    assert.equal(prior.data.successorId,followUp.id);
    assert.equal(prior.data.arrivedAt,accepted.data.arrivedAt);
    assert.equal(prior.data.proofReference,'REPAIR-REFERENCE-1');
    assert.equal(prior.data.ackReference,'RECORDED-ACK-1');
    assert.deepEqual(expectStatus(await call(staff,'GET',scope),200).visits.map((r:{id:string})=>r.id),[accepted.id]);
    assert.deepEqual(expectStatus(await call(unassigned,'GET',scope),200).visits.map((r:{id:string})=>r.id),[followUp.id]);
    expectStatus(await call(unassigned,'PATCH',scope+'/'+followUp.id,{action:'arrive',expectedVersion:1}),409);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+prior.id,{title:'Rewrite visit',expectedVersion:prior.version}),404);
    const followPath=scope+'/'+followUp.id;
    const handback={action:'hand_back',expectedVersion:followUp.version,reasonCode:'scheduled_window_missed',detail:'Synthetic scheduled visit did not happen.'};
    expectStatus(await call(unassigned,'PATCH',followPath,handback),409);
    const followRecord=and(eq(moduleWorkflowItems.tenantId,owner.currentTenantId),eq(moduleWorkflowItems.id,followUp.id));
    await db.update(moduleWorkflowItems).set({data:{...followUp.data,startsAt:'2000-01-01',endsAt:'2000-01-02'}}).where(followRecord);
    expectStatus(await call(unassigned,'PATCH',followPath,handback),409);
    const elapsed={...followUp.data,startsAt:offset(-3*h),endsAt:offset(-h)};
    await db.update(moduleWorkflowItems).set({data:{...elapsed,arrivedBy:unassigned.id}}).where(followRecord);
    expectStatus(await call(unassigned,'PATCH',followPath,handback),409);
    assert.equal(expectStatus(await call(unassigned,'GET',scope),200).visits.find((r:{id:string})=>r.id===followUp.id).canReportMissedWindow,false);
    await db.update(moduleWorkflowItems).set({data:elapsed}).where(followRecord);
    assert.equal(expectStatus(await call(unassigned,'GET',scope),200).visits.find((r:{id:string})=>r.id===followUp.id).canReportMissedWindow,true);
    expectStatus(await call(staff,'PATCH',followPath,handback),404);
    expectStatus(await call(owner,'PATCH',followPath,handback),403);
    expectStatus(await call(other,'PATCH',followPath,handback),404);
    expectStatus(await call(unassigned,'PATCH',followPath,{...handback,expectedVersion:followUp.version+1}),409);
    const handedBack=expectStatus(await call(unassigned,'PATCH',followPath,handback),200).visit;
    assert.equal(handedBack.status,'handed_back');
    assert.equal(handedBack.data.handbackBy,unassigned.id);
    assert.equal(handedBack.data.handbackFromState,'assigned');
    assert.equal(handedBack.data.handbackReasonCode,'scheduled_window_missed');
    assert.deepEqual(expectStatus(await call(unassigned,'PATCH',followPath,handback),200).visit,handedBack);
    expectStatus(await call(unassigned,'PATCH',followPath,{...handback,detail:'A changed reason cannot replace the recorded one.'}),409);
    expectStatus(await call(unassigned,'PATCH',followPath,{action:'arrive',expectedVersion:handedBack.version}),409);
    expectStatus(await call(owner,'PATCH',followPath,{...accept,expectedVersion:handedBack.version}),409);
    const handoff={...reopen,requestId:randomUUID(),reason:'Reviewed the exact handback and assigned a different qualified technician.',
      expectedVersion:handedBack.version,assigneeId:staff.id};
    const holdPath=followPath+'/handback-review';
    const hold={requestId:randomUUID(),action:'hold',expectedClaimVersion:reopenedClaim.version,expectedVisitVersion:handedBack.version,
      previousReviewId:null,reviewOn:String(handedBack.data.handbackAt).slice(0,10),reason:'Wait for an exact replacement component before dispatch.'};
    expectStatus(await call(unassigned,'POST',holdPath,hold),403);
    expectStatus(await call(other,'POST',holdPath,hold),404);
    expectStatus(await call(owner,'POST',holdPath,{...hold,expectedClaimVersion:reopenedClaim.version+1}),409);
    const reviewing=await Promise.all([call(owner,'POST',holdPath,hold),call(owner,'POST',holdPath,hold)]);
    assert.deepEqual(reviewing.map(r=>r.statusCode).sort(),[200,201]);
    const recorded=reviewing[0].json().review;
    assert.equal(recorded.id,reviewing[1].json().review.id);
    const held=expectStatus(await call(owner,'GET',scope),200).visits.find((r:{id:string})=>r.id===handedBack.id);
    assert.equal(held.canReopen,false);
    assert.equal(held.holdReview.id,recorded.id);
    assert.equal(held.version,handedBack.version);
    assert.equal(expectStatus(await call(unassigned,'GET',scope),200).visits[0].holdReview,null);
    expectStatus(await call(owner,'POST',followPath+'/reopen',handoff),409);
    const {reviewOn,...releaseFields}=hold;
    const release={...releaseFields,requestId:randomUUID(),action:'release',previousReviewId:recorded.id,reason:'The exact replacement component was confirmed.'};
    expectStatus(await call(owner,'POST',holdPath,{...release,previousReviewId:null}),409);
    expectStatus(await call(owner,'POST',holdPath,release),403);
    expectStatus(await call(owner,'POST',followPath+'/reopen',handoff),409);
    const reviewerHeld=expectStatus(await call(reviewer,'GET',scope),200).visits.find((r:{id:string})=>r.id===handedBack.id);
    assert.equal(reviewerHeld.canReleaseHold,true);
    assert.equal(held.canReleaseHold,false);
    assert.equal(reviewerHeld.canAmendHold,false);
    expectStatus(await call(reviewer,'POST',holdPath,{...hold,requestId:randomUUID(),previousReviewId:recorded.id,
      reason:'A second manager cannot take over this hold.'}),403);
    const releaseRace=await Promise.all([call(reviewer,'POST',holdPath,release),call(reviewer,'POST',holdPath,release)]);
    assert.deepEqual(releaseRace.map(r=>r.statusCode).sort(),[200,201]);
    const released=releaseRace[0].json().review;
    assert.equal(released.id,releaseRace[1].json().review.id);
    assert.equal(released.action,'release');
    const successor=expectStatus(await call(owner,'POST',followPath+'/reopen',handoff),201).visit;
    assert.equal(successor.data.reopensVisitId,handedBack.id);
    const history=expectStatus(await call(owner,'GET',scope),200).visits.find((r:{id:string})=>r.id===handedBack.id);
    assert.equal(history.data.handbackAt,handedBack.data.handbackAt);
    assert.equal(history.data.handbackDetail,handback.detail);
    assert.equal(history.data.successorId,successor.id);
    const current=expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((r:{id:string})=>r.id===original.id);
    assert.deepEqual(current,reopenedClaim);
    const dailyA=expectStatus(await claim(job.id,'Daily accepted repair A'),201),dailyB=expectStatus(await claim(neighbor.id,'Daily accepted repair B'),201);
    async function actualAccepted(p:string,c:any,worker:Actor,label:string){
     const endpoint=path(p,c.id);
     const visit=expectStatus(await call(owner,'POST',endpoint,{requestId:randomUUID(),assigneeId:worker.id,startsAt:offset(-10*60_000),endsAt:offset(15*60_000),workNote:'Actual synthetic service '+label}),201).visit;
     const arrived=expectStatus(await call(worker,'PATCH',endpoint+'/'+visit.id,{action:'arrive',expectedVersion:visit.version}),200).visit;
     const proof=expectStatus(await call(worker,'PATCH',endpoint+'/'+visit.id,{action:'submit_proof',expectedVersion:arrived.version,repairSummary:'Actual synthetic repair '+label,proofReference:'DAILY-PROOF-'+label}),200).visit;
     return expectStatus(await call(owner,'PATCH',endpoint+'/'+visit.id,{action:'accept',expectedVersion:proof.version,ackDate:String(proof.data.proofSubmittedAt).slice(0,10),ackReference:'DAILY-ACK-'+label}),200).visit;
    }
    const doneA=await actualAccepted(job.id,dailyA,staff,'A'),doneB=await actualAccepted(neighbor.id,dailyB,unassigned,'B');
    const dailyPath='/warranty-resolution-work',dailyCurrent=await call(owner,'GET',dailyPath);
    assert.equal(dailyCurrent.headers['cache-control'],'private, no-store');assert.doesNotMatch(dailyCurrent.body,/Private generic claim note|Synthetic customer/);
    const dailyWork=expectStatus(dailyCurrent,200).work;
    assert.ok(dailyWork.some((r:any)=>r.claimId===dailyA.id&&r.visitId===doneA.id));assert.ok(dailyWork.some((r:any)=>r.claimId===dailyB.id&&r.visitId===doneB.id));
    expectStatus(await call(staff,'GET',dailyPath),404);assert.deepEqual(expectStatus(await call(other,'GET',dailyPath),200).work,[]);
    const batch={requestId:randomUUID(),items:[{projectId:job.id,claimId:dailyA.id,visitId:doneA.id,expectedClaimVersion:dailyA.version,expectedVisitVersion:doneA.version,requestId:randomUUID()},
     {projectId:neighbor.id,claimId:dailyB.id,visitId:doneB.id,expectedClaimVersion:dailyB.version,expectedVisitVersion:doneB.version,requestId:randomUUID()}]};
    const reviewed=expectStatus(await call(owner,'POST',dailyPath+'/review',batch),200);
    expectStatus(await call(staff,'POST',dailyPath+'/review',batch),404);
    expectStatus(await call(owner,'POST',dailyPath+'/apply',{input:batch,expectedSha256:'0'.repeat(64)}),409);
    assert.equal(expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((r:any)=>r.id===dailyA.id).status,'reported');
    const saved=expectStatus(await call(owner,'POST',dailyPath+'/apply',{input:batch,expectedSha256:reviewed.sha256}),201),replay=expectStatus(await call(owner,'POST',dailyPath+'/apply',{input:batch,expectedSha256:reviewed.sha256}),200);
    assert.deepEqual(saved.receipt,replay.receipt);
    const resolved=expectStatus(await call(owner,'GET','/industry-operations'),200).records;
    assert.ok([dailyA.id,dailyB.id].every(id=>resolved.find((r:any)=>r.id===id).status==='resolved'));
    assert.equal(expectStatus(await call(owner,'GET',path(job.id,dailyA.id)),200).visits[0].version,doneA.version);
    assert.ok(!expectStatus(await call(owner,'GET',dailyPath),200).work.some((r:any)=>[dailyA.id,dailyB.id].includes(r.claimId)));
    const combinedClaim=expectStatus(await claim(job.id,'Actual combined acceptance and closure'),201),combinedBase=path(job.id,combinedClaim.id);
    const combinedVisit=expectStatus(await call(owner,'POST',combinedBase,{requestId:randomUUID(),assigneeId:staff.id,startsAt:offset(-10*60_000),endsAt:offset(15*60_000),workNote:'Actual synthetic combined repair'}),201).visit;
    const combinedArrived=expectStatus(await call(staff,'PATCH',combinedBase+'/'+combinedVisit.id,{action:'arrive',expectedVersion:combinedVisit.version}),200).visit;
    const combinedProof=expectStatus(await call(staff,'PATCH',combinedBase+'/'+combinedVisit.id,{action:'submit_proof',expectedVersion:combinedArrived.version,repairSummary:'Actual repair and retest confirmed.',proofReference:'COMBINED-PROOF'}),200).visit;
    const combinedCommand={requestId:randomUUID(),expectedVisitVersion:combinedProof.version,expectedClaimVersion:combinedClaim.version,expectedAssigneeId:staff.id,expectedProofReference:combinedProof.data.proofReference,expectedRepairSummary:combinedProof.data.repairSummary,expectedProofSubmittedAt:combinedProof.data.proofSubmittedAt,ackReference:'ACTUAL-ACCEPTED-COMBINED',ackDate:String(combinedProof.data.proofSubmittedAt).slice(0,10),confirmedActualResponse:true,confirmedInternalClosure:true};
    const combinedPath=combinedBase+'/'+combinedVisit.id+'/accept-and-close';
    expectStatus(await call(staff,'POST',combinedPath,combinedCommand),403);expectStatus(await call(other,'POST',combinedPath,combinedCommand),404);expectStatus(await call(owner,'POST',combinedPath,{...combinedCommand,expectedClaimVersion:combinedClaim.version+1}),409);expectStatus(await call(owner,'POST',combinedPath,{...combinedCommand,expectedRepairSummary:'Different proof'}),409);expectStatus(await call(owner,'POST',combinedPath,{...combinedCommand,ackDate:'2000-01-01'}),409);
    assert.equal(expectStatus(await call(owner,'GET',combinedBase),200).visits[0].status,'proof_submitted');assert.equal(expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((r:any)=>r.id===combinedClaim.id).status,'reported');
    const combinedRace=await Promise.all([call(reviewer,'POST',combinedPath,combinedCommand),call(reviewer,'POST',combinedPath,combinedCommand)]);assert.deepEqual(combinedRace.map(r=>r.statusCode).sort(),[200,201]);const combinedReceipt=combinedRace[0].json().receipt;assert.deepEqual(combinedRace[1].json().receipt,combinedReceipt);
    assert.equal(combinedReceipt.visitStatus,'accepted');assert.equal(combinedReceipt.claimStatus,'resolved');assert.equal(combinedReceipt.coverageChanged,false);assert.equal(combinedReceipt.ackReference,combinedCommand.ackReference);assert.equal(combinedReceipt.visitVersion,combinedProof.version+1);assert.equal(combinedReceipt.claimVersion,combinedClaim.version+1);
    assert.deepEqual(expectStatus(await call(reviewer,'GET',combinedPath+'/receipts/'+combinedCommand.requestId),200).receipt,combinedReceipt);expectStatus(await call(owner,'GET',combinedPath+'/receipts/'+combinedCommand.requestId),404);expectStatus(await call(reviewer,'POST',combinedPath,{...combinedCommand,ackReference:'Changed response'}),409);
    const actualVisit=expectStatus(await call(owner,'GET',combinedBase),200).visits[0];assert.equal(actualVisit.data.acceptedBy,reviewer.id);assert.equal(actualVisit.data.proofReference,combinedProof.data.proofReference);assert.equal(actualVisit.data.arrivedAt,combinedArrived.data.arrivedAt);
    const actualClaim=expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((r:any)=>r.id===combinedClaim.id);assert.equal(actualClaim.status,'resolved');assert.equal(actualClaim.data.resolution,'Resolved from independently accepted service. Receipt '+combinedReceipt.resolutionReceiptId+'.');assert.equal(actualClaim.data.contact,combinedClaim.data.contact);assert.equal(actualClaim.data.note,combinedClaim.data.note);
    expectStatus(await call(owner,'POST',combinedBase+'/'+combinedVisit.id+'/resolve-callback',{requestId:randomUUID(),expectedClaimVersion:combinedClaim.version+1,expectedVisitVersion:combinedProof.version+1}),409);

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
