import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed subcontractor work orders bind current same-job crew assignment and preserve immutable acknowledgment when replaced',async()=>{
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
    const h=3600_000;
    const datetime=(ms:number)=>new Date(Date.now()+ms).toISOString();
    const today=datetime(0).slice(0,10),due=datetime(3*24*h).slice(0,10);
    const makeJob=(title:string)=>add('project',title,{site:'Synthetic north site',owner:'Synthetic contact',targetDate:due});
    const job=expectStatus(await makeJob('Synthetic subcontractor job'),201);
    const neighbor=expectStatus(await makeJob('Neighbor work'),201);
    async function assign(projectId:string,worker:string){
      const milestone=expectStatus(await add('crew_milestone','Synthetic crew duty',{projectId,crew:'Synthetic Trade Lead',
        workArea:'Roof bay 3',start:today,due,blocker:'',completed:'',completionNote:'',proofRef:''}),201);
      const path='/projects/'+projectId+'/crew-dispatch';
      const visit=expectStatus(await call(owner,'POST',path,{requestId:randomUUID(),milestoneId:milestone.id,assigneeId:worker,
        startsAt:datetime(h),endsAt:datetime(3*h),assignmentNote:'Synthetic appointment'}),201).appointment;
      return {path,visit};
    }
    const first=await assign(job.id,staff.id),second=await assign(job.id,unassigned.id);
    const wrong=await assign(neighbor.id,owner.id);
    const path='/projects/'+job.id+'/subcontractor-work-orders';
    const otherPath='/projects/'+neighbor.id+'/subcontractor-work-orders';
    const roster=expectStatus(await call(owner,'GET',path),200);
    assert.deepEqual(new Set(roster.eligible.map((x:{id:string})=>x.id)),new Set([first.visit.id,second.visit.id]));
    assert.ok(roster.eligible.every((x:Record<string,unknown>)=>!Object.hasOwn(x,'email')));
    assert.deepEqual(expectStatus(await call(staff,'GET',path),200).eligible,[]);
    expectStatus(await call(other,'GET',path),404);
    const initial={requestId:randomUUID(),dispatchId:first.visit.id,title:'Synthetic roofing handoff',trade:'Synthetic Roofer',
      workRole:'Installed assembly verifier',scope:'Check anchor placement; retain the before and after references.',due};
    expectStatus(await call(staff,'POST',path,initial),403);
    expectStatus(await call(owner,'POST',path,{...initial,dispatchId:wrong.visit.id}),404);
    const concurrent=await Promise.all([call(owner,'POST',path,initial),call(owner,'POST',path,initial)]);
    assert.deepEqual(concurrent.map(r=>r.statusCode).sort(),[200,201],concurrent.map(r=>r.body).join(' / '));
    const issued=concurrent[0].json().workOrder;
    assert.equal(issued.data.assigneeId,staff.id);
    assert.equal(issued.data.dispatchId,first.visit.id);
    assert.equal(issued.data.edition,1);
    assert.match(issued.data.editionSha256,/^[a-f0-9]{64}$/);
    assert.deepEqual(expectStatus(await call(unassigned,'GET',path),200).orders,[]);
    const observed=expectStatus(await call(staff,'GET',path),200).orders[0];
    assert.equal(observed.canRespond,true);
    assert.equal(observed.data.scope,initial.scope);
    const respond=path+'/'+issued.id+'/respond';
    const ack={requestId:randomUUID(),expectedVersion:issued.version,decision:'acknowledged',note:'Read this exact edition.'};
    expectStatus(await call(unassigned,'POST',respond,ack),404);
    expectStatus(await call(owner,'POST',respond,ack),404);
    expectStatus(await call(staff,'POST',otherPath+'/'+issued.id+'/respond',ack),404);
    expectStatus(await call(staff,'POST',respond,{...ack,expectedVersion:issued.version+1}),409);
    const acknowledged=expectStatus(await call(staff,'POST',respond,ack),200).workOrder;
    assert.deepEqual({id:acknowledged.id,version:acknowledged.version,status:acknowledged.status,canRespond:acknowledged.canRespond,
      projectId:acknowledged.data.projectId,dispatchId:acknowledged.data.dispatchId,edition:acknowledged.data.edition,
      editionSha256:acknowledged.data.editionSha256,decision:acknowledged.data.response,assigneeId:acknowledged.data.assigneeId},
      {id:issued.id,version:issued.version+1,status:ack.decision,canRespond:false,projectId:job.id,dispatchId:first.visit.id,
        edition:issued.data.edition,editionSha256:issued.data.editionSha256,decision:ack.decision,assigneeId:staff.id});
    assert.match(acknowledged.data.receiptId,/^[a-f0-9-]{36}$/);
    assert.equal(acknowledged.data.respondedBy,staff.id);
    assert.equal(acknowledged.data.responseNote,ack.note);
    const replay=expectStatus(await call(staff,'POST',respond,ack),200);
    assert.equal(replay.replayed,true);
    assert.equal(replay.workOrder.data.receiptId,acknowledged.data.receiptId);
    expectStatus(await call(staff,'POST',respond,{...ack,requestId:randomUUID(),note:'Try replacing the old receipt'}),409);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+acknowledged.data.receiptId,{title:'Rewrite receipt',expectedVersion:1}),404);
    const change={...initial,requestId:randomUUID(),dispatchId:second.visit.id,expectedVersion:acknowledged.version,
      scope:'Check the revised anchor specification.',reason:'The work area changed.'};
    expectStatus(await call(owner,'POST',path+'/'+issued.id+'/replace',{...change,expectedVersion:issued.version}),409);
    const replacement=expectStatus(await call(owner,'POST',path+'/'+issued.id+'/replace',change),201).workOrder;
    assert.equal(replacement.data.previousId,issued.id);
    assert.equal(replacement.data.edition,2);
    assert.equal(replacement.data.assigneeId,unassigned.id);
    assert.equal(replacement.data.receiptId,undefined);
    const historical=expectStatus(await call(owner,'GET',path),200).orders.find((x:{id:string})=>x.id===issued.id);
    assert.equal(historical.status,'superseded');
    assert.equal(historical.data.scope,initial.scope);
    assert.equal(historical.data.editionSha256,issued.data.editionSha256);
    assert.notEqual(replacement.data.editionSha256,issued.data.editionSha256);
    assert.equal(historical.data.receiptId,acknowledged.data.receiptId);
    assert.equal(historical.data.responseNote,ack.note);
    assert.equal(historical.data.successorId,replacement.id);
    assert.deepEqual(expectStatus(await call(unassigned,'GET',path),200).orders.map((x:{id:string})=>x.id),[replacement.id]);
    expectStatus(await call(staff,'POST',path+'/'+replacement.id+'/respond',{...ack,requestId:randomUUID(),expectedVersion:1}),404);
    const clarification={...ack,requestId:randomUUID(),expectedVersion:replacement.version,decision:'clarification_requested',note:'Which anchor revision?'};
    expectStatus(await call(unassigned,'POST',path+'/'+replacement.id+'/respond',{...clarification,note:''}),409);
    const asked=expectStatus(await call(unassigned,'POST',path+'/'+replacement.id+'/respond',clarification),200).workOrder;
    assert.equal(asked.status,'clarification_requested');
    assert.equal(expectStatus(await call(owner,'GET',path),200).orders.find((r:{id:string})=>r.id===asked.id).canResolveClarification,true);
    const answer={requestId:randomUUID(),expectedVersion:asked.version,expectedReceiptId:asked.data.receiptId,
      expectedEditionSha256:asked.data.editionSha256,answer:'Use the signed anchor revision already on this order.'};
    const replyTo=path+'/'+asked.id+'/resolve-clarification';
    expectStatus(await call(unassigned,'POST',replyTo,answer),403);
    expectStatus(await call(other,'POST',replyTo,answer),404);
    expectStatus(await call(owner,'POST',otherPath+'/'+asked.id+'/resolve-clarification',answer),404);
    expectStatus(await call(owner,'POST',replyTo,{...answer,dispatchId:first.visit.id}),400);
    expectStatus(await call(owner,'POST',replyTo,{...answer,expectedReceiptId:acknowledged.data.receiptId}),409);
    expectStatus(await call(owner,'POST',replyTo,{...answer,expectedEditionSha256:'0'.repeat(64)}),409);
    const alternated={...answer,requestId:randomUUID()};
    const race=await Promise.all([call(owner,'POST',replyTo,answer),call(owner,'POST',replyTo,alternated)]);
    assert.deepEqual(race.map(r=>r.statusCode).sort(),[201,409],race.map(r=>r.body).join(' / '));
    const successor=race.find(r=>r.statusCode===201)!.json().workOrder;
    const retryAnswer=expectStatus(await call(owner,'POST',replyTo,race[0].statusCode===201?answer:alternated),200);
    assert.equal(retryAnswer.replayed,true);
    assert.equal(retryAnswer.workOrder.id,successor.id);
    assert.equal(successor.data.assigneeId,unassigned.id);
    assert.equal(successor.data.dispatchId,second.visit.id);
    assert.equal(successor.data.previousId,replacement.id);
    assert.equal(successor.data.scope,replacement.data.scope);
    assert.equal(successor.data.clarificationReceiptId,asked.data.receiptId);
    assert.equal(successor.data.clarificationAnswer,answer.answer);
    assert.notEqual(successor.data.editionSha256,replacement.data.editionSha256);
    expectStatus(await call(unassigned,'POST',path+'/'+asked.id+'/respond',{...ack,requestId:randomUUID(),expectedVersion:asked.version}),409);
    expectStatus(await call(staff,'POST',path+'/'+successor.id+'/respond',{...ack,requestId:randomUUID(),expectedVersion:successor.version}),404);
    const seenAck={...ack,requestId:randomUUID(),expectedVersion:successor.version};
    const seen=expectStatus(await call(unassigned,'POST',path+'/'+successor.id+'/respond',seenAck),200).workOrder;
    assert.equal(seen.data.response,'acknowledged');
    const withdraw=path+'/'+seen.id+'/withdraw';
    const requestedWithdrawal={requestId:randomUUID(),expectedVersion:seen.version,expectedEditionSha256:seen.data.editionSha256,
      expectedReceiptId:seen.data.receiptId,reasonCode:'scope_incorrect'};
    expectStatus(await call(unassigned,'POST',withdraw,requestedWithdrawal),403);
    expectStatus(await call(other,'POST',withdraw,requestedWithdrawal),404);
    expectStatus(await call(owner,'POST',withdraw,{...requestedWithdrawal,expectedVersion:seen.version-1}),409);
    expectStatus(await call(owner,'POST',withdraw,{...requestedWithdrawal,expectedReceiptId:null}),409);
    const withdrawal=await Promise.all([call(owner,'POST',withdraw,requestedWithdrawal),call(owner,'POST',withdraw,requestedWithdrawal)]);
    assert.deepEqual(withdrawal.map(r=>r.statusCode).sort(),[200,201]);
    assert.equal(withdrawal[0].json().receipt.id,withdrawal[1].json().receipt.id);
    const withdrawnView=expectStatus(await call(owner,'GET',path),200);
    const withdrawn=withdrawnView.orders.find((r:{id:string})=>r.id===seen.id);
    assert.equal(withdrawn.status,'withdrawn');assert.equal(withdrawn.data.editionSha256,seen.data.editionSha256);
    assert.equal(withdrawn.data.receiptId,seen.data.receiptId);assert.equal(withdrawn.data.dispatchId,second.visit.id);
    assert.equal(withdrawn.data.scope,seen.data.scope);
    assert.ok(!expectStatus(await call(unassigned,'GET',path),200).orders.some((r:{id:string})=>r.id===seen.id));
    assert.ok(withdrawnView.eligible.some((r:{id:string})=>r.id===second.visit.id));
    expectStatus(await call(unassigned,'POST',path+'/'+seen.id+'/respond',seenAck),404);
    const preserved=expectStatus(await call(owner,'GET',path),200).orders.find((r:{id:string})=>r.id===asked.id);
    assert.equal(preserved.data.receiptId,asked.data.receiptId);
    assert.equal(preserved.data.responseNote,clarification.note);
    assert.equal(preserved.data.successorId,successor.id);
    // A returned direction is an explicit capacity/scope response, not clarification or acknowledgment.
    const returnedOrder=expectStatus(await call(owner,'POST',path,{...initial,requestId:randomUUID(),
      title:'Synthetic work order worker cannot accept'}),201).workOrder;
    const returnPath=path+'/'+returnedOrder.id+'/respond';
    const returnInput={requestId:randomUUID(),expectedVersion:returnedOrder.version,decision:'unable_to_accept',
      note:'No available equipment for the requested work.'};
    expectStatus(await call(other,'POST',returnPath,returnInput),404);
    expectStatus(await call(unassigned,'POST',returnPath,returnInput),404);
    expectStatus(await call(staff,'POST',returnPath,{...returnInput,note:''}),409);
    expectStatus(await call(staff,'POST',returnPath,{...returnInput,expectedVersion:returnedOrder.version+1}),409);
    const returnRace=await Promise.all([call(staff,'POST',returnPath,returnInput),call(staff,'POST',returnPath,returnInput)]);
    assert.ok(returnRace.every(r=>r.statusCode===200),returnRace.map(r=>r.body).join(' / '));
    const returned=returnRace[0].json().workOrder;
    assert.equal(returned.status,'unable_to_accept');assert.equal(returned.version,returnedOrder.version+1);
    assert.equal(returned.data.receiptId,returnRace[1].json().workOrder.data.receiptId);
    assert.equal(returned.data.responseNote,returnInput.note);assert.equal(returned.data.respondedBy,staff.id);
    assert.equal(returned.canRespond,false);
    expectStatus(await call(staff,'POST',returnPath,{...returnInput,requestId:randomUUID(),decision:'acknowledged'}),409);
    const managerReturn=expectStatus(await call(owner,'GET',path),200).orders.find((r:{id:string})=>r.id===returned.id);
    assert.equal(managerReturn.canReplace,true);assert.equal(managerReturn.canResolveClarification,false);
    assert.equal(managerReturn.canWithdraw,true);
    const returnReplacement={...initial,requestId:randomUUID(),dispatchId:second.visit.id,expectedVersion:returned.version,
      reason:'Reviewed capacity return; assign a different current worker.',scope:'Check approved revised scope.'};
    const replaceReturned=path+'/'+returned.id+'/replace';
    expectStatus(await call(staff,'POST',replaceReturned,returnReplacement),403);
    await db.update(tenantUserModuleAccess).set({accessLevel:'manager'}).where(and(eq(tenantUserModuleAccess.tenantId,owner.currentTenantId),
      eq(tenantUserModuleAccess.userId,staff.id),eq(tenantUserModuleAccess.moduleId,fixtureModule!.id)));
    try{
      const assignedManager=expectStatus(await call(staff,'GET',path),200);
      assert.ok(assignedManager.eligible.some((r:{id:string})=>r.id===second.visit.id));
      assert.equal(assignedManager.orders.find((r:{id:string})=>r.id===returned.id).canReplace,false);
      expectStatus(await call(staff,'POST',replaceReturned,returnReplacement),403);
    }finally{
      await db.update(tenantUserModuleAccess).set({accessLevel:'user'}).where(and(eq(tenantUserModuleAccess.tenantId,owner.currentTenantId),
        eq(tenantUserModuleAccess.userId,staff.id),eq(tenantUserModuleAccess.moduleId,fixtureModule!.id)));
    }
    expectStatus(await call(owner,'POST',replaceReturned,{...returnReplacement,dispatchId:first.visit.id}),409);
    expectStatus(await call(owner,'POST',replaceReturned,{...returnReplacement,dispatchId:wrong.visit.id}),404);
    expectStatus(await call(owner,'POST',replaceReturned,{...returnReplacement,expectedVersion:returned.version-1}),409);
    const reissued=expectStatus(await call(owner,'POST',replaceReturned,returnReplacement),201).workOrder;
    assert.equal(reissued.status,'issued');assert.equal(reissued.data.previousId,returned.id);
    assert.equal(reissued.data.assigneeId,unassigned.id);assert.equal(reissued.data.receiptId,undefined);
    assert.equal(expectStatus(await call(owner,'POST',replaceReturned,returnReplacement),200).workOrder.id,reissued.id);
    expectStatus(await call(staff,'POST',path+'/'+reissued.id+'/respond',{...ack,requestId:randomUUID(),expectedVersion:reissued.version}),404);
    assert.ok(!expectStatus(await call(staff,'GET',path),200).orders.some((r:{id:string})=>r.id===reissued.id));
    assert.equal(expectStatus(await call(unassigned,'POST',path+'/'+reissued.id+'/respond',
      {...ack,requestId:randomUUID(),expectedVersion:reissued.version}),200).workOrder.status,'acknowledged');
    const returnHistory=expectStatus(await call(owner,'GET',path),200).orders.find((r:{id:string})=>r.id===returned.id);
    assert.equal(returnHistory.status,'superseded');assert.equal(returnHistory.data.receiptId,returned.data.receiptId);
    assert.equal(returnHistory.data.response,'unable_to_accept');assert.equal(returnHistory.data.responseNote,returnInput.note);
    const [savedReturn]=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,owner.currentTenantId),
      eq(moduleWorkflowItems.id,returned.data.receiptId))).limit(1);
    assert.equal(savedReturn.data.decision,'unable_to_accept');assert.equal(savedReturn.data.editionSha256,returnedOrder.data.editionSha256);
    // Both current dispatches remain unchanged; returning/reissuing a direction is not a schedule change.
    for(const original of [first,second])assert.deepEqual(expectStatus(await call(owner,'GET',original.path),200).appointments.find((r:{id:string})=>r.id===original.visit.id),original.visit);
    expectStatus(await call(owner,'PATCH',first.path+'/'+first.visit.id,{action:'cancel',expectedVersion:1,reason:'Synthetic reassignment'}),200);
    assert.deepEqual(expectStatus(await call(staff,'GET',path),200).orders,[]);
    expectStatus(await call(staff,'POST',respond,ack),404);
    const after=expectStatus(await call(owner,'GET',path),200);
    assert.equal(after.orders.length,5);
    assert.ok(!after.eligible.some((x:{id:string})=>x.id===first.visit.id));
    assert.equal(after.orders.find((x:{id:string})=>x.id===issued.id).data.receiptId,acknowledged.data.receiptId);
    const [receipt]=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,owner.currentTenantId),
      eq(moduleWorkflowItems.id,acknowledged.data.receiptId))).limit(1);
    assert.equal(receipt?.data.editionSha256,issued.data.editionSha256);
    const racing=expectStatus(await call(owner,'POST',path,{...initial,requestId:randomUUID(),dispatchId:second.visit.id,
      title:'Independent synthetic direction for withdrawal race'}),201).workOrder;
    const racingPath=path+'/'+racing.id;
    const racingCommand={...requestedWithdrawal,requestId:randomUUID(),expectedVersion:racing.version,
      expectedEditionSha256:racing.data.editionSha256,expectedReceiptId:null};
    const [raceWithdrawal,raceResponse]=await Promise.all([
      call(owner,'POST',racingPath+'/withdraw',racingCommand),
      call(unassigned,'POST',racingPath+'/respond',{...ack,requestId:randomUUID(),expectedVersion:racing.version})
    ]);
    if(raceWithdrawal.statusCode===201)expectStatus(raceResponse,404);
    else{expectStatus(raceWithdrawal,409);expectStatus(raceResponse,200);}
    const unresponded=expectStatus(await call(owner,'POST',path,{...initial,requestId:randomUUID(),dispatchId:second.visit.id,
      title:'Separate native work order awaiting clarification'}),201).workOrder;
    const openQuestion=expectStatus(await call(unassigned,'POST',path+'/'+unresponded.id+'/respond',{...clarification,
      requestId:randomUUID(),expectedVersion:unresponded.version}),200).workOrder;
    expectStatus(await call(owner,'PATCH',second.path+'/'+second.visit.id,{action:'cancel',expectedVersion:1,reason:'Synthetic assignment revoked'}),200);
    expectStatus(await call(owner,'POST',path+'/'+openQuestion.id+'/resolve-clarification',{...answer,requestId:randomUUID(),
      expectedVersion:openQuestion.version,expectedReceiptId:openQuestion.data.receiptId,expectedEditionSha256:openQuestion.data.editionSha256}),404);
    assert.deepEqual(expectStatus(await call(unassigned,'GET',path),200).orders,[]);
    {
      const actualJob=expectStatus(await makeJob('Actual scope completion job'),201),nativePath='/projects/'+actualJob.id+'/crew-dispatch',orderPath='/projects/'+actualJob.id+'/subcontractor-work-orders';
      const m=expectStatus(await add('crew_milestone','Actual synthetic scope',{projectId:actualJob.id,crew:'Roofing',workArea:'Bay 4',start:today,due,blocker:'',completed:'',completionNote:'',proofRef:''}),201);
      const dispatch=expectStatus(await call(owner,'POST',nativePath,{requestId:randomUUID(),milestoneId:m.id,assigneeId:staff.id,startsAt:datetime(-10*60_000),endsAt:datetime(30*60_000),assignmentNote:'Current actual work'}),201).appointment;
      const currentDispatch=expectStatus(await call(staff,'PATCH',nativePath+'/'+dispatch.id,{action:'acknowledge',expectedVersion:dispatch.version}),200).appointment;
      const active=expectStatus(await call(owner,'PATCH','/industry-operations/'+m.id,{expectedVersion:m.version,status:'in_progress'}),200);
      const work=expectStatus(await call(owner,'POST',orderPath,{...initial,requestId:randomUUID(),dispatchId:dispatch.id,title:'Actual assigned work'}),201).workOrder;
      const acknowledged=expectStatus(await call(staff,'POST',orderPath+'/'+work.id+'/respond',{...ack,requestId:randomUUID(),expectedVersion:work.version}),200).workOrder;
      const completion=orderPath+'/'+work.id+'/work-completion';
      expectStatus(await call(unassigned,'GET',completion),404);expectStatus(await call(other,'GET',completion),404);
      const basis=expectStatus(await call(staff,'GET',completion),200);assert.equal(basis.canReport,true);assert.equal(basis.basis.dispatchVersion,currentDispatch.version);assert.equal(basis.basis.milestoneVersion,active.version);
      const report={action:'report',requestId:randomUUID(),expectedBasisSha256:basis.basisSha256,previousReceiptId:null,workOn:today,reference:'SCOPE-PROOF-1',summary:'Installed and checked the specified anchors.'};
      expectStatus(await call(owner,'POST',completion,report),403);expectStatus(await call(staff,'POST',completion,{...report,expectedBasisSha256:'0'.repeat(64)}),409);
      const race=await Promise.all([call(staff,'POST',completion,report),call(staff,'POST',completion,report)]);assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,201]);const first=race[0].json().receipt;assert.deepEqual(race[1].json().receipt,first);
      const review=expectStatus(await call(owner,'GET',completion),200);assert.equal(review.canReview,true);
      const reviewDesk='/subcontractor-completion-reviews';
      expectStatus(await call(staff,'GET',reviewDesk),403);
      expectStatus(await call(unassigned,'GET',reviewDesk),403);
      const queue=await call(owner,'GET',reviewDesk);assert.equal(queue.headers['cache-control'],'private, no-store');
      assert.deepEqual(expectStatus(queue,200).work.map((x:any)=>[x.id,x.projectId,x.receiptId]),[[work.id,actualJob.id,first.id]]);

      const returned={action:'return',requestId:randomUUID(),expectedBasisSha256:review.basisSha256,previousReceiptId:first.id,note:'Need exact verified fastener evidence.'};
      expectStatus(await call(staff,'POST',completion,returned),403);const sentBack=expectStatus(await call(owner,'POST',completion,returned),201).receipt;
      assert.deepEqual(expectStatus(await call(owner,'GET',reviewDesk),200).work,[]);
      expectStatus(await call(staff,'POST',completion,{...report,requestId:randomUUID(),previousReceiptId:sentBack.id}),409);
      const corrected=expectStatus(await call(staff,'POST',completion,{...report,requestId:randomUUID(),previousReceiptId:sentBack.id,reference:'SCOPE-PROOF-2'}),201).receipt;
      assert.equal(expectStatus(await call(owner,'GET',reviewDesk),200).work[0].receiptId,corrected.id);
      const verified=expectStatus(await call(owner,'POST',completion,{...returned,action:'verify',requestId:randomUUID(),previousReceiptId:corrected.id,note:'Independently checked the evidence reference.'}),201).receipt;
      assert.deepEqual(expectStatus(await call(owner,'GET',reviewDesk),200).work,[]);
      const history=expectStatus(await call(staff,'GET',completion),200);assert.deepEqual(history.history.map((r:{id:string})=>r.id),[first.id,sentBack.id,corrected.id,verified.id]);assert.equal(history.canReport,false);
      assert.equal(expectStatus(await call(owner,'GET',orderPath),200).orders[0].version,acknowledged.version);
      const native=expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((r:{id:string})=>r.id===m.id);assert.equal(native.version,active.version);assert.equal(native.status,'in_progress');
      expectStatus(await call(owner,'PATCH',nativePath+'/'+dispatch.id,{action:'cancel',expectedVersion:currentDispatch.version,reason:'Synthetic cancellation after internal report'}),200);
      expectStatus(await call(staff,'GET',completion),404);assert.equal(expectStatus(await call(owner,'GET',completion),200).current,false);
    }
    const batchJobA=expectStatus(await makeJob('Worker daily scope A'),201),batchJobB=expectStatus(await makeJob('Worker daily scope B'),201);
    async function batchWork(projectId:string,title:string,offset:number){
     const m=expectStatus(await add('crew_milestone',title,{projectId,crew:'Synthetic crew',workArea:'Roof bay',start:today,due,blocker:'',completed:'',completionNote:'',proofRef:''}),201);
     const dispatch=expectStatus(await call(owner,'POST','/projects/'+projectId+'/crew-dispatch',{requestId:randomUUID(),milestoneId:m.id,assigneeId:staff.id,startsAt:datetime(offset*h),endsAt:datetime((offset+1)*h),assignmentNote:'Synthetic scheduled work'}),201).appointment;
     return expectStatus(await call(owner,'POST','/projects/'+projectId+'/subcontractor-work-orders',{...initial,requestId:randomUUID(),dispatchId:dispatch.id,title}),201).workOrder;
    }
    const batchA=await batchWork(batchJobA.id,'Current worker scope A',8),batchB=await batchWork(batchJobB.id,'Current worker scope B',10);
    const ownWork='/my-subcontractor-work',current=await call(staff,'GET',ownWork);
    assert.equal(current.headers['cache-control'],'private, no-store');
    assert.deepEqual(expectStatus(current,200).work.map((w:any)=>w.id).sort(),[batchA.id,batchB.id].sort());
    assert.deepEqual(expectStatus(await call(unassigned,'GET',ownWork),200).work,[]);
    assert.deepEqual(expectStatus(await call(other,'GET',ownWork),200).work,[]);
    const batch={requestId:randomUUID(),items:[{id:batchA.id,projectId:batchJobA.id,editionSha256:batchA.data.editionSha256,command:{requestId:randomUUID(),expectedVersion:batchA.version,decision:'acknowledged',note:'Reviewed actual first scope.'}},
     {id:batchB.id,projectId:batchJobB.id,editionSha256:batchB.data.editionSha256,command:{requestId:randomUUID(),expectedVersion:batchB.version,decision:'clarification_requested',note:'Clarify exact fastener requirement.'}}]};
    expectStatus(await call(owner,'POST',ownWork+'/batch',batch),404);
    expectStatus(await call(staff,'POST',ownWork+'/batch',{...batch,items:[batch.items[0],{...batch.items[1],command:{...batch.items[1].command,expectedVersion:batchB.version+1}}]}),409);
    assert.equal(expectStatus(await call(staff,'GET',ownWork),200).work.find((r:any)=>r.id===batchA.id).status,'issued');
    const saved=expectStatus(await call(staff,'POST',ownWork+'/batch',batch),201),batchReplay=expectStatus(await call(staff,'POST',ownWork+'/batch',batch),200);
    assert.deepEqual(saved.receipt,batchReplay.receipt);assert.deepEqual(saved.receipt.items.map((r:any)=>r.status),['acknowledged','clarification_requested']);
    assert.equal(expectStatus(await call(staff,'GET',ownWork),200).work.find((r:any)=>r.id===batchB.id).responseNote,'Clarify exact fastener requirement.');
    const singleJob=expectStatus(await makeJob('Worker single direction'),201),singleOrder=await batchWork(singleJob.id,'Single current work direction',12);
    const single={requestId:randomUUID(),items:[{id:singleOrder.id,projectId:singleJob.id,editionSha256:singleOrder.data.editionSha256,command:{requestId:randomUUID(),expectedVersion:singleOrder.version,decision:'acknowledged',note:'Reviewed my exact single direction.'}}]};
    expectStatus(await call(unassigned,'POST',ownWork+'/batch',single),404);expectStatus(await call(other,'POST',ownWork+'/batch',single),404);
    expectStatus(await call(staff,'POST',ownWork+'/batch',{...single,items:[{...single.items[0],command:{...single.items[0].command,expectedVersion:singleOrder.version+1}}]}),409);
    const singleSaved=expectStatus(await call(staff,'POST',ownWork+'/batch',single),201);assert.equal(singleSaved.receipt.items.length,1);assert.equal(singleSaved.receipt.items[0].id,singleOrder.id);assert.equal(singleSaved.receipt.items[0].version,singleOrder.version+1);
    assert.deepEqual(expectStatus(await call(staff,'POST',ownWork+'/batch',single),200).receipt,singleSaved.receipt);
    const currentSingle=expectStatus(await call(staff,'GET',ownWork),200).work.find((r:any)=>r.id===singleOrder.id);assert.equal(currentSingle.status,'acknowledged');assert.equal(currentSingle.responseNote,single.items[0].command.note);assert.equal(currentSingle.canRespond,false);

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
