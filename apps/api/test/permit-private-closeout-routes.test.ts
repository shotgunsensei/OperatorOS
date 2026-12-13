import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed private closeout routes isolate tenants, replay one version and preserve old bytes',async()=>{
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
    const path='/projects/'+project.id+'/closeout-packets';
    const firstCommand={requestId:randomUUID(),expectedVersion:0,expectedSourceSha256:'0'.repeat(64)};
    expectStatus(await call(staff,'POST',path,firstCommand),403);
    expectStatus(await call(other,'POST',path,firstCommand),404);
    expectStatus(await call(owner,'POST',path,{...firstCommand,attestedBy:other.id}),400);
    expectStatus(await call(owner,'POST',path,firstCommand),409);
    const signoff=expectStatus(await add('closeout','Verify turnover',{projectId:project.id,due:'2026-12-20',signedBy:'',note:'SYN-CHECKLIST'}),201);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+signoff.id,{status:'signed',expectedVersion:signoff.version,data:{signedBy:'Example delegate'}}),200);
    expectStatus(await call(staff,'GET',path),404);
    expectStatus(await call(other,'GET',path+'/review'),404);
    const preview=expectStatus(await call(owner,'GET',path+'/review'),200);
    assert.match(preview.sourceSha256,/^[a-f0-9]{64}$/);
    assert.equal(preview.expectedVersion,0);
    const dirty=expectStatus(await call(owner,'PATCH','/industry-operations/'+project.id,{expectedVersion:project.version,
      data:{targetDate:'2026-12-24'}}),200);
    assert.notEqual(dirty.version,project.version);
    expectStatus(await call(owner,'POST',path,{...firstCommand,expectedSourceSha256:preview.sourceSha256}),409);
    const refreshed=expectStatus(await call(owner,'GET',path+'/review'),200);
    assert.notEqual(refreshed.sourceSha256,preview.sourceSha256);
    const approvedCommand={...firstCommand,requestId:randomUUID(),expectedSourceSha256:refreshed.sourceSha256};
    const firstReply=await call(owner,'POST',path,approvedCommand);
    assert.equal(firstReply.headers['cache-control'],'private, no-store');
    const first=expectStatus(firstReply,201).packet;
    assert.equal(first.attestedBy,owner.id);
    assert.equal(first.serial,1);
    assert.equal(first.previousDigest,null);
    assert.match(first.manifest,/SYN-CHECKLIST/);
    const checkedManifest=JSON.parse(first.manifest);
    assert.equal(checkedManifest.format,'operatoros-permit-closeout-v2');
    assert.equal(checkedManifest.coverage.originalFilesIncluded,0);
    assert.equal(checkedManifest.coverage.externalSignaturesVerified,false);
    assert.equal(checkedManifest.coverage.verifiedInternalEntries,1);
    const [verifiedEntry]=checkedManifest.entries;
    const {entrySha256,...unsigned}=verifiedEntry;
    assert.equal(entrySha256,createHash('sha256').update(JSON.stringify(unsigned)).digest('hex'));
    assert.equal(verifiedEntry.source.id,signoff.id);
    assert.equal(verifiedEntry.relatedSources[0].id,project.id);
    const replay=expectStatus(await call(owner,'POST',path,approvedCommand),200);
    assert.equal(replay.replayed,true);
    assert.deepEqual(replay.packet,first);
    assert.equal((await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,owner.currentTenantId),eq(activityFeed.entityId,first.id)))).length,1);
    expectStatus(await call(owner,'POST',path,{...approvedCommand,requestId:randomUUID()}),409);
    expectStatus(await call(staff,'GET',path+'/'+first.id),404);
    expectStatus(await call(other,'GET',path+'/'+first.id),404);
    expectStatus(await call(owner,'GET','/projects/'+neighborJob.id+'/closeout-packets/'+first.id),404);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+first.id,{title:'Change immutable packet',expectedVersion:1}),404);
    expectStatus(await call(staff,'GET',path+'/applicability'),404);
    expectStatus(await call(other,'GET',path+'/applicability'),404);
    const same=expectStatus(await call(owner,'GET',path+'/applicability'),200);
    assert.equal(same.state,'matches');
    assert.equal(same.latest.digest,first.digest);
    expectStatus(await call(owner,'POST',path,{requestId:randomUUID(),expectedVersion:1,expectedPreviousSha256:first.digest,
      expectedSourceSha256:refreshed.sourceSha256}),409);
    const delta=expectStatus(await add('closeout','New turnover acceptance',{projectId:project.id,due:'2026-12-20',signedBy:'',note:'SECOND-EVIDENCE'}),201);
    const blocked=expectStatus(await call(owner,'GET',path+'/applicability'),200);
    assert.equal(blocked.state,'blocked');
    assert.equal(blocked.latest.digest,first.digest);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+delta.id,{status:'signed',expectedVersion:delta.version,data:{signedBy:'Second internal delegate'}}),200);
    const next=expectStatus(await call(owner,'GET',path+'/review'),200);
    assert.equal(next.expectedVersion,1);
    assert.equal(next.expectedPreviousSha256,first.digest);
    assert.equal(next.reconciliation.state,'changed');
    assert.ok(next.reconciliation.changes.some((x:{kind:string;id:string})=>x.kind==='added'&&x.id===delta.id));
    const replacement={requestId:randomUUID(),expectedVersion:1,expectedPreviousSha256:first.digest,
      expectedSourceSha256:next.sourceSha256};
    expectStatus(await call(owner,'POST',path,{...replacement,expectedPreviousSha256:'0'.repeat(64)}),409);
    const {expectedPreviousSha256:_,...withoutPredecessor}=replacement;
    expectStatus(await call(owner,'POST',path,withoutPredecessor),409);
    const second=expectStatus(await call(owner,'POST',path,replacement),201).packet;
    assert.equal(expectStatus(await call(owner,'GET',path+'/applicability'),200).state,'matches');
    assert.equal(second.serial,2);
    assert.equal(second.previousDigest,first.digest);
    assert.notEqual(second.digest,first.digest);
    assert.deepEqual(expectStatus(await call(owner,'GET',path+'/'+first.id),200).packet,first);
    const savedVersions=expectStatus(await call(owner,'GET',path),200);
    assert.deepEqual(savedVersions.packets.map((row:{serial:number})=>row.serial),[2,1]);
    assert.equal(Object.hasOwn(savedVersions.packets[0],'manifest'),false);
    assert.deepEqual(expectStatus(await call(owner,'GET',path+'?before=2'),200).packets.map((row:{serial:number})=>row.serial),[1]);
    const loaded=expectStatus(await call(owner,'GET','/industry-operations'),200).records as Array<{id:string}>;
    assert.ok(!loaded.some(row=>row.id===first.id||row.id===second.id));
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
    const assign={action:'assign',failureId:failed.id,assigneeId:staff.id,instructions:'Secure the bracket'};
    expectStatus(await call(staff,'POST',correctionPath,assign),403);
    expectStatus(await call(owner,'POST',correctionPath,{...assign,assigneeId:other.id}),409);
    expectStatus(await call(owner,'POST','/projects/'+neighborJob.id+'/inspection-corrections',assign),404);
    expectStatus(await call(staff,'GET',correctionPath+'/team'),404);
    const team=expectStatus(await call(owner,'GET',correctionPath+'/team'),200).team;
    assert.ok(team.some((u:{id:string})=>u.id===staff.id));
    assert.ok(!team.some((u:{id:string})=>u.id===other.id));
    assert.ok(team.every((u:Record<string,unknown>)=>!Object.hasOwn(u,'email')));
    const duplicate=await Promise.all([call(owner,'POST',correctionPath,assign),call(owner,'POST',correctionPath,assign)]);
    assert.deepEqual(duplicate.map(r=>r.statusCode).sort(),[201,409],duplicate.map(r=>r.body).join(' / '));
    const created=duplicate.find(r=>r.statusCode===201)!.json().record;
    assert.equal(created.data.assigneeId,staff.id);
    expectStatus(await call(other,'PATCH',correctionPath+'/'+created.id,{action:'submit',expectedVersion:created.version,evidenceId:failed.id}),404);
    assert.equal(expectStatus(await call(staff,'GET',correctionPath),200).records.length,1);
    const proofData={inspectionId:inspection.id,observed:'2026-12-02',category:'correction',observation:'Synthetic repair complete',reference:'SYN-PROOF'};
    const falseProof=expectStatus(await add('inspection_evidence','Evidence by wrong actor',proofData),201);
    const action=(evidenceId:string)=>({action:'submit',expectedVersion:created.version,evidenceId});
    expectStatus(await call(staff,'PATCH',correctionPath+'/'+created.id,action(falseProof.id)),409);
    const proof=expectStatus(await call(staff,'POST','/industry-operations',{kind:'inspection_evidence',title:'Worker repair proof',data:proofData}),201);
    const submitted=expectStatus(await call(staff,'PATCH',correctionPath+'/'+created.id,action(proof.id)),200).record;
    assert.equal(submitted.data.submittedBy,staff.id);
    const passed=expectStatus(await add('inspection_attempt','Synthetic passing reinspection',{...failData,occurred:'2026-12-03',
      outcome:'passed',findings:'Repair inspected',correctionDue:'',reference:'SYN-PASSED'}),201);
    expectStatus(await call(owner,'GET',path+'/review'),409);
    const verify={action:'verify',expectedVersion:submitted.version,reinspectionId:passed.id};
    expectStatus(await call(staff,'PATCH',correctionPath+'/'+created.id,verify),403);
    const verified=expectStatus(await call(owner,'PATCH',correctionPath+'/'+created.id,verify),200).record;
    assert.equal(verified.data.verifiedBy,owner.id);
    assert.equal(verified.data.reinspectionId,passed.id);
    expectStatus(await call(owner,'PATCH',correctionPath+'/'+created.id,{...verify,expectedVersion:verified.version}),409);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+created.id,{title:'Rewrite verification',expectedVersion:verified.version}),404);
    const readiness=expectStatus(await call(owner,'GET',path+'/review'),200);
    assert.ok(JSON.stringify(readiness).includes(created.id));
    // An already issued v1 attestation is not rewritten when new v2 packets are issued.
    const neighboring=expectStatus(await add('closeout','Legacy signed turnover',{projectId:neighborJob.id,due:'2026-12-20',signedBy:'',note:'LEGACY-REF'}),201);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+neighboring.id,{status:'signed',expectedVersion:1,data:{signedBy:'Synthetic legacy delegate'}}),200);
    const oldEntries=[{kind:'turnover_signoff',id:neighboring.id,title:neighboring.title,rowVersion:2,
      recordedSigner:'Synthetic legacy delegate',reference:'LEGACY-REF'}];
    const legacyBytes=JSON.stringify({format:'operatoros-permit-closeout-v1',tenantId:owner.currentTenantId,projectId:neighborJob.id,
      projectTitle:neighborJob.title,attestedBy:owner.id,attestedAt:new Date().toISOString(),
      sourceSha256:createHash('sha256').update(JSON.stringify({projectId:neighborJob.id,projectTitle:neighborJob.title,projectVersion:1,entries:oldEntries})).digest('hex'),
      version:1,previousSha256:null,documentPolicy:'References only. Original files and external signatures are not embedded.',entries:oldEntries});
    const legacyDigest=createHash('sha256').update(legacyBytes).digest('hex');
    const [legacy]=await db.insert(moduleWorkflowItems).values({tenantId:owner.currentTenantId,createdByUserId:owner.id,
      moduleSlug:'permit-warranty',itemType:'construction_closeout_manifest_v1',title:'Legacy v1 attestation',status:'attested',data:{
        projectId:neighborJob.id,attestedBy:owner.id,manifest:legacyBytes,digest:legacyDigest,serial:1,previousDigest:null,
      }}).returning();
    const legacyPath='/projects/'+neighborJob.id+'/closeout-packets';
    assert.equal(expectStatus(await call(owner,'GET',legacyPath+'/'+legacy.id),200).packet.manifest,legacyBytes);
    assert.equal(expectStatus(await call(owner,'GET',legacyPath+'/applicability'),200).state,'legacy_unverified');
    const newer=expectStatus(await call(owner,'GET',legacyPath+'/review'),200);
    const migrated=expectStatus(await call(owner,'POST',legacyPath,{requestId:randomUUID(),expectedVersion:1,
      expectedSourceSha256:newer.sourceSha256,expectedPreviousSha256:legacyDigest}),201).packet;
    assert.equal(migrated.previousDigest,legacyDigest);
    assert.equal(expectStatus(await call(owner,'GET',legacyPath+'/'+migrated.id),200).packet.format,'operatoros-permit-closeout-v2');
    assert.equal(expectStatus(await call(owner,'GET',legacyPath+'/'+legacy.id),200).packet.manifest,legacyBytes);
    // Corrupt a v2 entry and recalculate only the outer hash in this disposable row. Inner integrity must still refuse it.
    const [fake]=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,owner.currentTenantId),
      eq(moduleWorkflowItems.id,second.id))).limit(1);
    assert.ok(fake);
    const forged=JSON.parse(String(fake.data.manifest));
    forged.entries[0].title='Forged synthetic entry';
    const bytes=JSON.stringify(forged);
    await db.update(moduleWorkflowItems).set({data:{...fake.data,manifest:bytes,digest:createHash('sha256').update(bytes).digest('hex')}}).where(and(
      eq(moduleWorkflowItems.tenantId,owner.currentTenantId),eq(moduleWorkflowItems.id,second.id)));
    expectStatus(await call(owner,'GET',path+'/'+second.id),409);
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
