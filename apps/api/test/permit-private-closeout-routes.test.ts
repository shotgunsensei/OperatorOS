import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
    const replay=expectStatus(await call(owner,'POST',path,approvedCommand),200);
    assert.equal(replay.replayed,true);
    assert.deepEqual(replay.packet,first);
    assert.equal((await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,owner.currentTenantId),eq(activityFeed.entityId,first.id)))).length,1);
    expectStatus(await call(owner,'POST',path,{...approvedCommand,requestId:randomUUID()}),409);
    expectStatus(await call(staff,'GET',path+'/'+first.id),404);
    expectStatus(await call(other,'GET',path+'/'+first.id),404);
    expectStatus(await call(owner,'GET','/projects/'+neighborJob.id+'/closeout-packets/'+first.id),404);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+first.id,{title:'Change immutable packet',expectedVersion:1}),404);
    const next=expectStatus(await call(owner,'GET',path+'/review'),200);
    assert.equal(next.expectedVersion,1);
    const second=expectStatus(await call(owner,'POST',path,{requestId:randomUUID(),expectedVersion:1,
      expectedSourceSha256:next.sourceSha256}),201).packet;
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
    // Corrupt only a disposable synthetic row and verify it never downloads.
    const [fake]=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,owner.currentTenantId),
      eq(moduleWorkflowItems.id,second.id))).limit(1);
    assert.ok(fake);
    await db.update(moduleWorkflowItems).set({data:{...fake.data,manifest:'{}'}}).where(and(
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
