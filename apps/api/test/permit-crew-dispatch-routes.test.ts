import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed field dispatch serializes cross-job conflicts and preserves exact appointment replacements',async()=>{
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
    const handoffAccount=await createTestUser();actors.push(handoffAccount);
    // The live-clock completion case must not collide with fixed-window dispatch fixtures.
    const handoffStaff={...handoffAccount,currentTenantId:owner.currentTenantId};
    memberships.push({tenantId:owner.currentTenantId,userId:staff.id},{tenantId:owner.currentTenantId,userId:unassigned.id},
      {tenantId:owner.currentTenantId,userId:handoffStaff.id});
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
    const m1=expectStatus(await milestone(jobA.id,'Electrical milestone A'),201);
    const m2=expectStatus(await milestone(jobB.id,'Electrical milestone B'),201);
    const m3=expectStatus(await milestone(jobA.id,'Electrical milestone C'),201);
    const a='/projects/'+jobA.id+'/crew-dispatch',b='/projects/'+jobB.id+'/crew-dispatch';
    {
      const agenda='/crew-agenda?date=2027-04-03';
      const fixtures=[
        ['Prior-day overlap',jobA.id,m1.id,'scheduled','2027-04-02T23:00:00.000Z','2027-04-03T01:30:00.000Z',owner.currentTenantId],
        ['Day slot',jobB.id,m2.id,'acknowledged','2027-04-03T10:00:00.000Z','2027-04-03T11:30:00.000Z',owner.currentTenantId],
        ['Old blocked slot',jobA.id,m3.id,'field_blocked','2027-04-03T14:00:00.000Z','2027-04-03T16:30:00.000Z',owner.currentTenantId],
        ['Ends exactly at midnight',jobA.id,m1.id,'scheduled','2027-04-02T22:00:00.000Z','2027-04-03T00:00:00.000Z',owner.currentTenantId],
        ['TOMORROW',jobB.id,m2.id,'scheduled','2027-04-04T00:00:00.000Z','2027-04-04T01:30:00.000Z',owner.currentTenantId],
        ['HISTORICAL',jobB.id,m2.id,'cancelled','2027-04-03T12:00:00.000Z','2027-04-03T13:30:00.000Z',owner.currentTenantId],
        ['No current worker',jobA.id,m3.id,'scheduled','2027-04-03T17:00:00.000Z','2027-04-03T18:30:00.000Z',owner.currentTenantId],
        ['BROKEN',jobB.id,m1.id,'scheduled','2027-04-03T12:00:00.000Z','2027-04-03T13:30:00.000Z',owner.currentTenantId],
        ['FOREIGN',jobA.id,m1.id,'scheduled','2027-04-03T08:00:00.000Z','2027-04-03T09:30:00.000Z',other.currentTenantId],
      ] as const;
      const staged=await db.insert(moduleWorkflowItems).values(fixtures.map(([title,projectId,milestoneId,status,startsAt,endsAt,tenantId])=>({
        tenantId,moduleSlug:'permit-warranty',itemType:'construction_crew_dispatch_v1',title,status,createdByUserId:owner.id,
        data:{projectId,milestoneId,assigneeId:title==='No current worker'?other.id:staff.id,startsAt,endsAt,assignmentNote:'Private dispatch note'},
      }))).returning({id:moduleWorkflowItems.id});
      try {
        const reply=await call(owner,'GET',agenda),body=expectStatus(reply,200);
        assert.equal(reply.headers['cache-control'],'private, no-store');
        assert.equal(body.date,'2027-04-03');
        assert.equal(body.unverified,1);
        assert.deepEqual(body.appointments.map((row:{project:string;milestone:string;status:string;startsAt:string})=>
          [row.project,row.milestone,row.status,row.startsAt]),[
          ['Job A','Electrical milestone A','scheduled','2027-04-02T23:00:00.000Z'],
          ['Job B','Electrical milestone B','acknowledged','2027-04-03T10:00:00.000Z'],
          ['Job A','Electrical milestone C','field_blocked','2027-04-03T14:00:00.000Z'],
          ['Job A','Electrical milestone C','scheduled','2027-04-03T17:00:00.000Z'],
        ]);
        assert.ok(body.appointments.slice(0,3).every((row:{worker:string|null})=>typeof row.worker==='string'&&row.worker.length>0));
        assert.equal(body.appointments[3].worker,null);
        assert.ok(!reply.body.includes(staff.id)&&!reply.body.includes(staff.email));
        assert.doesNotMatch(reply.body,/Private dispatch note|FOREIGN|BROKEN|HISTORICAL/);
        expectStatus(await call(staff,'GET',agenda),404);
        const foreign=expectStatus(await call(other,'GET',agenda),200);
        assert.deepEqual(foreign.appointments,[]);
        expectStatus(await call(owner,'GET','/crew-agenda?date=2027-02-29'),400);
        expectStatus(await call(owner,'GET',agenda+'&projectId='+jobA.id),400);
        const overLimit=await db.insert(moduleWorkflowItems).values(Array.from({length:201},()=>({
          tenantId:owner.currentTenantId,moduleSlug:'permit-warranty',itemType:'construction_crew_dispatch_v1',
          title:'Bounded synthetic agenda appointment',status:'scheduled',createdByUserId:owner.id,
          data:{projectId:jobA.id,milestoneId:m1.id,assigneeId:staff.id,startsAt:'2027-04-06T10:00:00.000Z',endsAt:'2027-04-06T11:00:00.000Z'},
        }))).returning({id:moduleWorkflowItems.id});
        try{
          const overflow=expectStatus(await call(owner,'GET','/crew-agenda?date=2027-04-06'),409);
          assert.match(overflow.error,/review limit/);
          assert.ok(!('appointments' in overflow));
        }finally{await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,overLimit.map(row=>row.id)));}

      }finally{
        await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.id,staged.map(row=>row.id)));
      }
    }

    {
      const handoffJob=expectStatus(await add('project','Synthetic handoff job',projectData),201);
      const handoffBase='/projects/'+handoffJob.id+'/crew-dispatch';
      const utcDay=new Date().toISOString().slice(0,10);
      const newMilestone=expectStatus(await add('crew_milestone','Synthetic crew completion handoff',
        {projectId:handoffJob.id,crew:'Synthetic crew',workArea:'Sample alcove',start:utcDay,due:utcDay,
         blocker:'',completed:'',completionNote:'',proofRef:''}),201);
      const assigned=expectStatus(await call(owner,'POST',handoffBase,{requestId:randomUUID(),milestoneId:newMilestone.id,assigneeId:handoffStaff.id,
        startsAt:new Date(Date.now()-30*60_000).toISOString(),endsAt:new Date(Date.now()+60*60_000).toISOString(),assignmentNote:''}),201).appointment;
      const milestonePath='/industry-operations/'+newMilestone.id;
      const started=expectStatus(await call(owner,'PATCH',milestonePath,{expectedVersion:newMilestone.version,status:'in_progress'}),200);
      const acknowledged=expectStatus(await call(handoffStaff,'PATCH',handoffBase+'/'+assigned.id,{action:'acknowledge',expectedVersion:assigned.version}),200).appointment;
      const myHandoff=expectStatus(await call(handoffStaff,'GET','/my-crew-work'),200).assignments.find((r:{id:string})=>r.id===assigned.id);
      assert.equal(myHandoff.canOpenHandoff,true);assert.equal(myHandoff.milestoneVersion,started.version);
      assert.ok(!expectStatus(await call(owner,'GET','/my-crew-work'),200).assignments.some((r:{id:string})=>r.id===assigned.id));
      assert.ok(!expectStatus(await call(staff,'GET','/my-crew-work'),200).assignments.some((r:{id:string})=>r.id===assigned.id));
      const handoff=handoffBase+'/'+assigned.id+'/completion-handoff';
      const offer={action:'offer',requestId:randomUUID(),expectedVersion:acknowledged.version,expectedMilestoneVersion:started.version,
        previousReceiptId:null,workOn:utcDay,reference:'FIELD-RECORD-01'};
      const firstResponse=expectStatus(await call(handoffStaff,'POST',handoff,offer),201);
      const first=firstResponse.receipt;
      assert.equal(first.status,'submitted');
      assert.deepEqual(firstResponse,{receipt:first,replayed:false,appointmentId:assigned.id,requestId:offer.requestId});
      assert.deepEqual(expectStatus(await call(handoffStaff,'POST',handoff,offer),200),{...firstResponse,replayed:true});
      expectStatus(await call(unassigned,'GET',handoff),404);
      expectStatus(await call(other,'GET',handoff),404);
      expectStatus(await call(owner,'POST',handoff,{...offer,requestId:randomUUID()}),403);
      const returnOffer={action:'review',requestId:randomUUID(),expectedVersion:acknowledged.version,
        expectedMilestoneVersion:started.version,offerId:first.id,offerSha256:first.sha256,decision:'return_for_new_reference'};
      expectStatus(await call(handoffStaff,'POST',handoff,returnOffer),403);
      expectStatus(await call(owner,'POST',handoff,{...returnOffer,offerSha256:'0'.repeat(64)}),409);
      const returned=expectStatus(await call(owner,'POST',handoff,returnOffer),201).receipt;
      assert.equal(returned.status,'returned');
      expectStatus(await call(handoffStaff,'POST',handoff,{...offer,requestId:randomUUID(),previousReceiptId:returned.id}),409);
      const second=expectStatus(await call(handoffStaff,'POST',handoff,{...offer,requestId:randomUUID(),previousReceiptId:returned.id,
        reference:'FIELD-RECORD-02'}),201).receipt;
      const readyCommand={...returnOffer,requestId:randomUUID(),offerId:second.id,offerSha256:second.sha256,decision:'ready_for_manager_completion'};
      const results=await Promise.all([call(owner,'POST',handoff,readyCommand),call(owner,'POST',handoff,readyCommand)]);
      assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,201]);
      assert.equal(results[0].json().receipt.id,results[1].json().receipt.id);
      assert.ok(results.every(row=>row.json().appointmentId===assigned.id&&row.json().requestId===readyCommand.requestId));
      const ready=expectStatus(await call(owner,'GET',handoff),200);
      assert.equal(ready.history.length,4);
      assert.equal(ready.review.status,'ready');
      assert.equal(ready.offer.reference,'FIELD-RECORD-02');
      const current=expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((row:{id:string})=>row.id===newMilestone.id);
      assert.equal(current.status,'in_progress');assert.equal(current.version,started.version);
      assert.equal(current.data.proofRef,'');
      assert.equal(expectStatus(await call(owner,'GET',handoffBase),200).appointments.find((row:{id:string})=>row.id===assigned.id).version,acknowledged.version);
      expectStatus(await call(owner,'GET','/industry-operations/'+first.id),404);
      const closeoutPath='/projects/'+handoffJob.id+'/closeout-packets/readiness';
      const requirement=()=>call(owner,'GET',closeoutPath).then(r=>expectStatus(r,200));
      assert.equal((await requirement()).requirements.find((r:{id:string})=>r.id===newMilestone.id).state,'blocked');
      const dependent=expectStatus(await add('crew_milestone','Dependent synthetic finish',
        {projectId:handoffJob.id,crew:'Synthetic second crew',workArea:'Sample alcove',start:utcDay,due:utcDay,
          blocker:'',completed:'',completionNote:'',proofRef:''}),201);
      expectStatus(await call(owner,'POST',handoffBase+'/dependencies',{requestId:randomUUID(),action:'link',
        milestoneId:dependent.id,expectedMilestoneVersion:dependent.version,previousLinkId:null,
        predecessorId:newMilestone.id,expectedPredecessorVersion:started.version,reason:'Require actual reviewed completion first.'}),201);
      const next=expectStatus(await call(owner,'POST',handoffBase,{requestId:randomUUID(),milestoneId:dependent.id,assigneeId:unassigned.id,
        startsAt:new Date(Date.now()+3*3600_000).toISOString(),endsAt:new Date(Date.now()+4*3600_000).toISOString(),assignmentNote:''}),201).appointment;
      const nextAck={action:'acknowledge',expectedVersion:next.version};
      expectStatus(await call(unassigned,'PATCH',handoffBase+'/'+next.id,nextAck),409);
      const completePath=handoff+'/complete';
      const completion={requestId:randomUUID(),expectedVersion:acknowledged.version,expectedMilestoneVersion:started.version,
        offerId:second.id,offerSha256:second.sha256,reviewId:ready.review.id,reviewSha256:ready.review.sha256,
        workOn:utcDay,reference:'FIELD-RECORD-02',note:'Observed anchored assembly and checked the exact work reference.'};
      expectStatus(await call(handoffStaff,'POST',completePath,completion),403);
      // A worker granted real manager authority still cannot accept their own work.
      await db.update(tenantUserModuleAccess).set({accessLevel:'manager'}).where(and(eq(tenantUserModuleAccess.tenantId,owner.currentTenantId),
        eq(tenantUserModuleAccess.userId,handoffStaff.id),eq(tenantUserModuleAccess.moduleId,fixtureModule!.id)));
      try{
        const assignedManager=expectStatus(await call(handoffStaff,'GET',handoff),200);
        assert.equal(assignedManager.canComplete,false);
        assert.match(expectStatus(await call(handoffStaff,'POST',completePath,completion),403).error,/different manager/);
      }finally{await db.update(tenantUserModuleAccess).set({accessLevel:'user'}).where(and(eq(tenantUserModuleAccess.tenantId,owner.currentTenantId),
        eq(tenantUserModuleAccess.userId,handoffStaff.id),eq(tenantUserModuleAccess.moduleId,fixtureModule!.id)));}
      expectStatus(await call(other,'POST',completePath,completion),404);
      expectStatus(await call(owner,'POST',completePath,{...completion,expectedMilestoneVersion:started.version-1}),409);
      expectStatus(await call(owner,'POST',completePath,{...completion,offerId:first.id,offerSha256:first.sha256,reference:'FIELD-RECORD-01'}),409);
      expectStatus(await call(owner,'POST',completePath,{...completion,note:''}),400);
      expectStatus(await call(owner,'POST',completePath,{...completion,reference:'DIFFERENT-REF'}),409);
      expectStatus(await call(owner,'POST',completePath,{...completion,reviewSha256:'0'.repeat(64)}),409);
      expectStatus(await call(owner,'PATCH','/industry-operations/'+newMilestone.id,{expectedVersion:started.version,status:'complete',data:{completed:utcDay,completionNote:'Generic bypass.',proofRef:'WRONG'}}),409);
      expectStatus(await call(owner,'PATCH','/industry-operations/'+newMilestone.id,{expectedVersion:started.version,title:'Generic version bypass'}),409);
      const staffGrant=and(eq(tenantUserModuleAccess.tenantId,owner.currentTenantId),eq(tenantUserModuleAccess.userId,handoffStaff.id),eq(tenantUserModuleAccess.moduleId,fixtureModule!.id));
      await db.update(tenantUserModuleAccess).set({accessLevel:'none'}).where(staffGrant);
      try{
        assert.equal(expectStatus(await call(owner,'GET',handoff),200).canComplete,false);
        expectStatus(await call(owner,'POST',completePath,completion),409);
      }finally{await db.update(tenantUserModuleAccess).set({accessLevel:'user'}).where(staffGrant);}
      const staffMember=and(eq(tenantUsers.tenantId,owner.currentTenantId),eq(tenantUsers.userId,handoffStaff.id));
      const [oldMembership]=await db.select({joinedAt:tenantUsers.joinedAt}).from(tenantUsers).where(staffMember);
      await db.update(tenantUsers).set({joinedAt:new Date(Date.now()+1000)}).where(staffMember);
      try{
        assert.equal(expectStatus(await call(owner,'GET',handoff),200).canComplete,false);
        expectStatus(await call(owner,'POST',completePath,completion),409);
      }finally{await db.update(tenantUsers).set({joinedAt:oldMembership!.joinedAt}).where(staffMember);}
      const completionRace=await Promise.all([call(owner,'POST',completePath,completion),call(owner,'POST',completePath,completion)]);
      assert.deepEqual(completionRace.map(r=>r.statusCode).sort(),[200,201],completionRace.map(r=>r.body).join(' / '));
      const exact=completionRace[0].json().completion;
      assert.deepEqual(completionRace[1].json().completion,exact);
      assert.equal(exact.milestone.id,newMilestone.id);assert.equal(exact.milestone.version,started.version+1);
      assert.equal(exact.milestone.status,'complete');
      assert.equal(exact.milestone.completed,utcDay);assert.equal(exact.milestone.proofRef,completion.reference);
      assert.equal(exact.milestone.completionNote,completion.note);
      expectStatus(await call(owner,'POST',completePath,{...completion,note:'Changed evidence'}),409);
      expectStatus(await call(owner,'POST',completePath,{...completion,requestId:randomUUID()}),409);
      const persisted=expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((r:{id:string})=>r.id===newMilestone.id);
      assert.equal(persisted.status,'complete');assert.equal(persisted.version,started.version+1);
      assert.equal(persisted.data.completed,utcDay);assert.equal(persisted.data.proofRef,completion.reference);
      assert.equal(persisted.data.completionNote,completion.note);
      const recorded=expectStatus(await call(owner,'GET',handoff),200);
      assert.equal(recorded.current,false);assert.equal(recorded.canComplete,false);
      assert.deepEqual(recorded.completion,exact);assert.deepEqual(recorded.history,ready.history);
      const workerHistory=expectStatus(await call(handoffStaff,'GET',handoff),200);
      assert.equal(workerHistory.completion.requestId,null);assert.equal(workerHistory.completion.milestone.id,newMilestone.id);
      assert.equal(expectStatus(await call(owner,'GET',handoffBase),200).appointments.find((r:{id:string})=>r.id===assigned.id).version,acknowledged.version);
      const checked=await requirement();
      assert.equal(checked.requirements.find((r:{id:string})=>r.id===newMilestone.id).state,'ready');
      assert.equal(checked.packetReady,false);assert.equal(checked.externalAuthorityVerified,false);
      assert.equal(expectStatus(await call(unassigned,'PATCH',handoffBase+'/'+next.id,nextAck),200).appointment.status,'acknowledged');

    }
    const time=(hour:string)=>'2026-12-17T'+hour+':00.000Z';
    const appointment={requestId:randomUUID(),milestoneId:m1.id,assigneeId:staff.id,
      startsAt:time('09:00'),endsAt:time('11:00'),assignmentNote:'Bring the synthetic work order'};
    expectStatus(await call(staff,'POST',a,appointment),403);
    expectStatus(await call(other,'GET',a),404);
    expectStatus(await call(owner,'POST',b,appointment),404);
    expectStatus(await call(owner,'POST',a,{...appointment,assigneeId:other.id}),409);
    expectStatus(await call(owner,'POST',a,{...appointment,endsAt:appointment.startsAt}),409);
    const otherRequest={...appointment,requestId:randomUUID(),milestoneId:m2.id,startsAt:time('10:00'),endsAt:time('12:00')};
    const concurrent=await Promise.all([call(owner,'POST',a,appointment),call(owner,'POST',b,otherRequest)]);
    assert.deepEqual(concurrent.map(r=>r.statusCode).sort(),[201,409],concurrent.map(r=>r.body).join(' / '));
    const winningIndex=concurrent[0].statusCode===201?0:1;
    const winningPath=winningIndex===0?a:b;
    const winningRequest=winningIndex===0?appointment:otherRequest;
    const winning=concurrent[winningIndex].json().appointment;
    const replay=expectStatus(await call(owner,'POST',winningPath,winningRequest),200);
    assert.deepEqual(replay.appointment,winning);
    const index=expectStatus(await call(staff,'GET',winningPath),200);
    assert.equal(index.appointments[0].canAcknowledge,true);
    assert.equal(index.appointments[0].data.workArea,'North hall');
    assert.deepEqual(expectStatus(await call(unassigned,'GET',winningPath),200).appointments,[]);
    expectStatus(await call(unassigned,'PATCH',winningPath+'/'+winning.id,{action:'acknowledge',expectedVersion:winning.version}),404);
    expectStatus(await call(owner,'PATCH',winningPath+'/'+winning.id,{action:'acknowledge',expectedVersion:winning.version}),403);
    const accepted=expectStatus(await call(staff,'PATCH',winningPath+'/'+winning.id,{action:'acknowledge',expectedVersion:winning.version}),200).appointment;
    assert.equal(accepted.data.acknowledgedBy,staff.id);
    expectStatus(await call(staff,'PATCH',winningPath+'/'+winning.id,{action:'cancel',expectedVersion:accepted.version,reason:'Not allowed'}),403);

    // Exact boundary adjacency is valid; the end of one window is not an overlap.
    const adjacent={...appointment,requestId:randomUUID(),milestoneId:m3.id,startsAt:winningRequest.endsAt,endsAt:time('13:00')};
    const following=expectStatus(await call(owner,'POST',a,adjacent),201).appointment;
    const movePath=winningPath+'/'+winning.id+'/replace';
    const conflict={...winningRequest,requestId:randomUUID(),expectedVersion:accepted.version,reason:'Move the crew window',
      startsAt:time('12:00'),endsAt:time('14:00')};
    expectStatus(await call(owner,'POST',movePath,conflict),409);
    const kept=expectStatus(await call(owner,'GET',winningPath),200).appointments.find((r:{id:string})=>r.id===winning.id);
    assert.deepEqual(kept,{...accepted,canChange:true,canReportBlocker:false});
    const revise={...conflict,requestId:randomUUID(),startsAt:time('13:00'),endsAt:time('15:00')};
    const replacement=expectStatus(await call(owner,'POST',movePath,revise),201).appointment;
    assert.notEqual(replacement.id,winning.id);
    assert.equal(replacement.data.replacesId,winning.id);
    assert.equal(replacement.status,'scheduled');
    assert.equal(expectStatus(await call(owner,'POST',movePath,revise),200).appointment.id,replacement.id);
    const history=expectStatus(await call(owner,'GET',winningPath),200).appointments.find((r:{id:string})=>r.id===winning.id);
    assert.equal(history.status,'replaced');
    assert.equal(history.data.acknowledgedBy,staff.id);
    assert.equal(history.data.startsAt,winningRequest.startsAt);
    assert.equal(history.data.replacementId,replacement.id);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+winning.id,{title:'Overwrite dispatch receipt',expectedVersion:3}),404);
    const warranty=expectStatus(await add('warranty','Synthetic callback',{projectId:jobB.id,reported:'2026-12-10',due:'2026-12-20',
      contact:'Private callback contact',note:'Private warranty note',resolution:''}),201);
    const warrantyPath='/projects/'+jobB.id+'/warranty/'+warranty.id+'/service-dispatch';
    const conflictingVisit={requestId:randomUUID(),assigneeId:staff.id,startsAt:time('14:00'),endsAt:time('16:00'),
      workNote:'Private synthetic visit work notes'};
    const denied=expectStatus(await call(owner,'POST',warrantyPath,conflictingVisit),409);
    assert.match(denied.error,/already has a scheduled crew assignment/);
    // The rejected command did not create a visit. A valid adjacent window
    // retains the same worker and cross-job source; a wider proposed crew
    // window can still overlap both independently without seeding a conflict.
    const adjacentVisit={...conflictingVisit,requestId:randomUUID(),startsAt:time('15:00')};
    const visit=expectStatus(await call(owner,'POST',warrantyPath,adjacentVisit),201).visit;
    assert.equal(visit.data.startsAt,replacement.data.endsAt);
    assert.equal(visit.data.assigneeId,staff.id);
    assert.equal(expectStatus(await call(owner,'POST',warrantyPath,adjacentVisit),200).visit.id,visit.id);
    const c='/projects/'+jobA.id+'/crew-dispatch/preflight';
    const preflight={milestoneId:m3.id,assigneeId:staff.id,startsAt:time('14:00'),endsAt:time('15:30')};
    const got=await call(owner,'POST',c,preflight);
    assert.equal(got.headers['cache-control'],'private, no-store');
    const report=expectStatus(got,200);
    assert.equal(report.windowStatus,'recorded_overlap');
    assert.equal(report.authority.status,'unverified');
    assert.equal(report.authority.appointmentVerified,false);
    assert.equal(report.milestone.stage,'occupied');
    assert.deepEqual(report.overlaps.map((x:{id:string})=>x.id).sort(),[replacement.id,visit.id].sort());
    assert.ok(!JSON.stringify(report).match(/Private callback contact|Private warranty note|Private synthetic visit work notes/));
    assert.ok(report.overlaps.some((r:{id:string;kind:string;projectId:string})=>r.id===visit.id&&r.kind==='warranty_service'&&r.projectId===jobB.id));
    expectStatus(await call(staff,'POST',c,preflight),404);
    expectStatus(await call(other,'POST',c,preflight),404);
    expectStatus(await call(owner,'POST',c,{...preflight,milestoneId:m2.id}),404);
    expectStatus(await call(owner,'POST',c,{...preflight,assigneeId:other.id}),409);
    const exactBoundary=expectStatus(await call(owner,'POST',c,{...preflight,startsAt:time('16:00'),endsAt:time('17:00')}),200);
    assert.equal(exactBoundary.windowStatus,'no_recorded_overlap');
    const replacementSource=winningIndex===0?m1:m2;
    const releaseOwn=expectStatus(await call(owner,'POST',winningPath+'/preflight',{...preflight,milestoneId:replacementSource.id,
      startsAt:time('13:00'),endsAt:time('13:59'),
      replacing:{id:replacement.id,expectedVersion:replacement.version}}),200);
    assert.equal(releaseOwn.windowStatus,'no_recorded_overlap');
    expectStatus(await call(owner,'POST',winningPath+'/preflight',{...preflight,milestoneId:replacementSource.id,
      replacing:{id:replacement.id,expectedVersion:replacement.version+1}}),409);
    const afterPreview=expectStatus(await call(owner,'GET',winningPath),200).appointments;
    assert.equal(afterPreview.find((r:{id:string})=>r.id===replacement.id)?.version,replacement.version);
    const cancelled=expectStatus(await call(owner,'PATCH',a+'/'+following.id,{action:'cancel',expectedVersion:following.version,reason:'Synthetic cancellation'}),200).appointment;
    assert.equal(cancelled.status,'cancelled');
    assert.equal(cancelled.data.cancellationReason,'Synthetic cancellation');
    const target=winningPath+'/'+replacement.id;
    const acknowledged=expectStatus(await call(staff,'PATCH',target,{action:'acknowledge',expectedVersion:replacement.version}),200).appointment;
    const reportBlock={action:'report_blocker',expectedVersion:acknowledged.version,expectedMilestoneVersion:replacementSource.version,
      reasonCode:'materials_required',reason:'Synthetic replacement materials are needed.'};
    expectStatus(await call(unassigned,'PATCH',target,reportBlock),404);
    expectStatus(await call(owner,'PATCH',target,reportBlock),403);
    expectStatus(await call(staff,'PATCH',target,{...reportBlock,expectedMilestoneVersion:replacementSource.version+1}),409);
    const stopped=expectStatus(await call(staff,'PATCH',target,reportBlock),200).appointment;
    assert.equal(stopped.status,'field_blocked');assert.equal(stopped.data.fieldBlockedBy,staff.id);
    assert.equal(stopped.data.acknowledgedAt,acknowledged.data.acknowledgedAt);
    assert.deepEqual(expectStatus(await call(staff,'PATCH',target,reportBlock),200).appointment,stopped);
    expectStatus(await call(staff,'PATCH',target,{...reportBlock,reason:'This alternate reason must not replace history.'}),409);
    const successorInput={...winningRequest,requestId:randomUUID(),assigneeId:unassigned.id,
      expectedVersion:stopped.version,expectedMilestoneVersion:replacementSource.version,
      startsAt:new Date(Date.now()+3600000).toISOString(),endsAt:new Date(Date.now()+7200000).toISOString(),
      reason:'Manager verified that replacement materials are now available.'};
    const {expectedVersion,expectedMilestoneVersion,reason,...normal}=successorInput;
    expectStatus(await call(owner,'POST',winningPath,normal),409);
    expectStatus(await call(owner,'POST',target+'/replace',{...normal,expectedVersion,reason}),409);
    expectStatus(await call(staff,'POST',target+'/recover',successorInput),403);
    expectStatus(await call(owner,'POST',target+'/recover',{...successorInput,expectedMilestoneVersion:expectedMilestoneVersion+1}),409);
    const recoveryWindow={milestoneId:successorInput.milestoneId,assigneeId:successorInput.assigneeId,startsAt:successorInput.startsAt,endsAt:successorInput.endsAt,
      replacing:{id:stopped.id,expectedVersion:stopped.version,expectedMilestoneVersion:replacementSource.version}};
    const preview=expectStatus(await call(owner,'POST',winningPath+'/preflight',recoveryWindow),200);
    assert.equal(preview.recoveryReady,true);assert.match(preview.recoverySha256,/^[a-f0-9]{64}$/);
    expectStatus(await call(owner,'POST',target+'/recover',{...successorInput,reviewSha256:'f'.repeat(64)}),409);
    expectStatus(await call(owner,'POST',winningPath+'/preflight',{...recoveryWindow,replacing:{...recoveryWindow.replacing,expectedMilestoneVersion:replacementSource.version+1}}),409);
    const reviewedRecovery={...successorInput,reviewSha256:preview.recoverySha256};
    const successor=expectStatus(await call(owner,'POST',target+'/recover',reviewedRecovery),201).appointment;
    assert.equal(successor.data.recoveryReviewSha256,preview.recoverySha256);
    assert.equal(successor.status,'scheduled');assert.equal(successor.data.replacesId,stopped.id);
    assert.equal(successor.data.recoveredFromBlocker,true);
    assert.equal(expectStatus(await call(owner,'POST',target+'/recover',reviewedRecovery),200).appointment.id,successor.id);
    const preserved=expectStatus(await call(owner,'GET',winningPath),200).appointments.find((r:{id:string})=>r.id===stopped.id);
    assert.equal(preserved.data.fieldBlockReason,reportBlock.reason);assert.equal(preserved.data.replacementId,successor.id);
    {
      const shiftJob=expectStatus(await add('project','Native dependent schedule job',projectData),201),base='/projects/'+shiftJob.id+'/crew-dispatch';
      const day=(n:number)=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
      const plan=async(name:string,start:number,due:number)=>expectStatus(await add('crew_milestone',name,{projectId:shiftJob.id,crew:'Synthetic crew',workArea:'West hall',start:day(start),due:day(due),blocker:'',completed:'',completionNote:'',proofRef:''}),201);
      const parent=await plan('First trade',4,5),child=await plan('Second trade',6,7),grand=await plan('Third trade',8,9),unrelated=await plan('Separate trade',4,5);
      const link=async(target:typeof child,predecessor:typeof parent)=>expectStatus(await call(owner,'POST',base+'/dependencies',{requestId:randomUUID(),action:'link',milestoneId:target.id,expectedMilestoneVersion:target.version,previousLinkId:null,predecessorId:predecessor.id,expectedPredecessorVersion:predecessor.version,reason:'Exact dependency.'}),201);
      await link(child,parent);await link(grand,child);
      const path=base+'/dependency-schedule-moves',proposal={milestoneId:parent.id,deltaDays:3};
      expectStatus(await call(staff,'POST',path+'/preview',proposal),404);expectStatus(await call(other,'POST',path+'/preview',proposal),404);
      const initial=expectStatus(await call(owner,'POST',path+'/preview',proposal),200).review;
      assert.deepEqual(initial.moves.map((r:{id:string;nextStart:string})=>[r.id,r.nextStart]),[[parent.id,day(7)],[child.id,day(9)],[grand.id,day(11)]]);
      assert.deepEqual(initial.blockers,[]);
      const assignment=expectStatus(await call(owner,'POST',base,{requestId:randomUUID(),milestoneId:child.id,assigneeId:staff.id,startsAt:day(6)+'T10:00:00.000Z',endsAt:day(6)+'T11:00:00.000Z',assignmentNote:'Keep this recorded visit.'}),201).appointment;
      const command={...proposal,requestId:randomUUID(),expectedSha256:initial.sha256,reason:'Reviewed all three planned dates.',confirmMove:true};
      expectStatus(await call(owner,'POST',path,command),409);
      const blocked=expectStatus(await call(owner,'POST',path+'/preview',proposal),200).review;
      assert.match(blocked.blockers.join(' '),/active or blocked crew appointment/);
      expectStatus(await call(owner,'PATCH',base+'/'+assignment.id,{action:'cancel',expectedVersion:assignment.version,reason:'Synthetic appointment review'}),200);
      // Native edit after preview makes exact date source stale.
      const revised=expectStatus(await call(owner,'PATCH','/industry-operations/'+grand.id,{expectedVersion:grand.version,data:{...grand.data,due:day(10)}}),200);
      expectStatus(await call(owner,'POST',path,command),409);
      const fresh=expectStatus(await call(owner,'POST',path+'/preview',proposal),200).review;
      const apply={...command,expectedSha256:fresh.sha256};
      const race=await Promise.all([call(owner,'POST',path,apply),call(owner,'POST',path,apply)]);
      assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,201],race.map(r=>r.body).join(' / '));
      assert.deepEqual(race[0].json().receipt,race[1].json().receipt);
      const native=expectStatus(await call(owner,'GET','/industry-operations'),200).records;
      assert.equal(native.find((r:{id:string})=>r.id===parent.id).data.start,day(7));
      assert.equal(native.find((r:{id:string})=>r.id===child.id).data.start,day(9));
      assert.equal(native.find((r:{id:string})=>r.id===grand.id).data.due,day(13));
      assert.equal(native.find((r:{id:string})=>r.id===grand.id).version,revised.version+1);
      assert.equal(native.find((r:{id:string})=>r.id===unrelated.id).version,unrelated.version);
      const retained=expectStatus(await call(owner,'GET',path),200).receipts;
      assert.equal(retained.length,1);assert.equal(retained[0].review.moves[0].start,day(4));
      assert.equal(expectStatus(await call(owner,'GET',base),200).appointments[0].status,'cancelled');
    }

    const dailyA=expectStatus(await milestone(jobA.id,'Daily own assignment A'),201),dailyB=expectStatus(await milestone(jobB.id,'Daily own assignment B'),201);
    const personal=(milestoneId:string,assigneeId:string,startsAt:string,endsAt:string)=>({requestId:randomUUID(),milestoneId,assigneeId,startsAt,endsAt,assignmentNote:'Exact worker assignment'});
    const workA=expectStatus(await call(owner,'POST',a,personal(dailyA.id,staff.id,'2028-01-20T09:00:00.000Z','2028-01-20T10:00:00.000Z')),201).appointment;
    const workB=expectStatus(await call(owner,'POST',b,personal(dailyB.id,staff.id,'2028-01-20T11:00:00.000Z','2028-01-20T12:00:00.000Z')),201).appointment;
    const ownWork=(await call(staff,'GET','/my-crew-work'));assert.equal(ownWork.headers['cache-control'],'private, no-store');
    const ownRows=expectStatus(ownWork,200).assignments;
    assert.ok(ownRows.some((r:{id:string;projectId:string;canAcknowledge:boolean})=>r.id===workA.id&&r.projectId===jobA.id&&r.canAcknowledge));
    assert.ok(ownRows.some((r:{id:string;projectId:string;canAcknowledge:boolean})=>r.id===workB.id&&r.projectId===jobB.id&&r.canAcknowledge));
    for(const u of [unassigned,owner,other])assert.ok(!expectStatus(await call(u,'GET','/my-crew-work'),200).assignments.some((r:{id:string})=>[workA.id,workB.id].includes(r.id)));
    const ackA=expectStatus(await call(staff,'PATCH',a+'/'+workA.id,{action:'acknowledge',expectedVersion:workA.version}),200).appointment;
    const afterAck=expectStatus(await call(staff,'GET','/my-crew-work'),200).assignments.find((r:{id:string})=>r.id===workA.id);assert.equal(afterAck.version,ackA.version);assert.equal(afterAck.canReportBlocker,true);
    expectStatus(await call(unassigned,'PATCH',a+'/'+workA.id,{action:'report_blocker',expectedVersion:ackA.version,expectedMilestoneVersion:dailyA.version,reasonCode:'materials_required',reason:'Confirmed materials missing'}),404);
    const blockedA=expectStatus(await call(staff,'PATCH',a+'/'+workA.id,{action:'report_blocker',expectedVersion:ackA.version,expectedMilestoneVersion:dailyA.version,reasonCode:'materials_required',reason:'Confirmed materials missing'}),200).appointment;
    const afterBlock=expectStatus(await call(staff,'GET','/my-crew-work'),200).assignments.find((r:{id:string})=>r.id===workA.id);assert.equal(afterBlock.version,blockedA.version);assert.equal(afterBlock.fieldBlockReason,'Confirmed materials missing');assert.equal(afterBlock.status,'field_blocked');assert.equal(afterBlock.canAcknowledge,false);

    const futureDay=new Date(Date.now()+30*86400000).toISOString().slice(0,10);
    const batchMilestone=(projectId:string,title:string)=>add('crew_milestone',title,{projectId,crew:'Synthetic crew',workArea:'Sample site',start:futureDay,due:futureDay,blocker:'',completed:'',completionNote:'',proofRef:''});
    const batchA=expectStatus(await batchMilestone(jobA.id,'Batch visit A'),201),batchB=expectStatus(await batchMilestone(jobB.id,'Batch visit B'),201);
    const batchPath='/crew-batch-dispatch';
    const candidates=expectStatus(await call(owner,'GET',batchPath),200);assert.ok(candidates.milestones.some((r:any)=>r.milestoneId===batchA.id));assert.ok(candidates.team.some((r:any)=>r.id===staff.id));
    expectStatus(await call(staff,'GET',batchPath),404);
    const batch={batchId:randomUUID(),items:[{projectId:jobA.id,expectedMilestoneVersion:batchA.version,appointment:personal(batchA.id,staff.id,futureDay+'T09:00:00.000Z',futureDay+'T10:00:00.000Z')},
     {projectId:jobB.id,expectedMilestoneVersion:batchB.version,appointment:personal(batchB.id,staff.id,futureDay+'T10:00:00.000Z',futureDay+'T11:00:00.000Z')}]};
    expectStatus(await call(owner,'POST',batchPath+'/review',{...batch,items:[batch.items[0],{...batch.items[1],appointment:{...batch.items[1].appointment,startsAt:futureDay+'T09:30:00.000Z'}}]}),409);
    expectStatus(await call(staff,'POST',batchPath+'/review',batch),404);
    const beforeBatch=expectStatus(await call(owner,'POST',batchPath+'/review',batch),200);
    expectStatus(await call(owner,'POST',batchPath+'/apply',{body:batch,reviewSha256:'0'.repeat(64)}),409);
    const blocker=expectStatus(await batchMilestone(jobB.id,'Independent conflicting visit'),201);
    const clash=expectStatus(await call(owner,'POST',b,personal(blocker.id,staff.id,futureDay+'T10:30:00.000Z',futureDay+'T11:30:00.000Z')),201).appointment;
    expectStatus(await call(owner,'POST',batchPath+'/apply',{body:batch,reviewSha256:beforeBatch.reviewSha256}),409);
    assert.ok(!expectStatus(await call(owner,'GET',a),200).appointments.some((r:any)=>r.data.milestoneId===batchA.id));
    expectStatus(await call(owner,'PATCH',b+'/'+clash.id,{action:'cancel',expectedVersion:clash.version,reason:'Synthetic conflicting visit cancelled'}),200);
    const afterBatch=expectStatus(await call(owner,'POST',batchPath+'/review',batch),200);
    const savedBatch=expectStatus(await call(owner,'POST',batchPath+'/apply',{body:batch,reviewSha256:afterBatch.reviewSha256}),201);
    const replayBatch=expectStatus(await call(owner,'POST',batchPath+'/apply',{body:batch,reviewSha256:afterBatch.reviewSha256}),200);
    assert.deepEqual(replayBatch.receipt,savedBatch.receipt);assert.equal(savedBatch.receipt.appointments.length,2);
    const workerBatch=expectStatus(await call(staff,'GET','/my-crew-work'),200).assignments;
    assert.ok(savedBatch.receipt.appointments.every((r:any)=>workerBatch.some((w:any)=>w.id===r.id&&w.status==='scheduled'&&w.canAcknowledge)));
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
