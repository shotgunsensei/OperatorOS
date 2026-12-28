import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed permit submission packet freezes checklist versions and records separate actual receipts',async()=>{
  await ensureSchemaReady();
  const fastify=(await import('fastify')).default;
  const cookie=(await import('@fastify/cookie')).default;
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=fastify();
  type Actor=Awaited<ReturnType<typeof createTestUser>>;
  const actors:Actor[]=[];
  let membership:{tenantId:string;userId:string}|undefined;
  let verifierMembership:typeof membership;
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
    const verifierAccount=await createTestUser();actors.push(verifierAccount);
    const verifier={...verifierAccount,currentTenantId:owner.currentTenantId};
    verifierMembership={tenantId:owner.currentTenantId,userId:verifier.id};
    await db.insert(tenantUsers).values({...verifierMembership,role:'member'});
    await db.insert(tenantUserModuleAccess).values({...verifierMembership,moduleId:fixtureModule.id,accessLevel:'manager'});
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
    const data={site:'Synthetic city location',owner:'Example contractor',targetDate:'2026-12-23'};
    const job=expectStatus(await add('project','Synthetic contractor job',data),201);
    const neighbor=expectStatus(await add('project','Neighboring project',data),201);
    const permit=expectStatus(await add('permit','Synthetic building permit',{projectId:job.id,authority:'Synthetic jurisdiction',
      number:'',nextDate:'2026-12-02',note:''}),201);
    const basePath='/projects/'+job.id+'/permits/'+permit.id+'/submission-packets';
    // Use the same app.inject helper with an explicit PUT variant without changing route registration.
    const update=(actor:Actor,body:Record<string,unknown>)=>app.inject({method:'PUT',url:base+basePath+'/draft',headers:auth(actor),payload:body});
    const draft={expectedVersion:0,requirements:[{label:'Site diagram',reference:''},{label:'Inspection scope',reference:'REF-02'}]};
    expectStatus(await call(other,'GET',basePath),404);
    expectStatus(await call(staff,'GET',basePath),404);
    expectStatus(await call(owner,'GET','/projects/'+neighbor.id+'/permits/'+permit.id+'/submission-packets'),404);
    expectStatus(await update(staff,draft),404);
    expectStatus(await update(owner,{...draft,requirements:[{label:'Site diagram',reference:'A'},{label:'site   diagram',reference:'B'}]}),409);
    const started=expectStatus(await update(owner,draft),200).review;
    assert.deepEqual(started.missing,['Site diagram']);
    assert.equal(started.draftVersion,1);
    expectStatus(await call(owner,'POST',basePath+'/ready',{requestId:randomUUID(),reviewToken:started.reviewToken}),409);
    const completed=expectStatus(await update(owner,{expectedVersion:1,requirements:[{label:'Site diagram',reference:'SYN-DIAGRAM-01'},
      {label:'Inspection scope',reference:'REF-02'}]}),200).review;
    assert.deepEqual(completed.missing,[]);
    assert.equal(completed.readyForReview,true);
    expectStatus(await update(owner,{expectedVersion:1,requirements:completed.requirements}),409);
    const latestPermit=expectStatus(await call(owner,'PATCH','/industry-operations/'+permit.id,
      {expectedVersion:permit.version,data:{note:'Internal update after review'}}),200);
    expectStatus(await call(owner,'POST',basePath+'/ready',{requestId:randomUUID(),reviewToken:completed.reviewToken}),409);
    const review=expectStatus(await call(owner,'GET',basePath),200).review;
    const command={requestId:randomUUID(),reviewToken:review.reviewToken};
    expectStatus(await call(staff,'POST',basePath+'/ready',command),404);
    const concurrent=await Promise.all([call(owner,'POST',basePath+'/ready',command),call(owner,'POST',basePath+'/ready',command)]);
    assert.deepEqual(concurrent.map(r=>r.statusCode).sort(),[200,201],concurrent.map(r=>r.body).join(' / '));
    const first=concurrent[0].json().packet;
    assert.deepEqual(concurrent[1].json().packet,first);
    assert.equal(first.manifest.recordedBy,owner.id);
    assert.equal(first.manifest.requirements[0].reference,'SYN-DIAGRAM-01');
    assert.equal(first.previousDigest,null);
    const stillPending=expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((x:{id:string})=>x.id===permit.id);
    assert.equal(stillPending.status,latestPermit.status);
    assert.equal(stillPending.version,latestPermit.version);
    assert.equal(expectStatus(await call(owner,'GET',basePath),200).packets[0].receipt,null);

    const revision=expectStatus(await update(owner,{expectedVersion:2,requirements:[{label:'Site diagram',reference:'SYN-DIAGRAM-02'},
      {label:'Inspection scope',reference:'REF-02'}]}),200).review;
    const later=expectStatus(await call(owner,'POST',basePath+'/ready',{requestId:randomUUID(),reviewToken:revision.reviewToken}),201).packet;
    assert.equal(later.serial,2);
    assert.equal(later.previousDigest,first.digest);
    assert.equal(later.manifest.requirements[0].reference,'SYN-DIAGRAM-02');
    expectStatus(await call(owner,'PATCH','/industry-operations/'+first.id,{title:'Overwrite old packet',expectedVersion:1}),404);
    const receiptDate=first.recordedAt.slice(0,10);
    const receipt={requestId:randomUUID(),externalReference:'SYNTHETIC-AUTHORITY-0001',submittedOn:receiptDate,method:'authority_portal'};
    const receiptPath=basePath+'/'+first.id+'/receipt';
    expectStatus(await call(staff,'POST',receiptPath,receipt),404);
    expectStatus(await call(owner,'POST',receiptPath,{...receipt,submittedOn:'2000-01-01'}),409);
    expectStatus(await call(other,'POST',receiptPath,receipt),404);
    expectStatus(await call(owner,'POST',basePath+'/'+permit.id+'/receipt',receipt),404);
    const actual=expectStatus(await call(owner,'POST',receiptPath,receipt),201).receipt;
    assert.equal(actual.packetId,first.id);
    assert.equal(actual.packetDigest,first.digest);
    assert.deepEqual(expectStatus(await call(owner,'POST',receiptPath,receipt),200).receipt,actual);
    expectStatus(await call(owner,'POST',basePath+'/'+later.id+'/receipt',{...receipt,requestId:randomUUID()}),409);
    const index=expectStatus(await call(owner,'GET',basePath),200);
    assert.equal(index.packets[0].receipt,null);
    assert.deepEqual(index.packets[1].manifest,first.manifest);
    assert.equal(index.packets[1].receipt.externalReference,receipt.externalReference);
    assert.equal((await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,owner.currentTenantId),
      eq(activityFeed.entityId,actual.id)))).length,1);
    const deficiencies=basePath+'/'+first.id+'/deficiencies';
    const report={action:'report',requestId:randomUUID(),digest:first.digest,receiptId:actual.id,
      requirementIndex:0,reportedOn:receiptDate,deficiency:'missing',reference:'SYNTHETIC-DEFICIENCY-1'};
    expectStatus(await call(staff,'POST',deficiencies,report),404);
    expectStatus(await call(other,'POST',deficiencies,report),404);
    expectStatus(await call(owner,'POST',deficiencies,{...report,digest:'f'.repeat(64)}),409);
    expectStatus(await call(owner,'POST',deficiencies,{...report,reportedOn:'2000-01-01'}),409);
    const findings=await Promise.all([call(owner,'POST',deficiencies,report),call(owner,'POST',deficiencies,report)]);
    assert.deepEqual(findings.map(r=>r.statusCode).sort(),[200,201]);
    const finding=findings[0].json().record;
    const response={action:'record_response',requestId:randomUUID(),digest:first.digest,receiptId:actual.id,
      findingId:finding.id,successorId:later.id,successorDigest:later.digest,successorReceiptId:randomUUID()};
    expectStatus(await call(owner,'POST',deficiencies,response),409);
    const nextReceipt=expectStatus(await call(owner,'POST',basePath+'/'+later.id+'/receipt',{...receipt,
      requestId:randomUUID(),externalReference:'SYNTHETIC-AUTHORITY-0002'}),201).receipt;
    const unchangedDraft=expectStatus(await update(owner,{expectedVersion:3,requirements:[{label:'Site diagram',reference:'syn-diagram-01'},
      {label:'Inspection scope',reference:'REF-03'}]}),200).review;
    const unchanged=expectStatus(await call(owner,'POST',basePath+'/ready',{requestId:randomUUID(),reviewToken:unchangedDraft.reviewToken}),201).packet;
    const unchangedReceipt=expectStatus(await call(owner,'POST',basePath+'/'+unchanged.id+'/receipt',{...receipt,
      requestId:randomUUID(),externalReference:'SYNTHETIC-AUTHORITY-0003'}),201).receipt;
    expectStatus(await call(owner,'POST',deficiencies,{...response,successorId:unchanged.id,successorDigest:unchanged.digest,
      successorReceiptId:unchangedReceipt.id}),409);
    const receiptBound={...response,successorReceiptId:nextReceipt.id};
    expectStatus(await call(owner,'POST',deficiencies,{...receiptBound,successorDigest:first.digest}),409);
    const responded=expectStatus(await call(owner,'POST',deficiencies,receiptBound),201).record;
    assert.equal(responded.findingId,finding.id);
    assert.equal(responded.successorSerial,2);
    assert.deepEqual(expectStatus(await call(owner,'POST',deficiencies,receiptBound),200).record,responded);
    const latestIndex=expectStatus(await call(owner,'GET',basePath),200).packets;
    assert.deepEqual(latestIndex[2].manifest,first.manifest);
    assert.deepEqual(latestIndex[2].receipt,actual);
    assert.deepEqual(latestIndex[2].deficiencies,[{...finding,response:responded}]);
    const verifyPath=deficiencies+'/'+finding.id+'/verify-response';
    const verificationInput={requestId:randomUUID(),digest:first.digest,receiptId:actual.id,responseId:responded.id,successorDigest:later.digest,successorReceiptId:nextReceipt.id};
    expectStatus(await call(staff,'POST',verifyPath,verificationInput),404);
    expectStatus(await call(other,'POST',verifyPath,verificationInput),404);
    expectStatus(await call(owner,'POST',verifyPath,verificationInput),403);
    expectStatus(await call(verifier,'POST',verifyPath,{...verificationInput,successorReceiptId:unchangedReceipt.id}),409);
    const verified=await Promise.all([call(verifier,'POST',verifyPath,verificationInput),call(verifier,'POST',verifyPath,verificationInput)]);
    assert.deepEqual(verified.map(r=>r.statusCode).sort(),[200,201]);
    assert.equal(verified[0].json().receipt.id,verified[1].json().receipt.id);
    expectStatus(await call(verifier,'POST',verifyPath,{...verificationInput,requestId:randomUUID()}),409);
    const verifiedFiled=expectStatus(await call(owner,'GET',basePath),200).packets.find((p:{id:string})=>p.id===first.id);
    assert.equal(verifiedFiled.deficiencies[0].verification.id,verified[0].json().receipt.id);
    assert.deepEqual(verifiedFiled.deficiencies[0].response,responded);
    assert.equal(verifiedFiled.digest,first.digest);
    assert.equal(verifiedFiled.receipt.id,actual.id);
    assert.deepEqual(expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((row:{id:string})=>row.id===permit.id),stillPending);
    const library=basePath+'/jurisdiction-library';
    const templateCommand={requestId:randomUUID(),templateId:null,expectedVersion:0,title:'Building packet',labels:['Site diagram','Inspection scope','Required plans']};
    expectStatus(await call(staff,'POST',library,templateCommand),404);
    const template=expectStatus(await call(owner,'POST',library,templateCommand),201).template;
    assert.deepEqual(expectStatus(await call(owner,'POST',library,templateCommand),200).template,template);
    const successor=expectStatus(await call(owner,'POST',library,{...templateCommand,templateId:template.id,expectedVersion:1,requestId:randomUUID(),labels:[...template.labels,'Insurance reference']}),201).template;
    assert.equal(successor.version,2);
    const neighborPermit=expectStatus(await add('permit','Same authority permit',{projectId:neighbor.id,authority:'Synthetic jurisdiction',number:'',nextDate:'2026-12-02',note:''}),201);
    const neighborPath='/projects/'+neighbor.id+'/permits/'+neighborPermit.id+'/submission-packets';
    const foreignPermit=expectStatus(await add('permit','Different authority permit',{projectId:neighbor.id,authority:'Another jurisdiction',number:'',nextDate:'2026-12-02',note:''}),201);
    const foreignPath='/projects/'+neighbor.id+'/permits/'+foreignPermit.id+'/submission-packets';
    assert.deepEqual(expectStatus(await call(owner,'GET',foreignPath+'/jurisdiction-library'),200).templates,[]);
    assert.equal(expectStatus(await call(owner,'GET',neighborPath+'/jurisdiction-library'),200).templates.length,2);
    const neighborDraft=expectStatus(await app.inject({method:'PUT',url:base+neighborPath+'/draft',headers:auth(owner),payload:{expectedVersion:0,requirements:[{label:'Site diagram',reference:'SYN-PERMIT-DIAGRAM'},{label:'Extra local record',reference:'EXTRA-1'}]}}),200).review;
    const apply={requestId:randomUUID(),templateId:template.id,templateVersion:template.version,templateDigest:template.digest,expectedDraftVersion:neighborDraft.draftVersion};
    expectStatus(await call(owner,'POST',foreignPath+'/jurisdiction-library/apply',{...apply,expectedDraftVersion:0}),409);
    expectStatus(await call(other,'POST',neighborPath+'/jurisdiction-library/apply',apply),404);
    const applied=expectStatus(await call(owner,'POST',neighborPath+'/jurisdiction-library/apply',apply),201);
    assert.deepEqual(applied.review.requirements,[{label:'Site diagram',reference:'SYN-PERMIT-DIAGRAM'},{label:'Inspection scope',reference:''},{label:'Required plans',reference:''},{label:'Extra local record',reference:'EXTRA-1'}]);
    assert.equal(expectStatus(await call(owner,'POST',neighborPath+'/jurisdiction-library/apply',apply),200).applicationId,applied.applicationId);
    const full=[{label:'Site diagram',reference:'SYN-PERMIT-DIAGRAM'},{label:'Inspection scope',reference:'SYN-INSPECTION'},{label:'Required plans',reference:'SYN-PLANS'},{label:'Extra local record',reference:'EXTRA-1'}];
    const updateNeighbor=(requirements:unknown[])=>app.inject({method:'PUT',url:base+neighborPath+'/draft',headers:auth(owner),payload:{expectedVersion:applied.appliedDraftVersion,requirements}});
    expectStatus(await updateNeighbor(full.slice(1)),409);
    const complete=expectStatus(await updateNeighbor(full),200).review;
    expectStatus(await call(owner,'POST',neighborPath+'/ready',{requestId:randomUUID(),reviewToken:complete.reviewToken}),409);
    const inspection=expectStatus(await add('inspection','Native source visit',{permitId:neighborPermit.id,date:'2026-12-03',inspector:'',result:''}),201);
    const native=expectStatus(await add('inspection_evidence','Native scope reference',{inspectionId:inspection.id,observed:'2026-12-03',category:'report_reference',observation:'Scope reference checked',reference:'SYN-INSPECTION'}),201);
    const checks=full.map(d=>({...d,kind:d.label==='Inspection scope'?'recorded_job_reference':'reviewed_external_reference',evidenceId:d.label==='Inspection scope'?native.id:null,evidenceVersion:d.label==='Inspection scope'?native.version:null,reviewed:true}));
    const sourceRequest={requestId:randomUUID(),reviewToken:complete.reviewToken,checks};
    expectStatus(await call(owner,'POST',neighborPath+'/source-review',{...sourceRequest,checks:checks.map(c=>c.kind==='recorded_job_reference'?{...c,evidenceVersion:native.version+1}:c)}),409);
    const sourceReview=expectStatus(await call(owner,'POST',neighborPath+'/source-review',sourceRequest),201).sourceReview;
    assert.equal(expectStatus(await call(owner,'POST',neighborPath+'/source-review',sourceRequest),200).sourceReview.id,sourceReview.id);
    assert.equal(expectStatus(await call(owner,'GET',neighborPath),200).review.readyForReview,true);
    const [backing]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,native.id));
    await db.update(moduleWorkflowItems).set({version:native.version+1}).where(eq(moduleWorkflowItems.id,native.id));
    expectStatus(await call(owner,'POST',neighborPath+'/ready',{requestId:randomUUID(),reviewToken:complete.reviewToken}),409);
    await db.update(moduleWorkflowItems).set({version:backing.version}).where(eq(moduleWorkflowItems.id,native.id));
    const frozen=expectStatus(await call(owner,'POST',neighborPath+'/ready',{requestId:randomUUID(),reviewToken:complete.reviewToken}),201).packet;
    assert.equal(frozen.manifest.jurisdictionTemplate.digest,template.digest);
    assert.equal(frozen.manifest.sourceDocumentReview.id,sourceReview.id);
    assert.deepEqual(frozen.manifest.sourceDocumentReview.facts.checks,checks);
    assert.equal(expectStatus(await call(owner,'GET',neighborPath),200).packets[0].receipt,null);
    const frozenReview=expectStatus(await call(owner,'GET',neighborPath),200).review;
    assert.equal(frozenReview.alreadyReady,true);
    expectStatus(await call(owner,'POST',neighborPath+'/source-review',{...sourceRequest,requestId:randomUUID(),reviewToken:frozenReview.reviewToken}),409);
    assert.equal(expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((r:{id:string})=>r.id===neighborPermit.id).status,'pending');

    const bulkOne=expectStatus(await add('permit','Batch setup first permit',{projectId:job.id,authority:'Synthetic jurisdiction',number:'',nextDate:'2026-12-06',note:''}),201);
    const bulkTwo=expectStatus(await add('permit','Batch setup second permit',{projectId:neighbor.id,authority:'Synthetic jurisdiction',number:'',nextDate:'2026-12-07',note:''}),201);
    const p1='/projects/'+job.id+'/permits/'+bulkOne.id+'/submission-packets',p2='/projects/'+neighbor.id+'/permits/'+bulkTwo.id+'/submission-packets';
    const basis={templateId:successor.id,templateVersion:successor.version,templateDigest:successor.digest};
    const savedOne=expectStatus(await app.inject({method:'PUT',url:base+p1+'/draft',headers:auth(owner),payload:{expectedVersion:0,requirements:[{label:'Site diagram',reference:'EXISTING-ONE'},{label:'Local extra',reference:'EXTRA-ONE'}]}}),200).review;
    const candidatePath=library+'/batch-candidates',reviewBatch=library+'/batch-review',applyBatch=library+'/batch-apply';
    expectStatus(await call(staff,'POST',candidatePath,basis),404);
    const candidates=expectStatus(await call(owner,'POST',candidatePath,basis),200).candidates;
    assert.ok(candidates.some((r:{permitId:string})=>r.permitId===bulkOne.id));assert.ok(candidates.some((r:{permitId:string})=>r.permitId===bulkTwo.id));
    assert.ok(!candidates.some((r:{permitId:string})=>r.permitId===foreignPermit.id));
    const selected=[{projectId:job.id,permitId:bulkOne.id,permitVersion:bulkOne.version,draftVersion:savedOne.draftVersion},{projectId:neighbor.id,permitId:bulkTwo.id,permitVersion:bulkTwo.version,draftVersion:0}];
    const batchInput={...basis,permits:selected};
    const previewBatch=expectStatus(await call(owner,'POST',reviewBatch,batchInput),200).review;
    const firstMerge=previewBatch.selected.find((r:{permitId:string})=>r.permitId===bulkOne.id);
    assert.ok(firstMerge.merged.some((r:{reference:string})=>r.reference==='EXISTING-ONE'));assert.ok(firstMerge.merged.some((r:{reference:string})=>r.reference==='EXTRA-ONE'));
    const changed=expectStatus(await app.inject({method:'PUT',url:base+p2+'/draft',headers:auth(owner),payload:{expectedVersion:0,requirements:[{label:'Required plans',reference:'SECOND-PLAN'}]}}),200).review;
    const staleBatch={input:batchInput,requestId:randomUUID(),expectedSha256:previewBatch.sha256,confirmedInternalDrafts:true};
    expectStatus(await call(owner,'POST',applyBatch,staleBatch),409);
    assert.equal(expectStatus(await call(owner,'GET',p1),200).review.draftVersion,savedOne.draftVersion);
    const exact={...batchInput,permits:[selected[0],{...selected[1],draftVersion:changed.draftVersion}]};
    const updatedReview=expectStatus(await call(owner,'POST',reviewBatch,exact),200).review;
    const requestBatch={...staleBatch,input:exact,requestId:randomUUID(),expectedSha256:updatedReview.sha256};
    const races=await Promise.all([call(owner,'POST',applyBatch,requestBatch),call(owner,'POST',applyBatch,requestBatch)]);
    assert.deepEqual(races.map(r=>r.statusCode).sort(),[200,201]);
    const batchReceipt=races[0].json().receipt;assert.deepEqual(races[1].json().receipt,batchReceipt);
    assert.equal(batchReceipt.applied.length,2);
    assert.deepEqual(expectStatus(await call(owner,'GET',library+'/batch-receipts/'+requestBatch.requestId),200).receipt,batchReceipt);
    expectStatus(await call(verifier,'GET',library+'/batch-receipts/'+requestBatch.requestId),404);
    for(const [path,ref] of [[p1,'EXTRA-ONE'],[p2,'SECOND-PLAN']]){const desk=expectStatus(await call(owner,'GET',path),200);assert.equal(desk.review.template.digest,successor.digest);assert.ok(desk.review.requirements.some((d:{reference:string})=>d.reference===ref));assert.equal(desk.review.readyForReview,false);assert.deepEqual(desk.packets,[]);}

    const readyCandidates=library+'/readiness-candidates',readyReviewPath=library+'/readiness-review',readyFreeze=library+'/readiness-freeze';
    expectStatus(await call(staff,'POST',readyCandidates,basis),404);
    const beforeChecks=expectStatus(await call(owner,'POST',readyCandidates,basis),200).candidates;
    assert.ok(!beforeChecks.some((r:{permitId:string})=>r.permitId===bulkOne.id||r.permitId===bulkTwo.id));
    async function completeSources(path:string,suffix:string){
      const current=expectStatus(await call(owner,'GET',path),200).review;
      const requirements=current.requirements.map((r:{label:string;reference:string},i:number)=>({...r,reference:r.reference||suffix+'-'+i}));
      const saved=expectStatus(await app.inject({method:'PUT',url:base+path+'/draft',headers:auth(owner),payload:{expectedVersion:current.draftVersion,requirements}}),200).review;
      const checks=requirements.map((r:{label:string;reference:string})=>({...r,kind:'reviewed_external_reference',evidenceId:null,evidenceVersion:null,reviewed:true}));
      return expectStatus(await call(owner,'POST',path+'/source-review',{requestId:randomUUID(),reviewToken:saved.reviewToken,checks}),201).sourceReview;
    }
    await completeSources(p1,'BATCH-ONE');await completeSources(p2,'BATCH-TWO');
    const candidatesReady=expectStatus(await call(owner,'POST',readyCandidates,basis),200).candidates;
    const chooseReady=(r:{projectId:string;permitId:string;permitVersion:number;draftVersion:number;reviewToken:string;sourceReviewId:string;sourceDigest:string})=>({projectId:r.projectId,permitId:r.permitId,permitVersion:r.permitVersion,draftVersion:r.draftVersion,reviewToken:r.reviewToken,sourceReviewId:r.sourceReviewId,sourceDigest:r.sourceDigest});
    const inputReady={...basis,permits:candidatesReady.filter((r:{permitId:string})=>r.permitId===bulkOne.id||r.permitId===bulkTwo.id).map(chooseReady)};
    assert.equal(inputReady.permits.length,2);
    const reviewReady=expectStatus(await call(owner,'POST',readyReviewPath,inputReady),200).review;
    const staleReady={input:inputReady,requestId:randomUUID(),expectedSha256:reviewReady.sha256,confirmedInternalReadiness:true};
    const changedDraft=expectStatus(await call(owner,'GET',p2),200).review;
    expectStatus(await app.inject({method:'PUT',url:base+p2+'/draft',headers:auth(owner),payload:{expectedVersion:changedDraft.draftVersion,requirements:changedDraft.requirements.map((r:{label:string;reference:string},i:number)=>i===0?{...r,reference:'CHANGED-SOURCE'}:r)}}),200);
    expectStatus(await call(owner,'POST',readyFreeze,staleReady),409);
    assert.deepEqual(expectStatus(await call(owner,'GET',p1),200).packets,[]);
    assert.deepEqual(expectStatus(await call(owner,'GET',p2),200).packets,[]);
    await completeSources(p2,'BATCH-NEW');
    const refreshedReady=expectStatus(await call(owner,'POST',readyCandidates,basis),200).candidates;
    const exactReady={...basis,permits:refreshedReady.filter((r:{permitId:string})=>r.permitId===bulkOne.id||r.permitId===bulkTwo.id).map(chooseReady)};
    const exactReadyReview=expectStatus(await call(owner,'POST',readyReviewPath,exactReady),200).review;
    const requestReady={...staleReady,input:exactReady,requestId:randomUUID(),expectedSha256:exactReadyReview.sha256};
    const readyRaces=await Promise.all([call(owner,'POST',readyFreeze,requestReady),call(owner,'POST',readyFreeze,requestReady)]);
    assert.deepEqual(readyRaces.map(r=>r.statusCode).sort(),[200,201]);
    const readyReceipt=readyRaces[0].json().receipt;assert.deepEqual(readyRaces[1].json().receipt,readyReceipt);
    assert.equal(readyReceipt.packets.length,2);
    assert.deepEqual(expectStatus(await call(owner,'GET',library+'/readiness-receipts/'+requestReady.requestId),200).receipt,readyReceipt);
    expectStatus(await call(verifier,'GET',library+'/readiness-receipts/'+requestReady.requestId),404);
    for(const path of [p1,p2]){const desk=expectStatus(await call(owner,'GET',path),200);assert.equal(desk.packets.length,1);assert.equal(desk.packets[0].receipt,null);assert.ok(readyReceipt.packets.some((r:{packetId:string;digest:string;sourceReviewId:string})=>r.packetId===desk.packets[0].id&&r.digest===desk.packets[0].digest&&r.sourceReviewId===desk.packets[0].manifest.sourceDocumentReview.id));}

    const missingA=expectStatus(await add('permit','Missing source A',{projectId:job.id,authority:'Synthetic jurisdiction',number:'',nextDate:'2026-12-06',note:''}),201);
    const missingB=expectStatus(await add('permit','Missing source B',{projectId:neighbor.id,authority:'Synthetic jurisdiction',number:'',nextDate:'2026-12-07',note:''}),201);
    const missingPaths=[{p:missingA,jobId:job.id},{p:missingB,jobId:neighbor.id}].map(r=>({...r,endpoint:'/projects/'+r.jobId+'/permits/'+r.p.id+'/submission-packets'}));
    const drafts=[],evidenceRows=[];
    for(const [i,x] of missingPaths.entries()){
     drafts.push(expectStatus(await app.inject({method:'PUT',url:base+x.endpoint+'/draft',headers:auth(owner),payload:{expectedVersion:0,requirements:[{label:'Existing plan',reference:'RETAINED-'+i},{label:'Missing report',reference:''}]}}),200).review);
     const inspection=expectStatus(await add('inspection','Actual source register',{permitId:x.p.id,date:'2026-12-03',inspector:'',result:''}),201);
     evidenceRows.push(expectStatus(await add('inspection_evidence','Recorded actual report',{inspectionId:inspection.id,observed:'2026-12-03',category:'report_reference',observation:'Actual source recorded',reference:'MISSING-SOURCE-'+i}),201));
    }
    const missingWork='/packet-missing-reference-work',missingDesk=await call(owner,'GET',missingWork);
    assert.equal(missingDesk.headers['cache-control'],'private, no-store');
    const found=expectStatus(missingDesk,200).work;assert.ok(found.some((r:any)=>r.permitId===missingA.id&&r.evidence.some((e:any)=>e.id===evidenceRows[0].id)));
    expectStatus(await call(staff,'GET',missingWork),404);assert.deepEqual(expectStatus(await call(other,'GET',missingWork),200).work,[]);
    const refInput={requestId:randomUUID(),permits:missingPaths.map((x,i)=>({projectId:x.jobId,permitId:x.p.id,permitVersion:x.p.version,draftVersion:drafts[i].draftVersion,
     bindings:[{label:'Missing report',evidenceId:evidenceRows[i].id,evidenceVersion:evidenceRows[i].version}]}))};
    expectStatus(await call(owner,'POST',missingWork+'/review',{...refInput,permits:[refInput.permits[0],{...refInput.permits[1],bindings:[{...refInput.permits[1].bindings[0],evidenceId:evidenceRows[0].id}]}]}),409);
    const refsReviewed=expectStatus(await call(owner,'POST',missingWork+'/review',refInput),200);
    expectStatus(await call(owner,'POST',missingWork+'/apply',{input:refInput,expectedSha256:'0'.repeat(64)}),409);
    assert.equal(expectStatus(await call(owner,'GET',missingPaths[0].endpoint),200).review.draftVersion,drafts[0].draftVersion);
    const refsSaved=expectStatus(await call(owner,'POST',missingWork+'/apply',{input:refInput,expectedSha256:refsReviewed.sha256}),201);
    const refsReplay=expectStatus(await call(owner,'POST',missingWork+'/apply',{input:refInput,expectedSha256:refsReviewed.sha256}),200);
    assert.deepEqual(refsSaved.receipt,refsReplay.receipt);
    for(const [i,x] of missingPaths.entries()){
     const desk=expectStatus(await call(owner,'GET',x.endpoint),200);
     assert.deepEqual(desk.review.requirements,[{label:'Existing plan',reference:'RETAINED-'+i},{label:'Missing report',reference:'MISSING-SOURCE-'+i}]);
     assert.deepEqual(desk.packets,[]);
    }
  }finally{
    await app.close();
    if(verifierMembership){
      await db.delete(tenantUserModuleAccess).where(and(eq(tenantUserModuleAccess.tenantId,verifierMembership.tenantId),eq(tenantUserModuleAccess.userId,verifierMembership.userId)));
      await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,verifierMembership.tenantId),eq(tenantUsers.userId,verifierMembership.userId)));
    }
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
