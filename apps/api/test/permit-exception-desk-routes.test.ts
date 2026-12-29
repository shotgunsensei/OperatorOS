import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed cross-job desk sorts real deadlines and only reveals own corrections to ordinary staff',async()=>{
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
    const add=(u:Actor,kind:string,title:string,data:Record<string,string>)=>call(u,'POST','/industry-operations',{kind,title,data});
    const asOf='2026-12-13',p={site:'Synthetic exception worksite',owner:'Synthetic contractor',targetDate:'2026-12-23'};
    const project=(u:Actor,title:string)=>add(u,'project',title,p);
    const a=expectStatus(await project(owner,'Synthetic job A'),201);
    const b=expectStatus(await project(owner,'Synthetic job B'),201);
    const outside=expectStatus(await project(other,'Other tenant job'),201);
    const patch=(u:Actor,row:{id:string;version:number},status:string,data:Record<string,string>={})=>
      call(u,'PATCH','/industry-operations/'+row.id,{expectedVersion:row.version,status,data});
    async function correction(u:Actor,jobId:string,worker:string,due:string,reference:string){
      const permit=expectStatus(await add(u,'permit','Synthetic permit',{projectId:jobId,authority:'Synthetic County',
        number:'',nextDate:'2026-12-31',note:''}),201);
      const check=expectStatus(await add(u,'inspection','Synthetic inspection',{permitId:permit.id,date:'2026-12-09',inspector:'',result:''}),201);
      const failure=expectStatus(await add(u,'inspection_attempt','Failure '+reference,{inspectionId:check.id,occurred:'2026-12-09',inspector:'Synthetic',
        outcome:'corrections_required',findings:'Default note not shown',correctionDue:due,reference}),201);
      const baseCorrection='/projects/'+jobId+'/inspection-corrections';
      const c=expectStatus(await call(u,'POST',baseCorrection,{action:'assign',failureId:failure.id,assigneeId:worker,
        instructions:'Sensitive synthetic note not shown'}),201).record;
      return {baseCorrection,c,check,failure};
    }
    const c=await correction(owner,a.id,staff.id,'2026-12-10','REF-ASSIGNED');
    const otherWorker=await correction(owner,b.id,unassigned.id,'2026-12-15','REF-CO-WORKER');
    const separate=await correction(other,outside.id,other.id,'2026-12-09','REF-OTHER-TENANT');
    const proof=expectStatus(await add(staff,'inspection_evidence','Repair reference',{inspectionId:c.check.id,observed:'2026-12-10',
      category:'correction',observation:'Synthetic repair completed',reference:'FIX-1'}),201);
    const submitted=expectStatus(await call(staff,'PATCH',c.baseCorrection+'/'+c.c.id,{action:'submit',evidenceId:proof.id,expectedVersion:c.c.version}),200).record;
    const warranty=async(title:string,due:string)=>expectStatus(await add(owner,'warranty',title,{projectId:b.id,reported:'2026-12-10',due,
      contact:'Do not expose customer phone or identity',note:'Do not expose notes',resolution:''}),201);
    const claim=await warranty('Callback follow-up','2026-12-13');
    const resolved=await warranty('Resolved callback','2026-12-12');
    const scheduled=expectStatus(await patch(owner,resolved,'scheduled'),200);
    expectStatus(await patch(owner,scheduled,'resolved',{resolution:'Synthetic resolution not shown'}),200);
    await warranty('Future callback outside window','2026-12-21');
    const crew=expectStatus(await add(owner,'crew_milestone','Held electrical milestone',{projectId:a.id,crew:'Electrical',workArea:'North hall',
      start:'2026-12-10',due:'2026-12-11',blocker:'',completed:'',completionNote:'',proofRef:''}),201);
    const crewBlocked=expectStatus(await patch(owner,crew,'blocked',{blocker:'Private operational note'}),200);
    const endpoint='/exception-desk?asOf='+asOf;
    const manager=await call(owner,'GET',endpoint);
    assert.equal(manager.headers['cache-control'],'private, no-store');
    const results=expectStatus(manager,200);
    assert.equal(results.manager,true);
    assert.equal(results.through,'2026-12-20');
    assert.deepEqual(results.rows.map((x:{id:string;urgency:string;status:string})=>[x.id,x.urgency,x.status]),[
      [c.c.id,'overdue','submitted'],[crew.id,'overdue','blocked'],[claim.id,'due_today','reported'],[otherWorker.c.id,'due_soon','assigned'],
    ]);
    const byUrgency=async(user:Actor,urgency:string,extra='')=>expectStatus(
      await call(user,'GET',endpoint+'&urgency='+urgency+extra),200).rows.map((row:{id:string})=>row.id);
    assert.deepEqual(await byUrgency(owner,'overdue'),[c.c.id,crew.id]);
    assert.deepEqual(await byUrgency(owner,'due_today'),[claim.id]);
    assert.deepEqual(await byUrgency(owner,'due_soon'),[otherWorker.c.id]);
    assert.deepEqual(await byUrgency(staff,'overdue'),[c.c.id]);
    assert.deepEqual(await byUrgency(staff,'due_today'),[]);
    assert.deepEqual(await byUrgency(staff,'overdue','&kind=crew'),[]);
    assert.deepEqual(await byUrgency(unassigned,'due_soon'),[otherWorker.c.id]);
    expectStatus(await call(owner,'GET',endpoint+'&urgency=unknown'),400);
    expectStatus(await call(owner,'GET',endpoint+'&urgency=due_today&afterDate=2026-12-10&afterRank=1&afterId='+c.c.id),400);
    assert.equal(results.rows[0].jobId,a.id);
    assert.equal(results.rows[0].sourceReference,'REF-ASSIGNED');
    assert.ok(!JSON.stringify(results).match(/customer phone|expose notes|Sensitive synthetic|Private operational|REF-OTHER-TENANT/));
    const own=expectStatus(await call(staff,'GET',endpoint),200);
    assert.equal(own.manager,false);
    assert.deepEqual(own.rows.map((x:{id:string})=>x.id),[c.c.id]);
    assert.equal(own.rows[0].version,submitted.version);
    const ownedCorrections=expectStatus(await call(staff,'GET',c.baseCorrection),200);
    assert.equal(ownedCorrections.records.find((row:{id:string})=>row.id===c.c.id)?.version,own.rows[0].version);
    assert.equal(results.rows.find((row:{id:string})=>row.id===claim.id)?.version,claim.version);
    assert.equal(results.rows.find((row:{id:string})=>row.id===crew.id)?.version,crewBlocked.version);
    assert.deepEqual(expectStatus(await call(staff,'GET',endpoint+'&kind=warranty'),200).rows,[]);
    assert.deepEqual(expectStatus(await call(unassigned,'GET',endpoint),200).rows.map((x:{id:string})=>x.id),[otherWorker.c.id]);
    assert.deepEqual(expectStatus(await call(other,'GET',endpoint),200).rows.map((x:{id:string})=>x.id),[separate.c.id]);
    expectStatus(await call(owner,'GET','/exception-desk?asOf=2026-02-30'),400);
    expectStatus(await call(owner,'GET',endpoint+'&afterDate=2026-12-13'),400);
    const pass=expectStatus(await add(owner,'inspection_attempt','Passing reinspection',{...c.failure.data,occurred:'2026-12-11',
      outcome:'passed',findings:'Verified synthetic repair',correctionDue:'',reference:'PASS-1'}),201);
    expectStatus(await call(owner,'PATCH',c.baseCorrection+'/'+c.c.id,{action:'verify',reinspectionId:pass.id,expectedVersion:submitted.version}),200);
    const verifiedManager=await call(owner,'GET',c.baseCorrection);
    assert.equal(verifiedManager.headers['cache-control'],'private, no-store');
    const verifiedRead=expectStatus(verifiedManager,200);
    assert.deepEqual(verifiedRead.capabilities,{manager:true});
    assert.equal(verifiedRead.records.find((row:{id:string})=>row.id===c.c.id)?.data.reinspectionId,pass.id);
    const workerRead=expectStatus(await call(staff,'GET',c.baseCorrection),200);
    assert.deepEqual(workerRead.capabilities,{manager:false});
    assert.deepEqual(workerRead.records.map((row:{id:string})=>row.id),[c.c.id]);
    expectStatus(await call(other,'GET',c.baseCorrection),404);
    assert.deepEqual(expectStatus(await call(staff,'GET',endpoint),200).rows,[]);
    const current=expectStatus(await call(owner,'GET',endpoint),200);
    assert.equal(current.rows.length,3);

    // Fill only this disposable tenant with enough synthetic milestone deadlines to exercise cursor boundaries.
    await db.insert(moduleWorkflowItems).values(Array.from({length:101},(_,i)=>({
      tenantId:owner.currentTenantId,createdByUserId:owner.id,moduleSlug:'permit-warranty',itemType:'industry_v1:crew_milestone',
      title:'Synthetic paging milestone '+i,status:'scheduled',data:{projectId:a.id,due:'2026-12-12'},
    })));
    const one=expectStatus(await call(owner,'GET',endpoint+'&kind=crew'),200);
    assert.equal(one.rows.length,100);
    assert.ok(one.next);
    const {due,rank,id}=one.next;
    const two=expectStatus(await call(owner,'GET',endpoint+'&kind=crew&afterDate='+due+'&afterRank='+rank+'&afterId='+id),200);
    assert.equal(two.rows.length,2);
    assert.equal(two.next,null);
    assert.equal(new Set([...one.rows,...two.rows].map((row:{id:string})=>row.id)).size,102);
    const overdue=expectStatus(await call(owner,'GET',endpoint+'&kind=crew&urgency=overdue'),200);
    assert.equal(overdue.rows.length,100);assert.ok(overdue.next);
    const tail=await byUrgency(owner,'overdue','&kind=crew&afterDate='+overdue.next.due+'&afterRank='+overdue.next.rank+'&afterId='+overdue.next.id);
    assert.equal(tail.length,2);
    assert.deepEqual(await byUrgency(owner,'due_today'),[claim.id]);
    const scopedPermit=(user:Actor,jobId:string,date:string,title:string)=>add(user,'permit',title,{
      projectId:jobId,authority:'Synthetic authority',number:'',nextDate:date,note:'PRIVATE-DESK-NOTE',
    });
    const duePermit=expectStatus(await scopedPermit(owner,b.id,'2026-12-10','Open permit follow-up'),201);
    const foreignPermit=expectStatus(await scopedPermit(other,outside.id,'2026-12-10','Foreign follow-up'),201);
    const issue=expectStatus(await scopedPermit(owner,a.id,'2026-12-10','Issued permit omitted'),201);
    const filed=expectStatus(await patch(owner,issue,'submitted'),200);
    expectStatus(await patch(owner,filed,'issued',{number:'SYN-ISSUED'}),200);
    await db.insert(moduleWorkflowItems).values({tenantId:owner.currentTenantId,createdByUserId:owner.id,
      moduleSlug:'permit-warranty',itemType:'industry_v1:permit',title:'Impossible calendar date',status:'pending',
      data:{projectId:a.id,nextDate:'2026-02-30'}});
    const permitRows=expectStatus(await call(owner,'GET',endpoint+'&kind=permit&urgency=overdue'),200).rows;
    assert.equal(permitRows.length,1);
    assert.deepEqual(permitRows[0],{id:duePermit.id,jobId:b.id,jobTitle:'Synthetic job B',title:'Open permit follow-up',
      kind:'permit',status:'pending',due:'2026-12-10',sourceReference:null,version:duePermit.version,urgency:'overdue'});
    assert.doesNotMatch(JSON.stringify(permitRows),/PRIVATE-DESK-NOTE|Synthetic authority/);
    assert.deepEqual(expectStatus(await call(staff,'GET',endpoint+'&kind=permit'),200).rows,[]);
    const open=(jobId:string,id:string,version:number,due='2026-12-10')=>
      '/exception-desk/permit/'+jobId+'/'+id+'?version='+version+'&due='+due+'&asOf='+asOf;
    const openPath=open(b.id,duePermit.id,duePermit.version);
    assert.deepEqual(expectStatus(await call(owner,'GET',openPath),200),{id:duePermit.id,jobId:b.id,kind:'permit',version:duePermit.version,due:'2026-12-10'});
    expectStatus(await call(staff,'GET',openPath),404);
    expectStatus(await call(other,'GET',openPath),404);
    expectStatus(await call(owner,'GET',open(a.id,duePermit.id,duePermit.version)),404);
    expectStatus(await call(owner,'GET',open(outside.id,foreignPermit.id,foreignPermit.version)),404);
    expectStatus(await patch(owner,duePermit,'submitted',{nextDate:'2026-12-14'}),200);
    expectStatus(await call(owner,'GET',openPath),409);
    const visit=expectStatus(await add(owner,'inspection','Unrecorded site visit',{permitId:duePermit.id,date:'2026-12-12',inspector:'',result:''}),201);
    const hold=expectStatus(await patch(owner,a,'on_hold',{targetDate:'2026-12-13'}),200);
    const visitRows=expectStatus(await call(owner,'GET',endpoint+'&kind=inspection'),200).rows;
    assert.deepEqual(visitRows.map((r:{id:string;permitId:string})=>[r.id,r.permitId]),[[visit.id,duePermit.id]]);
    assert.deepEqual(expectStatus(await call(owner,'GET',endpoint+'&kind=project'),200).rows.map((r:{id:string})=>r.id),[hold.id]);
    assert.deepEqual(expectStatus(await call(staff,'GET',endpoint+'&kind=inspection'),200).rows,[]);
    const plan={requestId:randomUUID(),sourceId:visit.id,jobId:b.id,kind:'inspection',version:visit.version,due:'2026-12-12',asOf,action:'contact_authority',note:'Confirm actual inspector attendance'};
    const triage='/exception-desk/triage';
    expectStatus(await call(staff,'POST',triage,plan),404);
    expectStatus(await call(other,'POST',triage,plan),409);
    const receipt=expectStatus(await call(owner,'POST',triage,plan),200);
    assert.equal(receipt.note,plan.note);
    assert.deepEqual(expectStatus(await call(owner,'POST',triage,plan),200),receipt);
    expectStatus(await call(owner,'POST',triage,{...plan,note:'Different action note'}),409);
    assert.equal(expectStatus(await call(owner,'GET',triage+'/'+visit.id),200).receipts.length,1);
    assert.equal(expectStatus(await call(other,'GET',triage+'/'+visit.id),200).receipts.length,0);
    expectStatus(await call(staff,'GET',triage+'/'+visit.id),404);
    const {action:_,...followFields}=plan;
    const follow='/exception-desk/followthrough',take={...followFields,requestId:randomUUID(),followDue:new Date(Date.now()+86400000).toISOString().slice(0,10)};
    expectStatus(await call(staff,'POST',follow,take),404);expectStatus(await call(other,'POST',follow,take),409);
    const owned=expectStatus(await call(owner,'POST',follow,take),201);assert.equal(owned.sourceVersion,visit.version);assert.equal(owned.version,1);assert.equal(owned.status,'open');assert.equal(owned.ownedByMe,true);
    assert.deepEqual(expectStatus(await call(owner,'POST',follow,take),200),owned);expectStatus(await call(owner,'POST',follow,{...take,requestId:randomUUID()}),409);
    expectStatus(await call(staff,'GET',follow),404);assert.deepEqual(expectStatus(await call(other,'GET',follow),200).work,[]);
    assert.equal(expectStatus(await call(owner,'GET',follow),200).work[0].id,owned.id);
    const revisePath=follow+'/'+owned.id+'/revisions',revise={requestId:randomUUID(),expectedVersion:owned.version,expectedFollowDue:owned.followDue,expectedNote:owned.note,followDue:new Date(Date.now()+2*86400000).toISOString().slice(0,10),note:'Check actual updated crew availability',reason:'Original internal follow-up must wait for current records.'};
    expectStatus(await call(staff,'POST',revisePath,revise),404);expectStatus(await call(other,'POST',revisePath,revise),404);
    expectStatus(await call(owner,'POST',revisePath,{...revise,expectedVersion:owned.version+1}),409);
    const revised=expectStatus(await call(owner,'POST',revisePath,revise),201).receipt;
    assert.equal(revised.version,owned.version+1);assert.equal(revised.sourceVersion,visit.version);assert.equal(revised.sourceDue,visit.data.date);
    assert.deepEqual(expectStatus(await call(owner,'GET',revisePath+'/'+revise.requestId),200).receipt,revised);
    assert.deepEqual(expectStatus(await call(owner,'POST',revisePath,revise),200).receipt,revised);
    expectStatus(await call(owner,'POST',revisePath,{...revise,note:'Different revised action'}),409);
    expectStatus(await call(other,'GET',revisePath+'/'+revise.requestId),404);
    const currentOwned=expectStatus(await call(owner,'GET',follow),200).work[0];
    assert.equal(currentOwned.followDue,revise.followDue);assert.equal(currentOwned.note,revise.note);assert.equal(currentOwned.planRevisions[0].previousNote,owned.note);
    const sourceBefore=expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((r:any)=>r.id===visit.id);
    assert.equal(sourceBefore.version,visit.version);assert.equal(sourceBefore.data.date,visit.data.date);assert.equal(sourceBefore.status,visit.status);
    expectStatus(await patch(owner,visit,'passed',{result:'Confirmed completed on site'}),200);
    expectStatus(await call(owner,'POST',revisePath,{...revise,requestId:randomUUID(),expectedVersion:currentOwned.version,expectedFollowDue:currentOwned.followDue,expectedNote:currentOwned.note,note:'Changed again after native completion'}),409);
    const finish={action:'complete',expectedVersion:currentOwned.version,outcome:'Reviewed actual internal attendance notes'};
    expectStatus(await call(staff,'PATCH',follow+'/'+owned.id,finish),404);expectStatus(await call(other,'PATCH',follow+'/'+owned.id,finish),404);
    const completed=expectStatus(await call(owner,'PATCH',follow+'/'+owned.id,finish),200);assert.equal(completed.status,'completed');assert.equal(completed.version,currentOwned.version+1);assert.equal(completed.outcome,finish.outcome);
    assert.deepEqual(expectStatus(await call(owner,'PATCH',follow+'/'+owned.id,finish),200),completed);expectStatus(await call(owner,'PATCH',follow+'/'+owned.id,{...finish,outcome:'Different result'}),409);
    const finalFollow=expectStatus(await call(owner,'GET',follow),200);assert.deepEqual(finalFollow.work,[]);assert.equal(finalFollow.history[0].id,owned.id);
    assert.equal(expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((r:any)=>r.id===visit.id).status,'passed');

    assert.deepEqual(expectStatus(await call(owner,'GET',endpoint+'&kind=inspection'),200).rows,[]);
    expectStatus(await call(owner,'POST',triage,{...plan,requestId:randomUUID()}),409);
    assert.equal(expectStatus(await call(owner,'GET',triage),200).receipts[0].id,receipt.id);
    const freshCapturePath=otherWorker.baseCorrection+'/'+otherWorker.c.id+'/capture-and-submit';
    const capture={requestId:randomUUID(),expectedVersion:otherWorker.c.version,inspectionId:otherWorker.check.id,failureId:otherWorker.failure.id,title:'Actual fresh repair reference',category:'correction',observed:'2026-12-10',reference:'ACTUAL-REFERENCE-NEW',observation:'Recorded actual synthetic corrective work',confirmedActualReference:true};
    expectStatus(await call(owner,'POST',freshCapturePath,capture),404);expectStatus(await call(staff,'POST',freshCapturePath,capture),404);expectStatus(await call(other,'POST',freshCapturePath,capture),404);
    expectStatus(await call(unassigned,'POST',freshCapturePath,{...capture,expectedVersion:capture.expectedVersion+1}),409);
    expectStatus(await call(unassigned,'POST',freshCapturePath,{...capture,observed:'2026-12-01'}),409);
    assert.equal(expectStatus(await call(owner,'GET','/industry-operations'),200).records.filter((r:any)=>r.data.reference===capture.reference).length,0);
    const actualCapture=expectStatus(await call(unassigned,'POST',freshCapturePath,capture),201).receipt;
    assert.equal(actualCapture.status,'submitted');assert.equal(actualCapture.version,capture.expectedVersion+1);assert.equal(actualCapture.reference,capture.reference);assert.equal(actualCapture.evidenceVersion,1);
    assert.deepEqual(expectStatus(await call(unassigned,'POST',freshCapturePath,capture),200).receipt,actualCapture);
    expectStatus(await call(unassigned,'POST',freshCapturePath,{...capture,reference:'DIFFERENT-REFERENCE'}),409);
    const savedCapture=expectStatus(await call(owner,'GET','/industry-operations'),200).records.filter((r:any)=>r.data.reference===capture.reference);assert.equal(savedCapture.length,1);assert.equal(savedCapture[0].id,actualCapture.evidenceId);assert.equal(savedCapture[0].kind,'inspection_evidence');
    const readCapture=expectStatus(await call(unassigned,'GET',otherWorker.baseCorrection),200).records.find((r:any)=>r.id===otherWorker.c.id);assert.equal(readCapture.status,'submitted');assert.equal(readCapture.data.evidenceId,actualCapture.evidenceId);assert.equal(readCapture.data.privateFile,undefined);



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
