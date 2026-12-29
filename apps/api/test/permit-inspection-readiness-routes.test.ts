import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed internal readiness distinguishes supervisor review from actual inspection attempts',async()=>{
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
    const project=expectStatus(await add('project','Synthetic closeout job',data),201);
    const neighborJob=expectStatus(await add('project','Different job',data),201);
    const correctionPath='/projects/'+project.id+'/inspection-corrections';
    const step=(id:string,version:number,status:string,changes:Record<string,string>={})=>
      call(owner,'PATCH','/industry-operations/'+id,{expectedVersion:version,status,data:changes});
    const permit=expectStatus(await add('permit','Synthetic permit',{projectId:project.id,authority:'Synthetic jurisdiction',number:'',nextDate:'2026-12-01',note:''}),201);
    const sent=expectStatus(await step(permit.id,permit.version,'submitted'),200);
    const issued=expectStatus(await step(permit.id,sent.version,'issued',{number:'PERMIT-23'}),200);
    const inspection=expectStatus(await add('inspection','Synthetic inspection',{permitId:permit.id,date:'2026-12-01',inspector:'',result:''}),201);
    const failData={inspectionId:inspection.id,occurred:'2026-12-01',inspector:'Synthetic inspector',outcome:'corrections_required',
      findings:'Repair the equipment bracket',correctionDue:'2026-12-05',reference:'SYN-FAILED'};
    const failed=expectStatus(await add('inspection_attempt','Synthetic failed visit',failData),201);
    const readiness='/projects/'+project.id+'/inspections/'+inspection.id+'/internal-readiness';
    expectStatus(await call(owner,'GET',readiness),200);
    assert.equal(expectStatus(await call(owner,'GET',readiness),200).state,'assignment_required');
    expectStatus(await call(staff,'GET',readiness),404);
    expectStatus(await call(other,'GET',readiness),404);
    expectStatus(await call(owner,'GET','/projects/'+neighborJob.id+'/inspections/'+inspection.id+'/internal-readiness'),404);
    const created=expectStatus(await call(owner,'POST',correctionPath,{action:'assign',failureId:failed.id,assigneeId:staff.id,instructions:'Secure bracket'}),201).record;
    assert.equal(expectStatus(await call(owner,'GET',readiness),200).state,'proof_required');
    const proofData={inspectionId:inspection.id,observed:'2026-12-02',category:'correction',observation:'Synthetic repair complete',reference:'SYN-PROOF'};
    const falseProof=expectStatus(await add('inspection_evidence','Evidence by wrong actor',proofData),201);
    const ownDesk='/my-correction-work',deskBefore=await call(staff,'GET',ownDesk);
    assert.equal(deskBefore.headers['cache-control'],'private, no-store');
    assert.deepEqual(expectStatus(deskBefore,200).work.map((r:any)=>[r.id,r.status,r.proof.length]),[[created.id,'assigned',0]]);
    assert.deepEqual(expectStatus(await call(owner,'GET',ownDesk),200).work,[]);
    assert.deepEqual(expectStatus(await call(other,'GET',ownDesk),200).work,[]);
    const action=(evidenceId:string)=>({action:'submit',expectedVersion:created.version,evidenceId});
    expectStatus(await call(staff,'PATCH',correctionPath+'/'+created.id,action(falseProof.id)),409);
    const proof=expectStatus(await call(staff,'POST','/industry-operations',{kind:'inspection_evidence',title:'Worker repair proof',data:proofData}),201);
    assert.deepEqual(expectStatus(await call(staff,'GET',ownDesk),200).work[0].proof.map((p:any)=>p.id),[proof.id]);
    const submitted=expectStatus(await call(staff,'PATCH',correctionPath+'/'+created.id,action(proof.id)),200).record;
    const deskSubmitted=expectStatus(await call(staff,'GET',ownDesk),200).work[0];
    assert.equal(deskSubmitted.version,submitted.version);assert.equal(deskSubmitted.submittedEvidenceId,proof.id);assert.equal(deskSubmitted.submittedByMe,true);

    assert.equal(submitted.data.submittedBy,staff.id);
    const managerDesk='/correction-review-work',managerQueue=await call(owner,'GET',managerDesk);
    assert.equal(managerQueue.headers['cache-control'],'private, no-store');
    assert.deepEqual(expectStatus(managerQueue,200).work.map((r:any)=>[r.id,r.proof.id,r.passes.length]),[[created.id,proof.id,0]]);
    expectStatus(await call(staff,'GET',managerDesk),404);
    assert.deepEqual(expectStatus(await call(other,'GET',managerDesk),200).work,[]);

    const preview=expectStatus(await call(owner,'GET',readiness),200);
    assert.equal(preview.state,'reviewable');
    assert.equal(preview.proof.reference,'SYN-PROOF');
    const confirm={requestId:randomUUID(),expectedSha256:preview.sha256,checks:{failureScope:true,proofMatches:true,correctionAddressed:true},
      note:'Reviewed bracket findings against the repair reference.'};
    expectStatus(await call(staff,'POST',readiness,confirm),403);
    expectStatus(await call(owner,'POST',readiness,{...confirm,expectedSha256:'0'.repeat(64)}),409);
    expectStatus(await call(owner,'POST',readiness,{...confirm,checks:{...confirm.checks,proofMatches:false}}),400);
    const receipt=expectStatus(await call(owner,'POST',readiness,confirm),201).receipt;
    assert.equal(receipt.reviewerId,owner.id);
    assert.equal(receipt.proofId,proof.id);
    assert.equal(receipt.sourceSha256,preview.sha256);
    assert.equal(expectStatus(await call(owner,'POST',readiness,confirm),200).receipt.id,receipt.id);
    expectStatus(await call(owner,'POST',readiness,{...confirm,requestId:randomUUID()}),409);
    assert.equal(expectStatus(await call(owner,'GET',readiness),200).current.id,receipt.id);
    const withdrawPath=readiness+'/'+receipt.id+'/withdraw';
    const withdrawalInput={requestId:randomUUID(),expectedSha256:preview.sha256,reasonCode:'wrong_repair_reference'};
    expectStatus(await call(staff,'POST',withdrawPath,withdrawalInput),403);
    expectStatus(await call(other,'POST',withdrawPath,withdrawalInput),404);
    expectStatus(await call(owner,'POST',withdrawPath,{...withdrawalInput,expectedSha256:'0'.repeat(64)}),409);
    const revoked=await Promise.all([call(owner,'POST',withdrawPath,withdrawalInput),call(owner,'POST',withdrawPath,withdrawalInput)]);
    assert.deepEqual(revoked.map(r=>r.statusCode).sort(),[200,201]);
    const withdrawn=expectStatus(await call(owner,'GET',readiness),200);
    assert.equal(withdrawn.current,null);
    assert.equal(withdrawn.sha256,preview.sha256);
    assert.equal(withdrawn.withdrawal.originalReceiptId,receipt.id);
    assert.equal(withdrawn.history[0].id,receipt.id);
    expectStatus(await call(owner,'POST',readiness,{...confirm,requestId:randomUUID()}),409);
    const unchangedCorrection=expectStatus(await call(staff,'GET',correctionPath),200).records[0];
    assert.equal(unchangedCorrection.version,submitted.version);
    assert.equal(unchangedCorrection.status,'submitted');
    expectStatus(await step(issued.id,issued.version,'issued',{note:'Synthetic Permit administrative note only'}),200);
    const metadataRefresh=expectStatus(await call(owner,'GET',readiness),200);
    assert.equal(metadataRefresh.state,'reviewable');
    assert.notEqual(metadataRefresh.sha256,preview.sha256);
    assert.equal(metadataRefresh.proof.reference,preview.proof.reference);
    assert.equal(metadataRefresh.current,null);
    assert.equal(metadataRefresh.withdrawal.originalReceiptId,receipt.id);
    expectStatus(await call(owner,'POST',readiness,{...confirm,expectedSha256:metadataRefresh.sha256,requestId:randomUUID()}),409);
    assert.equal(expectStatus(await call(owner,'POST',withdrawPath,withdrawalInput),200).withdrawal.id,metadataRefresh.withdrawal.id);
    const unchanged=expectStatus(await call(owner,'GET','/industry-operations'),200);
    assert.ok(JSON.stringify(unchanged).includes('SYN-FAILED'));
    const earlierAlternative=expectStatus(await call(staff,'POST','/industry-operations',{kind:'inspection_evidence',title:'Earlier worker alternative',
      data:{...proofData,reference:'SYN-OLD-ALTERNATIVE'}}),201);
    const correction=correctionPath+'/'+created.id;
    const returnedInput={action:'return',requestId:randomUUID(),expectedVersion:submitted.version,expectedEvidenceId:proof.id,
      expectedEvidenceVersion:proof.version,reason:'The recorded reference needs a clearer repair document.'};
    expectStatus(await call(staff,'PATCH',correction,returnedInput),403);
    expectStatus(await call(other,'PATCH',correction,returnedInput),404);
    expectStatus(await call(owner,'PATCH','/projects/'+neighborJob.id+'/inspection-corrections/'+created.id,returnedInput),404);
    expectStatus(await call(owner,'PATCH',correction,{...returnedInput,expectedEvidenceVersion:proof.version+1}),409);
    const raced=await Promise.all([call(owner,'PATCH',correction,returnedInput),call(owner,'PATCH',correction,returnedInput)]);
    assert.deepEqual(raced.map(r=>r.statusCode),[200,200]);
    const current=raced[0].json().record;
    assert.equal(current.returned.id,raced[1].json().record.returned.id);
    assert.equal(current.status,'assigned');assert.equal(current.data.evidenceId,undefined);
    assert.deepEqual(expectStatus(await call(owner,'GET',managerDesk),200).work,[]);

    assert.equal(current.data.due,created.data.due);
    const returned=expectStatus(await call(staff,'GET',correctionPath),200).records[0];
    assert.equal(returned.returns[0].evidenceId,proof.id);
    assert.equal(returned.returns[0].reason,returnedInput.reason);
    assert.equal(returned.data.assigneeId,staff.id);
    assert.doesNotMatch(JSON.stringify(returned.returns),/managerId|submittedAt|evidenceSha256/);
    const afterReturn=expectStatus(await call(owner,'GET',readiness),200);
    assert.equal(afterReturn.state,'proof_required');assert.equal(afterReturn.current,null);assert.equal(afterReturn.history[0].id,receipt.id);
    expectStatus(await call(staff,'PATCH',correction,{action:'submit',expectedVersion:current.version,evidenceId:proof.id}),409);
    expectStatus(await call(staff,'PATCH',correction,{action:'submit',expectedVersion:current.version,evidenceId:earlierAlternative.id}),409);
    assert.deepEqual(expectStatus(await call(staff,'GET',ownDesk),200).work[0].proof,[]);
    const replacement=expectStatus(await call(staff,'POST','/industry-operations',{kind:'inspection_evidence',title:'Worker repair proof revision',
      data:{...proofData,reference:'SYN-REVISED-PROOF'}}),201);
    assert.deepEqual(expectStatus(await call(staff,'GET',ownDesk),200).work[0].proof.map((p:any)=>p.id),[replacement.id]);
    const reconsider=expectStatus(await call(staff,'PATCH',correction,{action:'submit',expectedVersion:current.version,evidenceId:replacement.id}),200).record;
    assert.equal(reconsider.data.evidenceId,replacement.id);
    assert.deepEqual(expectStatus(await call(owner,'GET',managerDesk),200).work.map((r:any)=>r.proof.id),[replacement.id]);

    assert.equal(expectStatus(await call(owner,'GET',readiness),200).proof.reference,'SYN-REVISED-PROOF');
    const readyAgain=expectStatus(await call(owner,'GET',readiness),200);
    const reverified=expectStatus(await call(owner,'POST',readiness,{...confirm,requestId:randomUUID(),expectedSha256:readyAgain.sha256}),201).receipt;
    assert.equal(reverified.proofId,replacement.id);
    const reviewedAgain=expectStatus(await call(owner,'GET',readiness),200);
    assert.equal(reviewedAgain.current.id,reverified.id);
    assert.ok(reviewedAgain.history.some((entry:{id:string})=>entry.id===receipt.id));
    const originals=expectStatus(await call(owner,'GET','/industry-operations'),200).records;
    assert.deepEqual(originals.find((r:{id:string})=>r.id===proof.id),proof);
    assert.deepEqual(originals.find((r:{id:string})=>r.id===failed.id),failed);
    const newFailure=expectStatus(await add('inspection_attempt','New failure',{...failData,occurred:'2026-12-04',correctionDue:'2026-12-06',reference:'SYN-NEW-FAILED'}),201);
    const later=expectStatus(await call(owner,'GET',readiness),200);
    assert.equal(later.state,'assignment_required');
    assert.equal(later.failure.id,newFailure.id);
    assert.equal(later.current,null);
    assert.equal(later.history[0].id,reverified.id);
    assert.ok(later.history.some((entry:{id:string})=>entry.id===receipt.id));
    expectStatus(await call(owner,'POST',readiness,{...confirm,requestId:randomUUID()}),409);
    const nextAccount=await createTestUser();actors.push(nextAccount);
    const nextWorker={...nextAccount,currentTenantId:owner.currentTenantId};
    await db.insert(tenantUsers).values({tenantId:owner.currentTenantId,userId:nextWorker.id,role:'member'});
    await db.insert(tenantUserModuleAccess).values({tenantId:owner.currentTenantId,userId:nextWorker.id,moduleId:fixtureModule.id,accessLevel:'user'});
    const newCorrection=expectStatus(await call(owner,'POST',correctionPath,{action:'assign',failureId:newFailure.id,
      assigneeId:staff.id,instructions:'Keep the failed visit and original due date'}),201).record;
    const newPath=correctionPath+'/'+newCorrection.id;
    const laterProof={...proofData,observed:'2026-12-05',reference:'SYN-SECOND-OLD'};
    const originalProof=expectStatus(await call(staff,'POST','/industry-operations',{kind:'inspection_evidence',
      title:'Earlier assigned worker evidence',data:laterProof}),201);
    const submittedSecond=expectStatus(await call(staff,'PATCH',newPath,{action:'submit',expectedVersion:newCorrection.version,
      evidenceId:originalProof.id}),200).record;
    const handoff={action:'reassign',requestId:randomUUID(),expectedVersion:submittedSecond.version,expectedAssigneeId:staff.id,
      assigneeId:nextWorker.id,reason:'Original worker is no longer available.'};
    expectStatus(await call(owner,'PATCH',newPath,handoff),409);
    const justReturned=expectStatus(await call(owner,'PATCH',newPath,{action:'return',requestId:randomUUID(),expectedVersion:submittedSecond.version,
      expectedEvidenceId:originalProof.id,expectedEvidenceVersion:originalProof.version,reason:'Manager returns repair proof before transferring it.'}),200).record;
    const command={...handoff,expectedVersion:justReturned.version};
    expectStatus(await call(staff,'PATCH',newPath,command),403);
    expectStatus(await call(other,'PATCH',newPath,command),404);
    expectStatus(await call(owner,'PATCH',newPath,{...command,assigneeId:other.id}),409);
    expectStatus(await call(owner,'PATCH',newPath,{...command,assigneeId:staff.id}),409);
    expectStatus(await call(owner,'PATCH',newPath,{...command,expectedVersion:submittedSecond.version}),409);
    expectStatus(await call(owner,'PATCH',newPath,{...command,expectedAssigneeId:other.id}),409);
    await db.update(tenantUsers).set({role:'viewer'}).where(and(eq(tenantUsers.tenantId,owner.currentTenantId),eq(tenantUsers.userId,nextWorker.id)));
    expectStatus(await call(owner,'PATCH',newPath,command),409);
    await db.update(tenantUsers).set({role:'member'}).where(and(eq(tenantUsers.tenantId,owner.currentTenantId),eq(tenantUsers.userId,nextWorker.id)));
    const preTransfer=expectStatus(await call(nextWorker,'POST','/industry-operations',{kind:'inspection_evidence',
      title:'Replacement recorded before handoff',data:{...laterProof,reference:'SYN-BEFORE-HANDOFF'}}),201);
    const transfer=await Promise.all([call(owner,'PATCH',newPath,command),call(owner,'PATCH',newPath,command)]);
    const [transferred,replayed]=transfer.map(r=>expectStatus(r,200).record);
    assert.equal(transferred.version,justReturned.version+1);
    assert.deepEqual(transferred,replayed);
    assert.equal(transferred.data.assigneeId,nextWorker.id);
    assert.equal(transferred.data.due,newCorrection.data.due);
    assert.equal(transferred.data.failureId,newFailure.id);
    assert.equal(transferred.data.lastReturnId,justReturned.data.lastReturnId);
    assert.equal(transferred.status,'assigned');
    const handoffEvents=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,owner.currentTenantId),
      eq(activityFeed.action,'permit_inspection_correction_reassigned')));
    assert.equal(handoffEvents.length,1);
    assert.equal(expectStatus(await call(staff,'GET',correctionPath),200).records.some((r:{id:string})=>r.id===newCorrection.id),false);
    const seen=expectStatus(await call(nextWorker,'GET',correctionPath),200).records.find((r:{id:string})=>r.id===newCorrection.id);
    assert.equal(seen.canSubmit,true);
    assert.doesNotMatch(JSON.stringify(seen),/Original worker is no longer available/);
    expectStatus(await call(staff,'PATCH',newPath,{action:'submit',expectedVersion:transferred.version,evidenceId:originalProof.id}),404);
    expectStatus(await call(nextWorker,'PATCH',newPath,{action:'submit',expectedVersion:transferred.version,evidenceId:preTransfer.id}),409);
    const afterTransfer=expectStatus(await call(nextWorker,'POST','/industry-operations',{kind:'inspection_evidence',
      title:'Replacement recorded after handoff',data:{...laterProof,reference:'SYN-AFTER-HANDOFF'}}),201);
    const submittedAfter=expectStatus(await call(nextWorker,'PATCH',newPath,{action:'submit',expectedVersion:transferred.version,evidenceId:afterTransfer.id}),200).record;
    assert.equal(submittedAfter.data.submittedBy,nextWorker.id);
    assert.equal(submittedAfter.data.evidenceId,afterTransfer.id);
    expectStatus(await call(owner,'PATCH',newPath,command),409);
    const anotherReturn=expectStatus(await call(owner,'PATCH',newPath,{action:'return',requestId:randomUUID(),expectedVersion:submittedAfter.version,
      expectedEvidenceId:afterTransfer.id,expectedEvidenceVersion:afterTransfer.version,reason:'The replacement worker must add one new attachment reference.'}),200).record;
    assert.equal(anotherReturn.data.lastReassignmentId,transferred.data.lastReassignmentId);
    expectStatus(await call(nextWorker,'PATCH',newPath,{action:'submit',expectedVersion:anotherReturn.version,evidenceId:afterTransfer.id}),409);
    const finalProof=expectStatus(await call(nextWorker,'POST','/industry-operations',{kind:'inspection_evidence',title:'Reference after independent return',
      data:{...laterProof,reference:'SYN-RENEWED-REFERENCE'}}),201);
    const finalSubmission=expectStatus(await call(nextWorker,'PATCH',newPath,{action:'submit',expectedVersion:anotherReturn.version,evidenceId:finalProof.id}),200).record;
    assert.equal(finalSubmission.data.failureId,newFailure.id);
    assert.equal(finalSubmission.data.due,newCorrection.data.due);
    const authority=expectStatus(await call(owner,'GET','/industry-operations'),200).records;
    assert.deepEqual(authority.find((row:{id:string})=>row.id===newFailure.id),newFailure);
    assert.deepEqual(authority.find((row:{id:string})=>row.id===originalProof.id),originalProof);
    const scheduledDay=new Date().toISOString().slice(0,10);
    const scheduled=expectStatus(await add('inspection','Scheduled electrical site readiness',{permitId:permit.id,date:scheduledDay,inspector:'',result:''}),201);
    const planPath='/projects/'+project.id+'/inspections/'+scheduled.id+'/preinspection-plan';
    const scheduledHead=expectStatus(await call(owner,'GET',planPath),200);assert.equal(scheduledHead.head.canPrepare,true);
    expectStatus(await call(staff,'GET',planPath),404);expectStatus(await call(other,'GET',planPath),404);
    const templateInput={requestId:randomUUID(),templateId:null,expectedVersion:0,title:'Electrical readiness',trade:'Electrical',requirements:[{label:'Panel photo reference',category:'photo_reference'},{label:'Test report reference',category:'report_reference'}]};
    const template=expectStatus(await call(owner,'POST',planPath+'/templates',templateInput),201).template;
    assert.deepEqual(expectStatus(await call(owner,'POST',planPath+'/templates',templateInput),200).template,template);
    const successor=expectStatus(await call(owner,'POST',planPath+'/templates',{...templateInput,requestId:randomUUID(),templateId:template.id,expectedVersion:1,requirements:[...template.requirements,{label:'Field notes',category:'field_note'}]}),201).template;
    assert.equal(successor.version,2);
    const planInput={requestId:randomUUID(),templateId:template.id,templateVersion:template.version,templateSha256:template.sha256,expectedInspectionVersion:scheduledHead.head.inspectionVersion,expectedPermitVersion:scheduledHead.head.permitVersion,previousPlanId:null};
    expectStatus(await call(owner,'POST',planPath,{...planInput,expectedInspectionVersion:999}),409);
    const planned=expectStatus(await call(owner,'POST',planPath,planInput),201).plan;
    assert.equal(expectStatus(await call(owner,'POST',planPath,planInput),200).plan.id,planned.id);
    const photo=expectStatus(await add('inspection_evidence','Actual panel photo reference',{inspectionId:scheduled.id,observed:scheduledDay,category:'photo_reference',observation:'Recorded panel photo reference',reference:'SYN-PANEL-01'}),201);
    const report=expectStatus(await add('inspection_evidence','Actual test report reference',{inspectionId:scheduled.id,observed:scheduledDay,category:'report_reference',observation:'Recorded test report reference',reference:'SYN-REPORT-01'}),201);
    const source=(i:number,r:{id:string;version:number})=>({requirementIndex:i,evidenceId:r.id,evidenceVersion:r.version});
    const prep={requestId:randomUUID(),planId:planned.id,planSha256:planned.sha256,evidence:[source(0,photo),source(1,report)],note:'Reviewed recorded panel and report references'};
    expectStatus(await call(owner,'POST',planPath+'/prepare',{...prep,evidence:[source(0,photo)]}),409);
    expectStatus(await call(owner,'POST',planPath+'/prepare',{...prep,evidence:[source(0,report),source(1,photo)]}),409);
    expectStatus(await call(owner,'POST',planPath+'/prepare',{...prep,evidence:[source(0,photo),source(1,originalProof)]}),409);
    const prepared=expectStatus(await call(owner,'POST',planPath+'/prepare',prep),201).preparation;
    assert.equal(prepared.facts.evidence[0].source.reference,'SYN-PANEL-01');
    const decision={requestId:randomUUID(),planId:planned.id,preparationId:prepared.id,preparationSha256:prepared.sha256,decision:'accept',note:'Checked exact references independently'};
    expectStatus(await call(owner,'POST',planPath+'/decision',decision),409);
    await db.update(tenantUserModuleAccess).set({accessLevel:'manager'}).where(and(eq(tenantUserModuleAccess.tenantId,owner.currentTenantId),eq(tenantUserModuleAccess.userId,nextWorker.id),eq(tenantUserModuleAccess.moduleId,fixtureModule.id)));
    assert.equal(expectStatus(await call(nextWorker,'GET',planPath),200).current.canReview,true);
    const prepReturned=expectStatus(await call(nextWorker,'POST',planPath+'/decision',{...decision,decision:'return',note:'Need corrected panel evidence reference'}),201).decision;
    assert.equal(prepReturned.facts.decision,'return');
    const replacementPlan=expectStatus(await call(owner,'POST',planPath,{...planInput,requestId:randomUUID(),previousPlanId:planned.id}),201).plan;
    const replacementPrep={...prep,requestId:randomUUID(),planId:replacementPlan.id,planSha256:replacementPlan.sha256};
    expectStatus(await call(owner,'POST',planPath+'/prepare',replacementPrep),409);
    const freshPhoto=expectStatus(await add('inspection_evidence','Corrected actual panel reference',{inspectionId:scheduled.id,observed:scheduledDay,category:'photo_reference',observation:'Corrected photo reference after review',reference:'SYN-PANEL-02'}),201);
    const nextPrep=expectStatus(await call(owner,'POST',planPath+'/prepare',{...replacementPrep,evidence:[source(0,freshPhoto),source(1,report)]}),201).preparation;
    const finalDecision={...decision,requestId:randomUUID(),planId:replacementPlan.id,preparationId:nextPrep.id,preparationSha256:nextPrep.sha256};
    const signed=await Promise.all([call(nextWorker,'POST',planPath+'/decision',finalDecision),call(nextWorker,'POST',planPath+'/decision',finalDecision)]);
    assert.deepEqual(signed.map(r=>r.statusCode).sort(),[200,201]);const acceptedPlan=signed[0].json().decision;
    assert.deepEqual(signed[1].json().decision,acceptedPlan);
    assert.equal(expectStatus(await call(owner,'GET',planPath),200).current.decision.facts.decision,'accept');
    assert.deepEqual(expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((r:{id:string})=>r.id===scheduled.id),scheduled);
    const real=expectStatus(await add('inspection_attempt','Actual scheduled authority visit',{inspectionId:scheduled.id,occurred:scheduledDay,inspector:'Synthetic inspector',outcome:'passed',findings:'Actual recorded pass',correctionDue:'',reference:'SYN-AUTHORITY-PASS'}),201);
    const historical=expectStatus(await call(owner,'GET',planPath),200);assert.equal(historical.head.canPrepare,false);assert.equal(historical.current.current,false);assert.equal(historical.current.decision.id,acceptedPlan.id);
    assert.deepEqual(expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((r:{id:string})=>r.id===real.id),real);

    const secondPermit=expectStatus(await add('permit','Synthetic second job permit',{projectId:neighborJob.id,authority:'Synthetic jurisdiction',number:'',nextDate:scheduledDay,note:''}),201);
    const secondSent=expectStatus(await step(secondPermit.id,secondPermit.version,'submitted'),200);
    expectStatus(await step(secondPermit.id,secondSent.version,'issued',{number:'SYN-SECOND'}),200);
    const planning='/preinspection-planning-work';
    const planA=expectStatus(await add('inspection','Unplanned east inspection',{permitId:permit.id,date:scheduledDay,inspector:'',result:''}),201);
    const planB=expectStatus(await add('inspection','Unplanned west inspection',{permitId:secondPermit.id,date:scheduledDay,inspector:'',result:''}),201);
    expectStatus(await call(staff,'GET',planning),404);
    const privatePlanning=await call(owner,'GET',planning);assert.equal(privatePlanning.headers['cache-control'],'private, no-store');
    const available=expectStatus(privatePlanning,200);
    assert.ok(available.templates.some((t:any)=>t.id===successor.id&&t.version===successor.version));
    assert.ok(!available.templates.some((t:any)=>t.id===template.id&&t.version===template.version));
    const group=[planA,planB].map(r=>{const row=available.work.find((w:any)=>w.inspectionId===r.id);assert.ok(row);return {projectId:row.projectId,inspectionId:r.id,command:{requestId:randomUUID(),templateId:successor.id,templateVersion:successor.version,templateSha256:successor.sha256,expectedInspectionVersion:row.inspectionVersion,expectedPermitVersion:row.permitVersion,previousPlanId:row.previousPlanId}}});
    const planEnvelope={selections:group,confirmedInternalOnly:true};
    expectStatus(await call(staff,'POST',planning,planEnvelope),404);
    expectStatus(await call(owner,'POST',planning,{...planEnvelope,selections:[group[0],{...group[1],command:{...group[1].command,expectedPermitVersion:999}}]}),409);
    assert.ok(expectStatus(await call(owner,'GET',planning),200).work.some((r:any)=>r.inspectionId===planA.id));
    const plannedGroup=expectStatus(await call(owner,'POST',planning,planEnvelope),201).plans;
    assert.deepEqual(expectStatus(await call(owner,'POST',planning,planEnvelope),200).plans,plannedGroup);
    expectStatus(await call(owner,'POST',planning,{...planEnvelope,selections:[group[0]]}),409);
    assert.ok(!expectStatus(await call(owner,'GET',planning),200).work.some((r:any)=>[planA.id,planB.id].includes(r.inspectionId)));
    for(const [i,item] of group.entries()){
     const native=expectStatus(await call(owner,'GET','/projects/'+item.projectId+'/inspections/'+item.inspectionId+'/preinspection-plan'),200);
     assert.equal(native.current.plan.id,plannedGroup[i].id);assert.equal(native.current.canPrepare,true);assert.equal(native.current.preparation,null);
    }
    const multiPath='/projects/'+group[0].projectId+'/inspections/'+group[0].inspectionId+'/preinspection-plan';
    const retainedPhoto=expectStatus(await add('inspection_evidence','Group preparation actual photo',{inspectionId:planA.id,observed:scheduledDay,category:'photo_reference',observation:'Actual observed panel',reference:'SYN-GROUP-PHOTO'}),201);
    const multi={requestId:randomUUID(),planId:plannedGroup[0].id,planSha256:plannedGroup[0].sha256,note:'Review the three actual readiness references',
      evidence:[source(0,retainedPhoto)],captures:[{requirementIndex:1,title:'Actual test report',observed:scheduledDay,reference:'SYN-GROUP-REPORT',observation:'Actual reviewed report'},
        {requirementIndex:2,title:'Observed site notes',observed:scheduledDay,reference:'SYN-GROUP-NOTES',observation:'Actual observed notes'}],confirmedActualReferences:true};
    expectStatus(await call(staff,'POST',multiPath+'/capture-group-and-prepare',multi),404);
    expectStatus(await call(other,'POST',multiPath+'/capture-group-and-prepare',multi),404);
    expectStatus(await call(owner,'POST',multiPath+'/capture-group-and-prepare',{...multi,captures:[multi.captures[0],{...multi.captures[1],reference:multi.captures[0].reference}]}),409);
    expectStatus(await call(owner,'POST',multiPath+'/capture-group-and-prepare',{...multi,evidence:[source(0,photo)]}),409);
    expectStatus(await call(owner,'POST',multiPath+'/capture-group-and-prepare',{...multi,captures:[multi.captures[0],{...multi.captures[1],observed:'2099-01-01'}]}),409);
    assert.equal(expectStatus(await call(owner,'GET',multiPath),200).evidence.length,1);
    const multiSaved=expectStatus(await call(owner,'POST',multiPath+'/capture-group-and-prepare',multi),201).preparation;
    assert.deepEqual(multiSaved.facts.evidence.map((e:any)=>e.source.reference),['SYN-GROUP-PHOTO','SYN-GROUP-REPORT','SYN-GROUP-NOTES']);
    assert.deepEqual(expectStatus(await call(owner,'POST',multiPath+'/capture-group-and-prepare',multi),200).preparation,multiSaved);
    expectStatus(await call(owner,'POST',multiPath+'/capture-group-and-prepare',{...multi,note:'Changed original request'}),409);
    assert.equal(expectStatus(await call(owner,'GET',multiPath),200).evidence.length,3);
    const multiDecision={requestId:randomUUID(),planId:multi.planId,preparationId:multiSaved.id,preparationSha256:multiSaved.sha256,decision:'accept',note:'Independently reviewed all three recorded references'};
    expectStatus(await call(owner,'POST',multiPath+'/decision',multiDecision),409);
    expectStatus(await call(nextWorker,'POST',multiPath+'/decision',multiDecision),201);
    assert.deepEqual(expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((r:any)=>r.id===planA.id),planA);
    async function setupDaily(jobId:string,permitId:string,title:string){
      const native=expectStatus(await add('inspection',title,{permitId,date:scheduledDay,inspector:'',result:''}),201);
      const path='/projects/'+jobId+'/inspections/'+native.id+'/preinspection-plan';
      const initial=expectStatus(await call(owner,'GET',path),200);
      const plan=expectStatus(await call(owner,'POST',path,{...planInput,requestId:randomUUID(),expectedInspectionVersion:initial.head.inspectionVersion,expectedPermitVersion:initial.head.permitVersion}),201).plan;
      const photo=expectStatus(await add('inspection_evidence',title+' photo',{inspectionId:native.id,observed:scheduledDay,category:'photo_reference',observation:'Actual recorded reference',reference:'SYN-PHOTO-'+title}),201);
      const capture={requestId:randomUUID(),planId:plan.id,planSha256:plan.sha256,note:prep.note,evidence:[source(0,photo)],
       capture:{requirementIndex:1,title:title+' report',observed:scheduledDay,reference:'SYN-REPORT-'+title,observation:'Actual recorded report'},confirmedActualReference:true};
      expectStatus(await call(staff,'POST',path+'/capture-and-prepare',capture),404);
      expectStatus(await call(owner,'POST',path+'/capture-and-prepare',{...capture,evidence:[source(0,originalProof)]}),409);
      assert.equal(expectStatus(await call(owner,'GET',path),200).evidence.length,1);
      const prepared=expectStatus(await call(owner,'POST',path+'/capture-and-prepare',capture),201).preparation;
      assert.equal(prepared.facts.evidence[1].source.reference,capture.capture.reference);
      assert.deepEqual(expectStatus(await call(owner,'POST',path+'/capture-and-prepare',capture),200).preparation,prepared);
      assert.equal(expectStatus(await call(owner,'GET',path),200).evidence.length,2);
      return {jobId,native,path,plan,prepared,photo};
    }
    const dailyOne=await setupDaily(project.id,permit.id,'Daily one'),dailyTwo=await setupDaily(neighborJob.id,secondPermit.id,'Daily two');
    const daily='/preinspection-daily-review';
    expectStatus(await call(staff,'GET',daily),404);
    assert.ok(!expectStatus(await call(owner,'GET',daily),200).candidates.some((r:{inspectionId:string})=>[dailyOne.native.id,dailyTwo.native.id].includes(r.inspectionId)));
    const queue=expectStatus(await call(nextWorker,'GET',daily),200).candidates;assert.ok(queue.some((r:{inspectionId:string})=>r.inspectionId===dailyOne.native.id));assert.ok(queue.some((r:{inspectionId:string})=>r.inspectionId===dailyTwo.native.id));
    const selections=[dailyOne,dailyTwo].map((d,i)=>({projectId:d.jobId,inspectionId:d.native.id,planId:d.plan.id,planSha256:d.plan.sha256,preparationId:d.prepared.id,preparationSha256:d.prepared.sha256,decision:i?'return':'accept',note:i?'Return for corrected field evidence':'Independent evidence verified'}));
    expectStatus(await call(owner,'POST',daily+'/review',{selections}),409);
    const reviewedDaily=expectStatus(await call(nextWorker,'POST',daily+'/review',{selections}),200).review;
    const dailyRequest={selections,requestId:randomUUID(),expectedSha256:reviewedDaily.sha256,confirmedInternalOnly:true};
    await db.update(moduleWorkflowItems).set({version:dailyTwo.photo.version+1}).where(eq(moduleWorkflowItems.id,dailyTwo.photo.id));
    expectStatus(await call(nextWorker,'POST',daily+'/apply',dailyRequest),409);
    assert.equal(expectStatus(await call(nextWorker,'GET',dailyOne.path),200).current.decision,null);
    await db.update(moduleWorkflowItems).set({version:dailyTwo.photo.version}).where(eq(moduleWorkflowItems.id,dailyTwo.photo.id));
    const dailyRaces=await Promise.all([call(nextWorker,'POST',daily+'/apply',dailyRequest),call(nextWorker,'POST',daily+'/apply',dailyRequest)]);
    assert.deepEqual(dailyRaces.map(r=>r.statusCode).sort(),[200,201]);
    const dailyReceipt=dailyRaces[0].json().receipt;assert.deepEqual(dailyRaces[1].json().receipt,dailyReceipt);assert.equal(dailyReceipt.decisions.length,2);
    assert.deepEqual(expectStatus(await call(nextWorker,'GET',daily+'/receipts/'+dailyRequest.requestId),200).receipt,dailyReceipt);
    expectStatus(await call(owner,'GET',daily+'/receipts/'+dailyRequest.requestId),404);
    for(const [d,outcome] of [[dailyOne,'accept'],[dailyTwo,'return']] as const){const current=expectStatus(await call(nextWorker,'GET',d.path),200).current;assert.equal(current.decision.facts.decision,outcome);assert.ok(dailyReceipt.decisions.some((r:{decisionId:string})=>r.decisionId===current.decision.id));}
    const realNative=expectStatus(await call(owner,'GET','/industry-operations'),200).records;
    assert.deepEqual(realNative.find((r:{id:string})=>r.id===dailyOne.native.id),dailyOne.native);assert.deepEqual(realNative.find((r:{id:string})=>r.id===dailyTwo.native.id),dailyTwo.native);

    const returnedDaily=expectStatus(await call(owner,'GET',dailyTwo.path),200).current.decision;
    const originalChoices=dailyTwo.prepared.facts.evidence.map((e:{requirementIndex:number;source:{id:string;version:number}})=>source(e.requirementIndex,e.source));
    const correctionInput={planId:dailyTwo.plan.id,planSha256:dailyTwo.plan.sha256,preparationId:dailyTwo.prepared.id,preparationSha256:dailyTwo.prepared.sha256,returnId:returnedDaily.id,returnSha256:returnedDaily.sha256,evidence:originalChoices,note:'Corrected actual source after manager return'};
    const correctedReview=dailyTwo.path+'/corrected-review',correctedSubmit=dailyTwo.path+'/corrected-submit';
    expectStatus(await call(staff,'POST',correctedReview,correctionInput),404);
    expectStatus(await call(owner,'POST',correctedReview,correctionInput),409);
    const correctedPhoto=expectStatus(await add('inspection_evidence','Post-return actual corrected panel photo',{inspectionId:dailyTwo.native.id,observed:scheduledDay,category:'photo_reference',observation:'Corrected photo recorded after review',reference:'SYN-CORRECTED-DAILY-PANEL'}),201);
    const exactCorrection={...correctionInput,evidence:[source(0,correctedPhoto),originalChoices[1]]};
    const preparedCorrection=expectStatus(await call(owner,'POST',correctedReview,exactCorrection),200).review;
    const correctedRequest={input:exactCorrection,requestId:randomUUID(),expectedSha256:preparedCorrection.sha256,confirmedCorrectedEvidence:true};
    expectStatus(await call(owner,'POST',correctedSubmit,{...correctedRequest,expectedSha256:'0'.repeat(64)}),409);
    assert.equal(expectStatus(await call(owner,'GET',dailyTwo.path),200).plans.length,1);
    const correctedRace=await Promise.all([call(owner,'POST',correctedSubmit,correctedRequest),call(owner,'POST',correctedSubmit,correctedRequest)]);
    assert.deepEqual(correctedRace.map(r=>r.statusCode).sort(),[200,201]);
    const correctedReceipt=correctedRace[0].json().receipt;assert.deepEqual(correctedRace[1].json().receipt,correctedReceipt);
    assert.deepEqual(expectStatus(await call(owner,'GET',dailyTwo.path+'/corrected-receipts/'+correctedRequest.requestId),200).receipt,correctedReceipt);
    expectStatus(await call(nextWorker,'GET',dailyTwo.path+'/corrected-receipts/'+correctedRequest.requestId),404);
    const afterCorrection=expectStatus(await call(owner,'GET',dailyTwo.path),200);
    assert.equal(afterCorrection.plans.length,2);assert.equal(afterCorrection.preparations.length,2);assert.equal(afterCorrection.current.plan.facts.previousPlanId,dailyTwo.plan.id);assert.equal(afterCorrection.current.preparation.id,correctedReceipt.preparationId);assert.equal(afterCorrection.current.decision,null);
    assert.equal(afterCorrection.current.canReview,false);assert.equal(expectStatus(await call(nextWorker,'GET',dailyTwo.path),200).current.canReview,true);
    assert.deepEqual(afterCorrection.decisions[0],returnedDaily);
    assert.deepEqual(expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((r:{id:string})=>r.id===dailyTwo.native.id),dailyTwo.native);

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
