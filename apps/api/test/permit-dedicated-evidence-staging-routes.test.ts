import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

import { registerConstructionEvidenceStagingRoutes } from '../src/routes/construction-evidence-staging-routes.js';
import { dedicatedPermitEvidenceStaging,prepareDedicatedEvidenceStaging } from '../src/lib/industry/construction-evidence-dedicated-staging.js';

test('dedicated disposable Permit storage never joins shared attachment metadata or grant tables',async()=>{
  await ensureSchemaReady();
  await prepareDedicatedEvidenceStaging();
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
    let mode:'clean'|'unavailable'|'blocked'|'hold'='clean';
    let entered:(()=>void)|undefined,release:(()=>void)|undefined;
    let scans=0;
    const store=dedicatedPermitEvidenceStaging(async ()=>{
      scans++;
      if(mode==='hold'){entered?.();await new Promise<void>(resolve=>{release=resolve;});return 'clean';}
      return mode;
    });
    // Only the signed test interface can instantiate the dedicated storage.
    registerConstructionEvidenceStagingRoutes(app,(raw:unknown)=>{
      const request=raw as {tenantModuleAccessLevel?:string;tenantContext?:{role:string}};
      return request.tenantModuleAccessLevel==='manager'||(request.tenantModuleAccessLevel==='user'&&
        ['owner','admin'].includes(request.tenantContext?.role??''));
    },store);
    await app.ready();
    const add=(u:Actor,kind:string,title:string,data:Record<string,string>)=>call(u,'POST','/industry-operations',{kind,title,data});
    const jobData={site:'Synthetic dedicated-evidence worksite',owner:'Synthetic contractor',targetDate:'2026-12-23'};
    const one=expectStatus(await add(owner,'project','Synthetic job one',jobData),201);
    const two=expectStatus(await add(owner,'project','Synthetic job two',jobData),201);
    const makeCorrection=async(jobId:string)=>{
      const permit=expectStatus(await add(owner,'permit','Synthetic evidence permit',{projectId:jobId,authority:'Synthetic County',number:'',nextDate:'2026-12-09',note:''}),201);
      const inspection=expectStatus(await add(owner,'inspection','Synthetic inspection',{permitId:permit.id,date:'2026-12-09',inspector:'',result:''}),201);
      const attempt=expectStatus(await add(owner,'inspection_attempt','Synthetic failure',{inspectionId:inspection.id,occurred:'2026-12-09',
        inspector:'Synthetic Inspector',outcome:'corrections_required',findings:'Reference required',correctionDue:'2026-12-13',reference:'SYN-REF'}),201);
      const correction=expectStatus(await call(owner,'POST','/projects/'+jobId+'/inspection-corrections',{
        action:'assign',failureId:attempt.id,assigneeId:staff.id,instructions:'Synthetic test only',
      }),201).record;
      return {correction,inspection};
    };
    const p1=await makeCorrection(one.id),p2=await makeCorrection(two.id);
    const evidence=(job:string,id:string)=>'/projects/'+job+'/corrections/'+id+'/dedicated-evidence-test';
    const pathOne=evidence(one.id,p1.correction.id),pathTwo=evidence(two.id,p2.correction.id);
    const sample=Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n','ascii');
    const input={fileName:'fixture.pdf',mime:'application/pdf',contentBase64:sample.toString('base64'),expectedSha256:createHash('sha256').update(sample).digest('hex')};
    expectStatus(await call(other,'POST',pathOne,input),404);
    expectStatus(await call(unassigned,'POST',pathOne,input),404);
    expectStatus(await call(owner,'POST',pathOne,input),403);
    expectStatus(await call(staff,'POST',evidence(one.id,p2.correction.id),input),404);
    expectStatus(await call(staff,'POST',pathOne,{...input,fileName:'invalid.png',mime:'image/png'}),400);
    expectStatus(await call(staff,'POST',pathOne,{...input,expectedSha256:'0'.repeat(64)}),409);
    const {expectedSha256:_,...withoutChecksum}=input;
    expectStatus(await call(staff,'POST',pathOne,withoutChecksum),400);
    assert.equal(scans,0,'unauthorized, invalid and mismatched checksums never invoke the scanner');
    mode='unavailable';
    expectStatus(await call(staff,'POST',pathOne,input),503);
    mode='blocked';
    expectStatus(await call(staff,'POST',pathOne,input),409);
    assert.deepEqual(expectStatus(await call(staff,'GET',pathOne),200).files,[]);
    mode='clean';
    const parallel=await Promise.all([call(staff,'POST',pathOne,input),call(staff,'POST',pathOne,input)]);
    assert.deepEqual(parallel.map(r=>r.statusCode).sort(),[200,201],parallel.map(r=>r.body).join(' / '));
    const saved=parallel[0].json().file;
    assert.equal(saved.id,parallel[1].json().file.id);
    assert.equal(saved.sha256,createHash('sha256').update(sample).digest('hex'));
    assert.equal(saved.scanStatus,'clean');
    const otherScope=expectStatus(await call(staff,'POST',pathTwo,input),201).file;
    assert.notEqual(otherScope.id,saved.id);
    const filePath=pathOne+'/'+saved.id+'/content';
    expectStatus(await call(other,'GET',filePath),404);
    expectStatus(await call(unassigned,'GET',filePath),404);
    expectStatus(await call(staff,'GET',pathTwo+'/'+saved.id+'/content'),404);
    const authorized=await call(owner,'GET',filePath);
    assert.equal(authorized.statusCode,200,authorized.body);
    assert.equal(authorized.headers['cache-control'],'private, no-store');
    assert.equal(authorized.headers['content-disposition'],"attachment; filename*=UTF-8''fixture.pdf");
    assert.equal(authorized.headers['x-content-type-options'],'nosniff');
    assert.deepEqual(authorized.rawPayload,sample);
    const annotations=pathOne+'/'+saved.id+'/annotations';
    const note={requestId:randomUUID(),expectedFileVersion:saved.version,expectedSha256:saved.sha256,previousAnnotationId:null,text:'Synthetic bracket repair shown in the original PDF.'};
    assert.deepEqual(expectStatus(await call(staff,'GET',annotations),200).annotations,[]);
    expectStatus(await call(other,'GET',annotations),404);
    expectStatus(await call(unassigned,'GET',annotations),404);
    expectStatus(await call(staff,'GET',pathTwo+'/'+saved.id+'/annotations'),404);
    expectStatus(await call(owner,'POST',annotations,note),403);
    expectStatus(await call(staff,'POST',annotations,{...note,expectedSha256:'0'.repeat(64)}),409);
    const first=expectStatus(await call(staff,'POST',annotations,note),201).annotation;
    assert.equal(first.fileSha256,saved.sha256);
    assert.equal(first.actorId,staff.id);
    assert.equal(expectStatus(await call(staff,'POST',annotations,note),200).annotation.id,first.id);
    expectStatus(await call(staff,'POST',annotations,{...note,requestId:randomUUID(),text:'Stale previous annotation.'}),409);
    const revised=expectStatus(await call(staff,'POST',annotations,{...note,requestId:randomUUID(),previousAnnotationId:first.id,
      text:'Clarification: repair is on the west bracket only.'}),201).annotation;
    assert.equal(revised.previousAnnotationId,first.id);
    assert.deepEqual(expectStatus(await call(owner,'GET',annotations),200).annotations,[revised,first]);
    const afterAnnotation=await call(owner,'GET',filePath);
    assert.equal(afterAnnotation.statusCode,200,afterAnnotation.body);
    assert.deepEqual(afterAnnotation.rawPayload,sample);
    assert.equal(afterAnnotation.headers['x-evidence-sha256'],saved.sha256);
    const visible=await db.execute(sql`SELECT
      (SELECT count(*)::int FROM shared_attachments WHERE tenant_id=${owner.currentTenantId} AND id=${saved.id}) AS metadata,
      (SELECT count(*)::int FROM shared_attachment_blobs WHERE tenant_id=${owner.currentTenantId} AND attachment_id=${saved.id}) AS bytes,
      (SELECT count(*)::int FROM shared_download_grants WHERE tenant_id=${owner.currentTenantId} AND attachment_id=${saved.id}) AS grants`);
    assert.deepEqual(visible.rows[0],{metadata:0,bytes:0,grants:0});

    // After a scoped scan starts, the worker submits the correction. Persistence must re-check authorization.
    const fresh=await makeCorrection(one.id);
    const freshPath=evidence(one.id,fresh.correction.id);
    mode='hold';
    const inScan=new Promise<void>(resolve=>{entered=resolve;});
    const inflight=Promise.resolve(call(staff,'POST',freshPath,input));
    await inScan;
    try {
      const proof=expectStatus(await add(staff,'inspection_evidence','Synthetic proof reference',{inspectionId:fresh.inspection.id,
        observed:'2026-12-10',category:'correction',observation:'Synthetic completed work',reference:'SYN-PROOF-C'}),201);
      expectStatus(await call(staff,'PATCH','/projects/'+one.id+'/inspection-corrections/'+fresh.correction.id,
        {action:'submit',expectedVersion:fresh.correction.version,evidenceId:proof.id}),200);
    } finally {release?.();}
    expectStatus(await inflight,403);
    assert.deepEqual(expectStatus(await call(staff,'GET',freshPath),200).files,[]);

    const remove=(u:Actor,expectedVersion:number)=>app.inject({method:'DELETE',url:base+pathOne+'/'+saved.id,headers:auth(u),payload:{expectedVersion}});
    expectStatus(await remove(staff,saved.version),403);
    expectStatus(await remove(owner,saved.version+1),404);
    expectStatus(await remove(owner,saved.version),200);
    expectStatus(await call(owner,'GET',filePath),404);
    expectStatus(await call(owner,'GET',annotations),404);
    expectStatus(await call(staff,'POST',annotations,{...note,requestId:randomUUID()}),404);
    const purge=await db.execute(sql`SELECT a.removed_at,a.removed_by,b.id AS byte_id FROM permit_dedicated_file_meta_staging_v1 a
      LEFT JOIN permit_dedicated_file_bytes_staging_v1 b ON b.tenant_id=a.tenant_id AND b.id=a.id
      WHERE a.tenant_id=${owner.currentTenantId} AND a.id=${saved.id}`);
    assert.ok(purge.rows[0]?.removed_at);
    assert.equal(purge.rows[0]?.removed_by,owner.id);
    assert.equal(purge.rows[0]?.byte_id,null);
    assert.equal((await call(staff,'GET',pathTwo+'/'+otherScope.id+'/content')).statusCode,200);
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
