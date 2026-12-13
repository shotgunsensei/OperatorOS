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
    expectStatus(await step(permit.id,sent.version,'issued',{number:'PERMIT-23'}),200);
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
    const action=(evidenceId:string)=>({action:'submit',expectedVersion:created.version,evidenceId});
    expectStatus(await call(staff,'PATCH',correctionPath+'/'+created.id,action(falseProof.id)),409);
    const proof=expectStatus(await call(staff,'POST','/industry-operations',{kind:'inspection_evidence',title:'Worker repair proof',data:proofData}),201);
    const submitted=expectStatus(await call(staff,'PATCH',correctionPath+'/'+created.id,action(proof.id)),200).record;
    assert.equal(submitted.data.submittedBy,staff.id);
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
    const replacement=expectStatus(await call(staff,'POST','/industry-operations',{kind:'inspection_evidence',title:'Worker repair proof revision',
      data:{...proofData,reference:'SYN-REVISED-PROOF'}}),201);
    const reconsider=expectStatus(await call(staff,'PATCH',correction,{action:'submit',expectedVersion:current.version,evidenceId:replacement.id}),200).record;
    assert.equal(reconsider.data.evidenceId,replacement.id);
    assert.equal(expectStatus(await call(owner,'GET',readiness),200).proof.reference,'SYN-REVISED-PROOF');
    const originals=expectStatus(await call(owner,'GET','/industry-operations'),200).records;
    assert.deepEqual(originals.find((r:{id:string})=>r.id===proof.id),proof);
    assert.deepEqual(originals.find((r:{id:string})=>r.id===failed.id),failed);
    const newFailure=expectStatus(await add('inspection_attempt','New failure',{...failData,occurred:'2026-12-04',correctionDue:'2026-12-06',reference:'SYN-NEW-FAILED'}),201);
    const later=expectStatus(await call(owner,'GET',readiness),200);
    assert.equal(later.state,'assignment_required');
    assert.equal(later.failure.id,newFailure.id);
    assert.equal(later.current,null);
    assert.equal(later.history[0].id,receipt.id);
    expectStatus(await call(owner,'POST',readiness,{...confirm,requestId:randomUUID()}),409);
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
