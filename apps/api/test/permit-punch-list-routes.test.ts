import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed field punch list preserves before and after references with independent same-job acceptance',async()=>{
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
    const data={site:'Synthetic punch location',owner:'Example contractor',targetDate:'2026-12-23'};
    const project=expectStatus(await add(owner,'project','Synthetic punch job',data),201);
    const neighboring=expectStatus(await add(owner,'project','Second synthetic job',data),201);
    const buildInspection=async (projectId:string)=>{
      const permit=expectStatus(await add(owner,'permit','Synthetic permit',{projectId,authority:'Synthetic jurisdiction',number:'',nextDate:'2026-12-02',note:''}),201);
      const patch=(id:string,version:number,status:string,fields:Record<string,string>={})=>
        call(owner,'PATCH','/industry-operations/'+id,{expectedVersion:version,status,data:fields});
      const sent=expectStatus(await patch(permit.id,permit.version,'submitted'),200);
      expectStatus(await patch(permit.id,sent.version,'issued',{number:'SYN-23'}),200);
      const inspection=expectStatus(await add(owner,'inspection','Synthetic inspection',{permitId:permit.id,date:'2026-12-02',inspector:'',result:''}),201);
      expectStatus(await patch(inspection.id,inspection.version,'passed',{result:'Synthetic pass'}),200);
      return inspection.id as string;
    };
    const inspectionId=await buildInspection(project.id);
    const adjacentId=await buildInspection(neighboring.id);
    const signoff=expectStatus(await add(owner,'closeout','Signed turnover',{projectId:project.id,due:'2026-12-20',signedBy:'',note:'SYN'}),201);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+signoff.id,{status:'signed',expectedVersion:1,data:{signedBy:'Synthetic manager'}}),200);
    const reviewPath='/projects/'+project.id+'/closeout-packets/review';
    expectStatus(await call(owner,'GET',reviewPath),200);
    const evidence=(u:Actor,visit:string,ref:string,observed='2026-12-03')=>add(u,'inspection_evidence',ref,{inspectionId:visit,
      observed,category:'report_reference',observation:'Synthetic bracket record',reference:ref});
    const before=expectStatus(await evidence(owner,inspectionId,'SYN-BEFORE'),201);
    const adjacent=expectStatus(await evidence(staff,adjacentId,'SYN-OTHER-JOB'),201);
    const punch='/projects/'+project.id+'/punch-list';
    const input={requestId:randomUUID(),title:'Secure control bracket',location:'North hall · room 15',trade:'Electrical',
      assigneeId:staff.id,beforeEvidenceId:before.id,instructions:'Tighten bracket and record the after work.'};
    expectStatus(await call(staff,'POST',punch,input),403);
    expectStatus(await call(owner,'POST',punch,{...input,assigneeId:other.id}),409);
    expectStatus(await call(owner,'POST',punch,{...input,beforeEvidenceId:adjacent.id}),404);
    expectStatus(await call(other,'POST',punch,input),404);
    const responses=await Promise.all([call(owner,'POST',punch,input),call(owner,'POST',punch,input)]);
    assert.deepEqual(responses.map(x=>x.statusCode).sort(),[200,201],responses.map(x=>x.body).join(' / '));
    const opened=responses[0].json().record;
    assert.equal(responses[1].json().record.id,opened.id);
    assert.equal(opened.data.location,'North hall · room 15');
    assert.equal(opened.data.trade,'Electrical');
    assert.equal(opened.data.beforeReference,'SYN-BEFORE');
    const rowPath=punch+'/'+opened.id;
    assert.equal(expectStatus(await call(staff,'GET',punch),200).records[0].canSubmit,true);
    expectStatus(await call(other,'GET',punch),404);
    assert.deepEqual(expectStatus(await call(unassigned,'GET',punch),200).records,[]);
    const submit=(ref:string,expectedVersion=opened.version)=>({action:'submit',expectedVersion,afterEvidenceId:ref});
    expectStatus(await call(unassigned,'PATCH',rowPath,submit(adjacent.id)),404);
    expectStatus(await call(owner,'PATCH',rowPath,submit(adjacent.id)),403);
    expectStatus(await call(staff,'PATCH',rowPath,submit(adjacent.id)),404);
    expectStatus(await call(staff,'PATCH',rowPath,submit(before.id)),409);
    const wrongAuthor=expectStatus(await evidence(owner,inspectionId,'SYN-WRONG-AUTHOR','2026-12-04'),201);
    expectStatus(await call(staff,'PATCH',rowPath,submit(wrongAuthor.id)),409);
    const after=expectStatus(await evidence(staff,inspectionId,'SYN-AFTER','2026-12-04'),201);
    const ready=expectStatus(await call(staff,'PATCH',rowPath,submit(after.id)),200).record;
    assert.equal(ready.data.afterReference,'SYN-AFTER');
    assert.equal(ready.data.submittedBy,staff.id);
    expectStatus(await call(owner,'GET',reviewPath),409);
    const needsRework={action:'return',expectedVersion:ready.version,reason:'Provide evidence that the second bracket was also secured.'};
    expectStatus(await call(staff,'PATCH',rowPath,needsRework),403);
    const returnedWrites=await Promise.all([call(owner,'PATCH',rowPath,needsRework),call(owner,'PATCH',rowPath,needsRework)]);
    assert.deepEqual(returnedWrites.map(r=>r.statusCode).sort(),[200,409],returnedWrites.map(r=>r.body).join(' / '));
    const rework=returnedWrites.find(r=>r.statusCode===200)!.json().record;
    assert.equal(rework.status,'rework');
    assert.equal(rework.data.lastReturnedEvidenceId,after.id);
    assert.equal(rework.data.afterEvidenceId,undefined);
    expectStatus(await call(owner,'GET',reviewPath),409);
    expectStatus(await call(staff,'PATCH',rowPath,submit(after.id,rework.version)),409);
    const archived=expectStatus(await call(staff,'GET',punch),200).records.find((r:{id:string})=>r.id===opened.id);
    assert.equal(archived.canSubmit,true);
    assert.equal(archived.reviewHistory[0].status,'returned');
    assert.equal(archived.reviewHistory[0].afterReference,'SYN-AFTER');
    assert.equal(archived.reviewHistory[0].reviewNote,needsRework.reason);
    assert.equal(archived.reviewHistory[0].reviewedBy,owner.id);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+archived.reviewHistory[0].id,{title:'Rewrite rejected proof',expectedVersion:1}),404);

    const oldNewWorkerProof=expectStatus(await evidence(unassigned,inspectionId,'SYN-BEFORE-HANDOFF','2026-12-05'),201);
    const reassign={action:'reassign',expectedVersion:rework.version,expectedAssigneeId:staff.id,assigneeId:unassigned.id,
      reason:'The available tech will finish the outstanding bracket.'};
    expectStatus(await call(staff,'PATCH',rowPath,reassign),403);
    expectStatus(await call(other,'PATCH',rowPath,reassign),404);
    expectStatus(await call(owner,'PATCH',rowPath,{...reassign,assigneeId:other.id}),409);
    expectStatus(await call(owner,'PATCH',rowPath,{...reassign,expectedVersion:ready.version}),409);
    expectStatus(await call(owner,'PATCH',rowPath,{...reassign,expectedAssigneeId:unassigned.id}),409);
    expectStatus(await call(owner,'PATCH',rowPath,{...reassign,assigneeId:staff.id}),409);
    const handoffRace=await Promise.all([call(owner,'PATCH',rowPath,reassign),call(owner,'PATCH',rowPath,reassign)]);
    assert.deepEqual(handoffRace.map(r=>r.statusCode).sort(),[200,409],handoffRace.map(r=>r.body).join(' / '));
    const handed=handoffRace.find(r=>r.statusCode===200)!.json().record;
    assert.equal(handed.status,'rework');
    assert.equal(handed.data.beforeEvidenceId,before.id);
    assert.equal(handed.data.lastReturnedEvidenceId,after.id);
    const archivedHandoff=expectStatus(await call(owner,'GET',punch),200).records[0].handoffs;
    assert.equal(archivedHandoff.length,1);
    assert.equal(archivedHandoff[0].reason,reassign.reason);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+archivedHandoff[0].id,{title:'Try altering custody',expectedVersion:1}),404);
    assert.deepEqual(expectStatus(await call(staff,'GET',punch),200).records,[]);
    expectStatus(await call(staff,'PATCH',rowPath,submit(after.id,handed.version)),404);
    const newWorker=expectStatus(await call(unassigned,'GET',punch),200).records[0];
    assert.equal(newWorker.canSubmit,true);
    assert.equal(newWorker.needsFreshProof,true);
    assert.deepEqual(newWorker.reviewHistory,[]);
    assert.equal(newWorker.handoffs,undefined);
    expectStatus(await call(unassigned,'PATCH',rowPath,submit(oldNewWorkerProof.id,handed.version)),409);

    const replaced=expectStatus(await evidence(unassigned,inspectionId,'SYN-REWORK-AFTER','2026-12-05'),201);
    const newReady=expectStatus(await call(unassigned,'PATCH',rowPath,submit(replaced.id,handed.version)),200).record;
    expectStatus(await call(owner,'PATCH',rowPath,{...reassign,expectedAssigneeId:unassigned.id,assigneeId:staff.id,expectedVersion:newReady.version}),409);
    assert.equal(newReady.data.attempt,2);
    const accept={action:'accept',expectedVersion:newReady.version,acceptance:'Reviewed both work references.'};
    expectStatus(await call(staff,'PATCH',rowPath,accept),403);
    expectStatus(await call(owner,'PATCH',rowPath,{...accept,expectedVersion:1}),409);
    const accepted=expectStatus(await call(owner,'PATCH',rowPath,accept),200).record;
    assert.equal(accepted.data.acceptedBy,owner.id);
    assert.equal(accepted.status,'accepted');
    expectStatus(await call(owner,'PATCH',rowPath,{...reassign,expectedAssigneeId:unassigned.id,assigneeId:staff.id,expectedVersion:accepted.version}),409);
    expectStatus(await call(owner,'PATCH',rowPath,{...accept,expectedVersion:accepted.version}),409);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+opened.id,{title:'Try rewriting immutable proof',expectedVersion:accepted.version}),404);
    const review=expectStatus(await call(owner,'GET',reviewPath),200);
    assert.ok(review.entries.some((entry:{id:string;reference:string})=>entry.id===opened.id+':before'&&entry.reference==='SYN-BEFORE'));
    assert.ok(review.entries.some((entry:{id:string;reference:string})=>entry.id===opened.id+':after'&&entry.reference==='SYN-REWORK-AFTER'));
    const history=expectStatus(await call(owner,'GET',punch),200).records.find((r:{id:string})=>r.id===opened.id).reviewHistory;
    assert.deepEqual(history.map((r:{status:string;afterReference:string;attempt:number})=>[r.status,r.afterReference,r.attempt]),
      [['returned','SYN-AFTER',1],['accepted','SYN-REWORK-AFTER',2]]);
    const packetPath='/projects/'+project.id+'/closeout-packets';
    const packet=expectStatus(await call(owner,'POST',packetPath,{requestId:randomUUID(),expectedVersion:0,expectedSourceSha256:review.sourceSha256}),201).packet;
    const exportData=JSON.parse(packet.manifest);
    const exact=exportData.entries.find((x:{id:string})=>x.id===opened.id+':after');
    assert.equal(exact.fileContent,'no_original_file');
    assert.equal(exact.source.id,opened.id);
    assert.ok(exact.relatedSources.some((r:{id:string})=>r.id===replaced.id));
    assert.ok(exact.relatedSources.some((r:{id:string;kind:string})=>r.id===history[1].id&&r.kind==='field_punch_review'));
    assert.equal(exportData.coverage.originalFilesIncluded,0);
    assert.ok(exportData.coverage.referenceOnlyEntries>=2);
    const [backing]=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,owner.currentTenantId),
      eq(moduleWorkflowItems.id,replaced.id))).limit(1);
    assert.ok(backing);
    await db.update(moduleWorkflowItems).set({data:{...backing.data,reference:'MISMATCHED-SYNTHETIC-REF'}}).where(eq(moduleWorkflowItems.id,backing.id));
    expectStatus(await call(owner,'GET',reviewPath),409);
    assert.equal(expectStatus(await call(owner,'GET',packetPath+'/'+packet.id),200).packet.manifest,packet.manifest);
    await db.update(moduleWorkflowItems).set({data:backing.data}).where(eq(moduleWorkflowItems.id,backing.id));
    const beforeReopen=expectStatus(await evidence(unassigned,inspectionId,'SYN-PRE-REOPEN','2026-12-06'),201);
    const reopen={action:'reopen',expectedVersion:accepted.version,expectedAcceptanceId:history[1].id,reason:'The same repair defect recurred.'};
    expectStatus(await call(unassigned,'PATCH',rowPath,reopen),403);
    expectStatus(await call(owner,'PATCH',rowPath,{...reopen,expectedAcceptanceId:history[0].id}),409);
    const reopenRace=await Promise.all([call(owner,'PATCH',rowPath,reopen),call(owner,'PATCH',rowPath,reopen)]);
    assert.deepEqual(reopenRace.map(r=>r.statusCode).sort(),[200,409]);
    const reopened=reopenRace.find(r=>r.statusCode===200)!.json().record;
    assert.equal(reopened.status,'rework');assert.equal(reopened.data.location,accepted.data.location);
    assert.equal(reopened.data.trade,accepted.data.trade);
    assert.equal(reopened.data.acceptedBy,undefined);
    expectStatus(await call(owner,'GET',reviewPath),409);
    assert.equal(expectStatus(await call(owner,'GET',packetPath+'/'+packet.id),200).packet.manifest,packet.manifest);
    expectStatus(await call(unassigned,'PATCH',rowPath,submit(beforeReopen.id,reopened.version)),409);
    const capture={requestId:randomUUID(),expectedVersion:reopened.version,observed:'2026-12-07',category:'report_reference',title:'Actual recurring repair reference',reference:'SYN-RECURRED-AFTER',observation:'Actual observed repair completion',confirmedActualReference:true};
    const capturePath=rowPath+'/capture-after-work';
    expectStatus(await call(staff,'POST',capturePath,capture),404);
    expectStatus(await call(unassigned,'POST',capturePath,{...capture,reference:'SYN-BEFORE'}),409);
    expectStatus(await call(unassigned,'POST',capturePath,{...capture,expectedVersion:reopened.version+1}),409);
    const captured=expectStatus(await call(unassigned,'POST',capturePath,capture),201).receipt;
    assert.equal(captured.reference,capture.reference);assert.equal(captured.status,'ready');
    assert.deepEqual(expectStatus(await call(unassigned,'POST',capturePath,capture),200).receipt,captured);
    const recovered=expectStatus(await call(unassigned,'GET',rowPath+'/capture-receipts/'+capture.requestId),200).receipt;assert.deepEqual(recovered,captured);
    expectStatus(await call(staff,'GET',rowPath+'/capture-receipts/'+capture.requestId),404);
    const readyAgain=expectStatus(await call(owner,'GET',punch),200).records.find((r:{id:string})=>r.id===opened.id);
    assert.equal(readyAgain.data.afterEvidenceId,captured.afterEvidenceId);
    const acceptedAgain=expectStatus(await call(owner,'PATCH',rowPath,{...accept,expectedVersion:readyAgain.version}),200).record;
    assert.equal(acceptedAgain.data.attempt,3);
    const replayedHistory=expectStatus(await call(owner,'GET',punch),200).records.find((r:{id:string})=>r.id===opened.id).reviewHistory;
    assert.deepEqual(replayedHistory.slice(0,2),history);
    assert.deepEqual(replayedHistory.slice(2).map((r:{status:string;afterReference:string})=>[r.status,r.afterReference]),
      [['reopened','SYN-REWORK-AFTER'],['accepted','SYN-RECURRED-AFTER']]);
    const reviewedAgain=expectStatus(await call(owner,'GET',reviewPath),200);
    const freshEntry=reviewedAgain.entries.find((entry:{id:string})=>entry.id===opened.id+':after');
    assert.equal(freshEntry.reference,'SYN-RECURRED-AFTER');
    assert.ok(freshEntry.relatedSources.some((r:{id:string})=>r.id===replayedHistory[3].id));
    const own=expectStatus(await call(owner,'POST',punch,{...input,requestId:randomUUID(),assigneeId:owner.id}),201).record;
    const selfProof=expectStatus(await evidence(owner,inspectionId,'SYN-SELF-PROOF','2026-12-05'),201);
    const selfSubmitted=expectStatus(await call(owner,'PATCH',punch+'/'+own.id,submit(selfProof.id,own.version)),200).record;
    assert.equal(selfSubmitted.canAccept,false);
    expectStatus(await call(owner,'PATCH',punch+'/'+own.id,{...accept,expectedVersion:selfSubmitted.version}),409);
    expectStatus(await call(owner,'PATCH',punch+'/'+own.id,{...needsRework,expectedVersion:selfSubmitted.version}),409);
    const firstBatch=expectStatus(await call(owner,'POST',punch,{...input,requestId:randomUUID(),title:'Batch north correction'}),201).record;
    const secondBatch=expectStatus(await call(owner,'POST',punch,{...input,requestId:randomUUID(),title:'Batch south correction',location:'South hall'}),201).record;
    const selection=(r:{id:string;version:number;data:{assigneeId:string}})=>({id:r.id,expectedVersion:r.version,expectedAssigneeId:r.data.assigneeId});
    const batchReview=punch+'/batch-review',batchApply=punch+'/batch-apply';
    const batch={action:'reassign',items:[selection(firstBatch),selection(secondBatch)],assigneeId:unassigned.id,note:'Move both rooms to available worker'};
    expectStatus(await call(staff,'POST',batchReview,batch),403);
    expectStatus(await call(other,'POST',batchReview,batch),409);
    const reviewedBatch=expectStatus(await call(owner,'POST',batchReview,batch),200).review;
    assert.equal(reviewedBatch.selected.length,2);
    const temporary=expectStatus(await call(owner,'PATCH',punch+'/'+firstBatch.id,{action:'reassign',expectedVersion:firstBatch.version,expectedAssigneeId:staff.id,assigneeId:unassigned.id,reason:'Temporary manual change'}),200).record;
    const stale={batch,requestId:randomUUID(),expectedSha256:reviewedBatch.sha256};
    expectStatus(await call(owner,'POST',batchApply,stale),409);
    assert.equal(expectStatus(await call(owner,'GET',punch),200).records.find((r:{id:string})=>r.id===secondBatch.id).version,secondBatch.version);
    const restored=expectStatus(await call(owner,'PATCH',punch+'/'+firstBatch.id,{action:'reassign',expectedVersion:temporary.version,expectedAssigneeId:unassigned.id,assigneeId:staff.id,reason:'Return to original owner for exact batch'}),200).record;
    const exactBatch={...batch,items:[selection(restored),selection(secondBatch)]};
    const exactReview=expectStatus(await call(owner,'POST',batchReview,exactBatch),200).review;
    const request={batch:exactBatch,requestId:randomUUID(),expectedSha256:exactReview.sha256};
    const applied=await Promise.all([call(owner,'POST',batchApply,request),call(owner,'POST',batchApply,request)]);
    assert.deepEqual(applied.map(r=>r.statusCode).sort(),[200,201]);
    const handoff=applied[0].json().receipt;assert.deepEqual(applied[1].json().receipt,handoff);
    const assigned=expectStatus(await call(unassigned,'GET',punch),200).records.filter((r:{id:string})=>[firstBatch.id,secondBatch.id].includes(r.id));
    assert.equal(assigned.length,2);assert.ok(assigned.every((r:{needsFreshProof:boolean})=>r.needsFreshProof));
    expectStatus(await call(unassigned,'PATCH',punch+'/'+assigned[0].id,submit(beforeReopen.id,assigned[0].version)),409);
    const readyBatch=[];
    for(const row of assigned){const proof=expectStatus(await evidence(unassigned,inspectionId,'SYN-BATCH-'+row.id,'2026-12-07'),201);readyBatch.push(expectStatus(await call(unassigned,'PATCH',punch+'/'+row.id,submit(proof.id,row.version)),200).record);}
    const complete={action:'accept',items:readyBatch.map(selection),note:'Independently reviewed both exact room references'};
    expectStatus(await call(owner,'POST',batchReview,{...complete,items:[selection(selfSubmitted),selection(readyBatch[0])]}),409);
    const completion=expectStatus(await call(owner,'POST',batchReview,complete),200).review;
    assert.ok(completion.selected.every((r:{after:{id:string};before:{id:string}})=>r.after.id!==r.before.id));
    const completeRequest={batch:complete,requestId:randomUUID(),expectedSha256:completion.sha256};
    const done=expectStatus(await call(owner,'POST',batchApply,completeRequest),201).receipt;
    assert.equal(done.changes.length,2);assert.ok(done.changes.every((r:{status:string;witnessId:string})=>r.status==='accepted'&&!!r.witnessId));
    const final=expectStatus(await call(owner,'GET',punch),200).records.filter((r:{id:string})=>[firstBatch.id,secondBatch.id].includes(r.id));
    assert.ok(final.every((r:{status:string;reviewHistory:{id:string;status:string}[]})=>r.status==='accepted'&&r.reviewHistory.some(h=>h.status==='accepted'&&done.changes.some((x:{witnessId:string})=>x.witnessId===h.id))));
    assert.deepEqual(expectStatus(await call(owner,'GET',punch+'/batch-receipts/'+completeRequest.requestId),200).receipt,done);
    expectStatus(await call(unassigned,'GET',punch+'/batch-receipts/'+completeRequest.requestId),403);
    assert.equal(expectStatus(await call(owner,'GET',punch+'/batch-receipts'),200).receipts.length,2);
    expectStatus(await call(owner,'POST',batchApply,{...completeRequest,batch:{...complete,note:'Different review note'}}),409);

    const one=expectStatus(await evidence(owner,inspectionId,'SYN-WALK-ONE'),201);
    const two=expectStatus(await evidence(owner,inspectionId,'SYN-WALK-TWO'),201);
    const walk={location:'East stairwell',items:[{title:'Replace cover',trade:'Electrical',assigneeId:staff.id,beforeEvidenceId:one.id,instructions:'Secure cover.'},{title:'Repair joint',trade:'Trim',assigneeId:unassigned.id,beforeEvidenceId:two.id,instructions:'Repair joint.'}]};
    const walkPath=punch+'/walkthrough-review',applyPath=punch+'/walkthrough-apply';
    expectStatus(await call(staff,'POST',walkPath,walk),403);
    expectStatus(await call(owner,'POST',walkPath,{...walk,items:[walk.items[0],{...walk.items[1],beforeEvidenceId:adjacent.id}]}),404);
    expectStatus(await call(owner,'POST',walkPath,{...walk,items:[walk.items[0],{...walk.items[1],beforeEvidenceId:one.id}]}),409);
    const walkReview=expectStatus(await call(owner,'POST',walkPath,walk),200).review;
    const walkReq={input:walk,requestId:randomUUID(),expectedSha256:walkReview.sha256};
    const countBefore=expectStatus(await call(owner,'GET',punch),200).records.length;
    expectStatus(await call(owner,'POST',applyPath,{...walkReq,expectedSha256:'0'.repeat(64)}),409);
    assert.equal(expectStatus(await call(owner,'GET',punch),200).records.length,countBefore);
    const walkResponses=await Promise.all([call(owner,'POST',applyPath,walkReq),call(owner,'POST',applyPath,walkReq)]);
    assert.deepEqual(walkResponses.map(r=>r.statusCode).sort(),[200,201]);
    const walkReceipt=walkResponses[0].json().receipt;
    assert.deepEqual(walkResponses[1].json().receipt,walkReceipt);
    assert.equal(walkReceipt.assigned.length,2);
    assert.equal(expectStatus(await call(owner,'GET',punch),200).records.length,countBefore+2);
    assert.ok(expectStatus(await call(staff,'GET',punch),200).records.some((r:{id:string;canSubmit:boolean})=>r.id===walkReceipt.assigned[0].id&&r.canSubmit));
    assert.ok(!expectStatus(await call(staff,'GET',punch),200).records.some((r:{id:string})=>r.id===walkReceipt.assigned[1].id));
    assert.deepEqual(expectStatus(await call(owner,'GET',punch+'/walkthrough-receipts/'+walkReq.requestId),200).receipt,walkReceipt);
    expectStatus(await call(staff,'GET',punch+'/walkthrough-receipts/'+walkReq.requestId),403);
    expectStatus(await call(owner,'POST',walkPath,walk),409);

    const desk='/punch-agenda';
    const ownDesk=expectStatus(await call(staff,'GET',desk),200).rows;
    assert.ok(ownDesk.every((r:{assigneeId:string})=>r.assigneeId===staff.id));
    const work=ownDesk.find((r:{id:string})=>r.id===walkReceipt.assigned[0].id);
    assert.equal(work.canSubmit,true);
    assert.equal(work.jobTitle,'Synthetic punch job');
    const otherWork=walkReceipt.assigned[1].id;
    expectStatus(await call(staff,'GET',punch+'/'+otherWork+'/agenda-proof?version=1'),404);
    const afterWalk=expectStatus(await evidence(staff,inspectionId,'SYN-WALK-AFTER','2026-12-08'),201);
    const unrelatedWalk=expectStatus(await evidence(staff,adjacentId,'SYN-WALK-ADJACENT','2026-12-08'),201);
    const available=expectStatus(await call(staff,'GET',punch+'/'+work.id+'/agenda-proof?version='+work.version),200).proofs;
    assert.ok(available.some((r:{id:string})=>r.id===afterWalk.id));
    assert.ok(!available.some((r:{id:string})=>r.id===unrelatedWalk.id||r.id===one.id||r.id===two.id));
    const readyWalk=expectStatus(await call(staff,'PATCH',punch+'/'+work.id,{action:'submit',expectedVersion:work.version,afterEvidenceId:afterWalk.id}),200).record;
    const managerDesk=expectStatus(await call(owner,'GET',desk),200).rows;
    assert.ok(managerDesk.some((r:{id:string;canReview:boolean})=>r.id===work.id&&r.canReview));
    expectStatus(await call(owner,'PATCH',punch+'/'+work.id,{action:'accept',expectedVersion:readyWalk.version,acceptance:'Exact walkthrough repair independently verified'}),200);
    assert.ok(!expectStatus(await call(owner,'GET',desk),200).rows.some((r:{id:string})=>r.id===work.id));
    assert.deepEqual(expectStatus(await call(other,'GET',desk),200).rows,[]);

    const batchBeforeA=expectStatus(await evidence(owner,inspectionId,'BATCH-PUNCH-BEFORE-A'),201);
    const batchBeforeB=expectStatus(await evidence(owner,adjacentId,'BATCH-PUNCH-BEFORE-B'),201);
    const otherPunch='/projects/'+neighboring.id+'/punch-list';
    const batchA=expectStatus(await call(owner,'POST',punch,{...input,requestId:randomUUID(),title:'Batch panel A',location:'East room',beforeEvidenceId:batchBeforeA.id}),201).record;
    const batchB=expectStatus(await call(owner,'POST',otherPunch,{...input,requestId:randomUUID(),title:'Batch panel B',location:'West room',beforeEvidenceId:batchBeforeB.id}),201).record;
    const proofA=expectStatus(await evidence(staff,inspectionId,'BATCH-PUNCH-AFTER-A','2026-12-08'),201);
    const proofB=expectStatus(await evidence(staff,adjacentId,'BATCH-PUNCH-AFTER-B','2026-12-08'),201);
    const submissions={requestId:randomUUID(),items:[{id:batchA.id,projectId:project.id,expectedVersion:batchA.version,afterEvidenceId:proofA.id},{id:batchB.id,projectId:neighboring.id,expectedVersion:batchB.version,afterEvidenceId:proofB.id}]};
    const workerBatchPath=desk+'/worker-batch';
    expectStatus(await call(unassigned,'POST',workerBatchPath,submissions),404);
    expectStatus(await call(staff,'POST',workerBatchPath,{...submissions,items:[submissions.items[0],{...submissions.items[1],afterEvidenceId:proofA.id}]}),409);
    expectStatus(await call(staff,'POST',workerBatchPath,{...submissions,items:[submissions.items[0],{...submissions.items[1],expectedVersion:batchB.version+1}]}),409);
    assert.equal(expectStatus(await call(staff,'GET',punch),200).records.find((r:any)=>r.id===batchA.id).status,'open');
    const submittedBatch=expectStatus(await call(staff,'POST',workerBatchPath,submissions),201);
    const recoveredBatch=expectStatus(await call(staff,'POST',workerBatchPath,submissions),200);
    assert.deepEqual(recoveredBatch.receipt,submittedBatch.receipt);
    assert.deepEqual(submittedBatch.receipt.items.map((r:any)=>[r.id,r.status,r.afterEvidenceId]),[[batchA.id,'ready',proofA.id],[batchB.id,'ready',proofB.id]]);
    expectStatus(await call(owner,'POST',workerBatchPath,submissions),409);
    const reviewedQueue=expectStatus(await call(owner,'GET',desk),200).rows;
    assert.ok([batchA.id,batchB.id].every(id=>reviewedQueue.some((r:any)=>r.id===id&&r.canReview)));
    const managerBatch={requestId:randomUUID(),items:[{id:batchA.id,projectId:project.id,expectedVersion:batchA.version+1,expectedAssigneeId:staff.id,decision:'accept',note:'Actual east repair independently verified.'},
     {id:batchB.id,projectId:neighboring.id,expectedVersion:batchB.version+1,expectedAssigneeId:staff.id,decision:'return',note:'Actual west reference requires correction.'}]};
    const managerReviewPath=desk+'/manager-review',managerApplyPath=desk+'/manager-apply';
    expectStatus(await call(staff,'POST',managerReviewPath,managerBatch),403);
    const managerBatchReview=expectStatus(await call(owner,'POST',managerReviewPath,managerBatch),200);
    assert.deepEqual(managerBatchReview.selected.map((r:any)=>[r.before.id,r.after.id]),[[batchBeforeA.id,proofA.id],[batchBeforeB.id,proofB.id]]);
    expectStatus(await call(owner,'POST',managerApplyPath,{input:managerBatch,expectedSha256:'0'.repeat(64)}),409);
    assert.equal(expectStatus(await call(owner,'GET',punch),200).records.find((r:any)=>r.id===batchA.id).status,'ready');
    const managerBatchSaved=expectStatus(await call(owner,'POST',managerApplyPath,{input:managerBatch,expectedSha256:managerBatchReview.sha256}),201);
    const managerBatchReplay=expectStatus(await call(owner,'POST',managerApplyPath,{input:managerBatch,expectedSha256:managerBatchReview.sha256}),200);
    assert.deepEqual(managerBatchSaved.receipt,managerBatchReplay.receipt);
    assert.deepEqual(managerBatchSaved.receipt.items.map((r:any)=>[r.id,r.status]),[[batchA.id,'accepted'],[batchB.id,'rework']]);
    const returnedBatchItem=expectStatus(await call(staff,'GET',otherPunch),200).records.find((r:any)=>r.id===batchB.id);
    assert.equal(returnedBatchItem.canSubmit,true);
    expectStatus(await call(staff,'PATCH',otherPunch+'/'+batchB.id,{action:'submit',expectedVersion:returnedBatchItem.version,afterEvidenceId:proofB.id}),409);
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
