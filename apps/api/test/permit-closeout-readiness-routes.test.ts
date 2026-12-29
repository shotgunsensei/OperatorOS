import assert from 'node:assert/strict';
import { randomUUID,createHash } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed closeout readiness shows all exact same-job blockers and matches the sealed packet candidate',async()=>{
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
    memberships.push({tenantId:owner.currentTenantId,userId:staff.id},{tenantId:owner.currentTenantId,userId:reviewer.id});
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
    const data={site:'Example address',owner:'Example contractor',targetDate:'2026-12-23'};
    const project=expectStatus(await add('project','Synthetic closeout job',data),201);
    const neighborJob=expectStatus(await add('project','Different job',data),201);
    const setupJob=expectStatus(await add('project','Synthetic open turnover setup',data),201);
    const setupPath='/projects/'+setupJob.id+'/turnover-setup';
    expectStatus(await call(staff,'GET',setupPath),404);expectStatus(await call(other,'GET',setupPath),404);
    const setupBefore=await call(owner,'GET',setupPath);assert.equal(setupBefore.headers['cache-control'],'private, no-store');
    const initialSetup=expectStatus(setupBefore,200);assert.equal(initialSetup.current.length,0);
    const requirementInputs=[{title:'Document index',due:'2026-12-23',note:'Collect the actual required reference.'},{title:'Actual maintenance materials',due:'2026-12-24',note:'Collect the required actual manual.'}];
    const setupCommand={requestId:randomUUID(),expectedProjectVersion:initialSetup.projectVersion,expectedSha256:initialSetup.sha256,confirmedMissingRequirements:true,requirements:requirementInputs};
    expectStatus(await call(staff,'POST',setupPath,setupCommand),404);expectStatus(await call(other,'POST',setupPath,setupCommand),404);
    const existingTurnover=expectStatus(await add('closeout','Existing native requirement',{projectId:setupJob.id,due:'2026-12-23',signedBy:'',note:''}),201);
    expectStatus(await call(owner,'POST',setupPath,setupCommand),409);
    const fresh=expectStatus(await call(owner,'GET',setupPath),200);
    assert.deepEqual(fresh.current.map((r:any)=>r.id),[existingTurnover.id]);
    const commandSetup={...setupCommand,expectedSha256:fresh.sha256};
    expectStatus(await call(owner,'POST',setupPath,{...commandSetup,requirements:[requirementInputs[0],{...requirementInputs[1],title:' Existing native requirement '}]}),409);
    assert.equal(expectStatus(await call(owner,'GET',setupPath),200).current.length,1);
    const createdSetup=expectStatus(await call(owner,'POST',setupPath,commandSetup),201).receipt;
    assert.deepEqual(expectStatus(await call(owner,'POST',setupPath,commandSetup),200).receipt,createdSetup);
    expectStatus(await call(reviewer,'POST',setupPath,commandSetup),409);
    const resultSetup=expectStatus(await call(owner,'GET',setupPath),200);
    assert.equal(resultSetup.current.length,3);
    for(const native of createdSetup.requirements)assert.ok(resultSetup.current.some((r:any)=>r.id===native.id&&r.status==='open'&&r.version===1));
    const nativeSetup=expectStatus(await call(owner,'GET','/industry-operations'),200).records.filter((r:any)=>createdSetup.requirements.some((x:any)=>x.id===r.id));
    assert.equal(nativeSetup.length,2);assert.ok(nativeSetup.every((r:any)=>r.status==='open'&&r.data.signedBy===''));
    const revisionPath=setupPath+'/due-revision';
    const changedRequirements=createdSetup.requirements.map((r:any,i:number)=>({id:r.id,expectedVersion:r.version,due:'2027-01-0'+(i+4)}));
    const revision={requestId:randomUUID(),expectedProjectVersion:resultSetup.projectVersion,expectedSha256:resultSetup.sha256,reason:'Reviewed internal work sequence',confirmedInternalDates:true,changes:changedRequirements};
    expectStatus(await call(staff,'POST',revisionPath,revision),404);
    expectStatus(await call(other,'POST',revisionPath,revision),404);
    expectStatus(await call(owner,'POST',revisionPath,{...revision,changes:[changedRequirements[0],{...changedRequirements[1],expectedVersion:99}]}),409);
    assert.deepEqual(expectStatus(await call(owner,'GET',setupPath),200).current,resultSetup.current);
    const revised=expectStatus(await call(owner,'POST',revisionPath,revision),201).receipt;
    assert.deepEqual(revised.changes.map((r:any)=>[r.id,r.due,r.previousVersion,r.version,r.status]),changedRequirements.map((r:any)=>[r.id,r.due,r.expectedVersion,r.expectedVersion+1,'open']));
    assert.deepEqual(expectStatus(await call(owner,'POST',revisionPath,revision),200).receipt,revised);
    expectStatus(await call(reviewer,'POST',revisionPath,revision),409);
    expectStatus(await call(owner,'POST',revisionPath,{...revision,requestId:randomUUID()}),409);
    const revisedChecklist=expectStatus(await call(owner,'GET',setupPath),200).current;
    for(const r of changedRequirements){const previous=resultSetup.current.find((x:any)=>x.id===r.id),current=revisedChecklist.find((x:any)=>x.id===r.id);assert.deepEqual(current,{...previous,due:r.due,version:previous.version+1});}
    const revisedNative=expectStatus(await call(owner,'GET','/industry-operations'),200).records.filter((r:any)=>changedRequirements.some((x:any)=>x.id===r.id));
    assert.ok(revisedNative.every((r:any)=>r.status==='open'&&r.data.signedBy===''));
    const setupBlocked=expectStatus(await call(owner,'GET','/projects/'+setupJob.id+'/closeout-packets/readiness'),200);
    assert.equal(setupBlocked.packetReady,false);assert.ok(setupBlocked.requirements.some((r:any)=>r.id===createdSetup.requirements[0].id&&r.state==='blocked'));
    const readiness='/projects/'+project.id+'/closeout-packets/readiness';
    const initial=expectStatus(await call(owner,'GET',readiness),200);
    assert.equal(initial.requirements[0].id,null);
    assert.equal(initial.requirements[0].code,'signoff_required');
    expectStatus(await call(staff,'GET',readiness),404);
    expectStatus(await call(other,'GET',readiness),404);
    const permit=expectStatus(await add('permit','Open native permit',{projectId:project.id,authority:'Synthetic authority',number:'',nextDate:'2026-12-20',note:'Synthetic hidden facts'}),201);
    const inspection=expectStatus(await add('inspection','Structural inspection',{permitId:permit.id,date:'2026-12-20',inspector:'',result:''}),201);
    const signoff=expectStatus(await add('closeout','Turnover requirements',{projectId:project.id,due:'2026-12-20',signedBy:'',note:'Synthetic private notes'}),201);
    const crew=expectStatus(await add('crew_milestone','Assigned crew work',{projectId:project.id,crew:'Synthetic Crew',workArea:'Hall',
      start:'2026-12-16',due:'2026-12-20',blocker:'',completed:'',completionNote:'',proofRef:''}),201);
    const foreign=expectStatus(await add('closeout','Other job turnover',{projectId:neighborJob.id,due:'2026-12-20',signedBy:'',note:''}),201);
    const blocked=await call(owner,'GET',readiness);
    assert.equal(blocked.headers['cache-control'],'private, no-store');
    const overview=expectStatus(blocked,200);
    assert.deepEqual(overview.counts,{ready:0,blocked:4});
    assert.deepEqual(overview.requirements.map((r:{id:string})=>r.id).sort(),[permit.id,inspection.id,signoff.id,crew.id].sort());
    assert.ok(!JSON.stringify(overview).includes(foreign.id));
    assert.doesNotMatch(blocked.body,/Synthetic private notes|Synthetic hidden facts/);
    assert.equal(overview.packetReady,false);
    assert.equal(overview.sourceSha256,null);
    const update=(id:string,version:number,status:string,data:Record<string,string>={})=>
      call(owner,'PATCH','/industry-operations/'+id,{expectedVersion:version,status,data});
    const submitted=expectStatus(await update(permit.id,permit.version,'submitted'),200);
    expectStatus(await update(permit.id,submitted.version,'issued',{number:'SYN-123'}),200);
    expectStatus(await update(inspection.id,inspection.version,'passed',{result:'Synthetic recorded passing result'}),200);
    expectStatus(await update(signoff.id,signoff.version,'signed',{signedBy:'Synthetic internal recorder'}),200);
    const work=expectStatus(await update(crew.id,crew.version,'in_progress'),200);
    expectStatus(await update(crew.id,work.version,'complete',{completed:'2026-12-18',completionNote:'Synthetic completion',proofRef:'SYN-CREW-PROOF'}),200);
    const complete=expectStatus(await call(owner,'GET',readiness),200);
    assert.deepEqual(complete.counts,{ready:4,blocked:0});
    assert.equal(complete.packetReady,true);
    assert.equal(complete.externalAuthorityVerified,false);
    assert.equal(complete.originalFilesIncluded,0);
    const review=expectStatus(await call(owner,'GET','/projects/'+project.id+'/closeout-packets/review'),200);
    assert.equal(complete.sourceSha256,review.sourceSha256);
    const packets='/projects/'+project.id+'/closeout-packets';
    const final=expectStatus(await call(owner,'POST',packets,{expectedVersion:review.expectedVersion,expectedSourceSha256:review.sourceSha256,
      expectedPreviousSha256:review.expectedPreviousSha256,requestId:randomUUID()}),201).packet;
    const suffix='/'+final.id+'/handoff?digest='+final.digest;
    const selected=await call(owner,'GET',packets+suffix);
    assert.equal(selected.headers['cache-control'],'private, no-store');
    const result=expectStatus(selected,200);
    assert.equal(result.state,'current');assert.equal(result.version,final.serial);assert.equal(result.digest,final.digest);
    assert.equal(result.summary.internalRecordCount,4);
    assert.equal(result.summary.originalFilesIncluded,0);assert.equal(result.summary.deliveryRecorded,false);
    assert.doesNotMatch(selected.body,/Example address|SYN-123|Synthetic Crew|Synthetic internal recorder|Synthetic closeout job|manifest/);
    expectStatus(await call(staff,'GET',packets+suffix),404);
    expectStatus(await call(other,'GET',packets+suffix),404);
    expectStatus(await call(owner,'GET','/projects/'+neighborJob.id+'/closeout-packets'+suffix),404);
    expectStatus(await call(owner,'GET',packets+'/'+final.id+'/handoff?digest='+'f'.repeat(64)),409);
    const handoffPath=packets+'/'+final.id+'/handoff';
    const command={digest:final.digest,requestId:randomUUID(),confirmedInternalReview:true};
    expectStatus(await call(owner,'POST',handoffPath,command),403);
    expectStatus(await call(staff,'POST',handoffPath,command),404);
    expectStatus(await call(other,'POST',handoffPath,command),404);
    expectStatus(await call(reviewer,'POST',handoffPath,{...command,digest:'f'.repeat(64)}),409);
    const opened=expectStatus(await call(reviewer,'GET',packets+suffix),200);
    assert.equal(opened.canRecordInternalReview,true);
    const completed=await Promise.all([call(reviewer,'POST',handoffPath,command),call(reviewer,'POST',handoffPath,command)]);
    assert.deepEqual(completed.map(r=>r.statusCode).sort(),[200,201]);
    const receipt=completed[0].json().receipt;
    assert.equal(receipt.id,completed[1].json().receipt.id);
    assert.deepEqual(expectStatus(await call(owner,'GET',packets+suffix),200).reviewReceipt,receipt);
    assert.equal(receipt.digest,final.digest);assert.equal(receipt.version,final.serial);
    assert.deepEqual(Object.keys(receipt).sort(),['digest','id','reviewedAt','version']);
    const pdfPath=packets+'/'+final.id+'/reviewed-pdf?digest='+final.digest+'&receiptId='+receipt.id;
    expectStatus(await call(owner,'GET',pdfPath.replace(receipt.id,randomUUID())),409);
    expectStatus(await call(staff,'GET',pdfPath),404);expectStatus(await call(other,'GET',pdfPath),404);
    expectStatus(await call(owner,'GET',pdfPath.replace(project.id,neighborJob.id)),404);
    const pdf=await call(owner,'GET',pdfPath),again=await call(reviewer,'GET',pdfPath);
    assert.equal(pdf.statusCode,200);assert.equal(pdf.headers['content-type'],'application/pdf');assert.equal(pdf.headers['cache-control'],'private, no-store');
    assert.equal(pdf.headers['x-closeout-packet-digest'],final.digest);assert.equal(pdf.headers['x-closeout-review-receipt'],receipt.id);
    assert.equal(pdf.headers['x-closeout-pdf-sha256'],createHash('sha256').update(pdf.rawPayload).digest('hex'));
    assert.deepEqual(pdf.rawPayload,again.rawPayload);assert.match(pdf.body,/^%PDF-1.4/);assert.match(pdf.body,/xref[\s\S]*%%EOF/);
    assert.match(pdf.body,/INTERNAL TURNOVER REVIEW - REFERENCE INDEX|REFERENCE ONLY - original bytes not included/);
    assert.ok(pdf.body.includes(final.digest));assert.ok(pdf.body.includes(receipt.id));assert.ok(pdf.body.includes('REFERENCE ONLY - original bytes not included'));
    assert.doesNotMatch(pdf.body,/Example address|SYN-123|Synthetic Crew|Synthetic internal recorder|Synthetic closeout job|SYN-CREW-PROOF|Synthetic private notes/);
    assert.deepEqual(expectStatus(await call(owner,'GET',packets+'/'+final.id),200).packet,final);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+project.id,{expectedVersion:project.version,title:'Updated synthetic project'}),200);
    const changed=expectStatus(await call(owner,'GET',packets+suffix),200);
    assert.equal(changed.state,'changed');assert.equal(changed.summary,null);
    assert.equal(changed.reviewReceipt,null);
    expectStatus(await call(owner,'GET',pdfPath),409);
    expectStatus(await call(reviewer,'POST',handoffPath,command),409);
    const newer=expectStatus(await call(owner,'GET',packets+'/review'),200);
    const second=expectStatus(await call(owner,'POST',packets,{expectedVersion:newer.expectedVersion,expectedSourceSha256:newer.sourceSha256,
      expectedPreviousSha256:newer.expectedPreviousSha256,requestId:randomUUID()}),201).packet;
    const superseded=expectStatus(await call(owner,'GET',packets+suffix),200);
    assert.equal(superseded.state,'superseded');assert.equal(superseded.summary,null);
    expectStatus(await call(owner,'GET',pdfPath),409);
    const reviewWork='/closeout-review-work';
    expectStatus(await call(staff,'GET',reviewWork),404);
    assert.equal(expectStatus(await call(owner,'GET',reviewWork),200).work.length,0);
    assert.equal(expectStatus(await call(other,'GET',reviewWork),200).work.length,0);
    const queue=await call(reviewer,'GET',reviewWork);assert.equal(queue.headers['cache-control'],'private, no-store');
    const candidate=expectStatus(queue,200).work.find((row:{packetId:string})=>row.packetId===second.id);
    assert.equal(candidate.digest,second.digest);assert.equal(candidate.summary.originalFilesIncluded,0);
    assert.doesNotMatch(queue.body,/Synthetic private notes|SYN-CREW-PROOF|manifest/);
    const item={projectId:project.id,packetId:second.id,digest:second.digest,requestId:randomUUID()};
    const batch={confirmedInternalReview:true,items:[item]};
    expectStatus(await call(owner,'POST',reviewWork,batch),403);
    expectStatus(await call(staff,'POST',reviewWork,batch),404);
    expectStatus(await call(reviewer,'POST',reviewWork,{...batch,items:[item,{...item,projectId:neighborJob.id,requestId:randomUUID()}]}),404);
    assert.equal(expectStatus(await call(reviewer,'GET',packets+'/'+second.id+'/handoff?digest='+second.digest),200).reviewReceipt,null);
    const done=expectStatus(await call(reviewer,'POST',reviewWork,batch),201);
    assert.equal(done.results[0].receipt.digest,second.digest);
    assert.deepEqual(expectStatus(await call(reviewer,'POST',reviewWork,batch),200).results[0].receipt,done.results[0].receipt);
    assert.equal(expectStatus(await call(reviewer,'GET',reviewWork),200).work.length,0);
    const holdPath='/projects/'+setupJob.id+'/hold-review';
    expectStatus(await call(staff,'GET',holdPath),404);expectStatus(await call(other,'GET',holdPath),404);
    const holdBefore=expectStatus(await call(owner,'GET',holdPath),200);
    assert.equal(holdBefore.current.status,'active');assert.equal(holdBefore.current.commitments.length,3);
    const reviewedHold={requestId:randomUUID(),expectedVersion:holdBefore.current.version,expectedSha256:holdBefore.sha256,action:'hold',reason:'Internal material delay.',confirmedUnchangedCommitments:true};
    const newlyRecorded=expectStatus(await add('permit','New pending permit',{projectId:setupJob.id,authority:'Synthetic authority',number:'',nextDate:'2027-01-02',note:''}),201);
    expectStatus(await call(owner,'POST',holdPath,reviewedHold),409);
    const freshHold=expectStatus(await call(owner,'GET',holdPath),200);
    assert.equal(freshHold.current.commitments.length,4);assert.ok(!freshHold.current.commitments.some((r:any)=>r.id===foreign.id));
    const holdCommand={...reviewedHold,expectedSha256:freshHold.sha256};
    expectStatus(await call(staff,'POST',holdPath,holdCommand),404);expectStatus(await call(other,'POST',holdPath,holdCommand),404);
    const heldProject=expectStatus(await call(owner,'POST',holdPath,holdCommand),201).receipt;
    assert.equal(heldProject.after,'on_hold');assert.equal(heldProject.commitmentsChanged,false);
    assert.deepEqual(expectStatus(await call(owner,'POST',holdPath,holdCommand),200).receipt,heldProject);
    expectStatus(await call(reviewer,'POST',holdPath,holdCommand),409);
    const resumeBasis=expectStatus(await call(owner,'GET',holdPath),200);
    assert.equal(resumeBasis.current.status,'on_hold');assert.deepEqual(resumeBasis.current.commitments,freshHold.current.commitments);
    const resumeCommand={...holdCommand,requestId:randomUUID(),expectedVersion:resumeBasis.current.version,expectedSha256:resumeBasis.sha256,action:'resume',reason:'Actual material arrived.'};
    const resumedProject=expectStatus(await call(owner,'POST',holdPath,resumeCommand),201).receipt;
    assert.equal(resumedProject.after,'active');
    const afterResume=expectStatus(await call(owner,'GET',holdPath),200);
    assert.equal(afterResume.current.status,'active');assert.deepEqual(afterResume.current.commitments,freshHold.current.commitments);
    assert.equal(afterResume.history.length,2);assert.ok(afterResume.current.commitments.some((r:any)=>r.id===newlyRecorded.id&&r.status==='pending'));
    const turnoverDesk='/turnover-planning-work';
    expectStatus(await call(staff,'GET',turnoverDesk),404);
    const planningWork=expectStatus(await call(owner,'GET',turnoverDesk),200).work;
    const a=planningWork.find((r:any)=>r.projectId===setupJob.id),b=planningWork.find((r:any)=>r.projectId===neighborJob.id);
    assert.ok(a&&b);assert.ok(!planningWork.some((r:any)=>r.projectId===foreign.id));
    const makeSelection=(r:any,due:string)=>({projectId:r.projectId,command:{requestId:randomUUID(),expectedProjectVersion:r.projectVersion,expectedSha256:r.sha256,requirements:[{title:'Actual group O&M manuals',due,note:'Contract requires actual manuals, not delivered.'}]}});
    const group={confirmedActualRequirements:true,selections:[makeSelection(a,'2027-01-09'),makeSelection(b,'2027-01-12')]};
    expectStatus(await call(staff,'POST',turnoverDesk,group),404);
    expectStatus(await call(owner,'POST',turnoverDesk,{...group,selections:[group.selections[0],{...group.selections[1],command:{...group.selections[1].command,expectedSha256:'f'.repeat(64)}}]}),409);
    const unchanged=expectStatus(await call(owner,'GET',setupPath),200);assert.ok(!unchanged.current.some((r:any)=>r.title==='Actual group O&M manuals'));
    const createdGroup=expectStatus(await call(owner,'POST',turnoverDesk,group),201);
    assert.deepEqual(createdGroup.results.map((r:any)=>[r.projectId,r.receipt.requirements[0].due,r.receipt.requirements[0].status]),[[setupJob.id,'2027-01-09','open'],[neighborJob.id,'2027-01-12','open']]);
    assert.deepEqual(expectStatus(await call(owner,'POST',turnoverDesk,group),200).results,createdGroup.results);
    expectStatus(await call(owner,'POST',setupPath,{...group.selections[0].command,confirmedMissingRequirements:true}),409);
    expectStatus(await call(reviewer,'POST',turnoverDesk,group),409);
    const afterGroup=expectStatus(await call(owner,'GET',setupPath),200);assert.equal(afterGroup.current.filter((r:any)=>r.title==='Actual group O&M manuals').length,1);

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
