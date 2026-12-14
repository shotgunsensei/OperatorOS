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

test('strict single-image private evidence supports a signed proven byte round-trip',async()=>{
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
    },{profile:'strict_single_png'});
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

    const p1=await makeCorrection(one.id),sameJob=await makeCorrection(one.id),p2=await makeCorrection(two.id);
    const endpoint=(job:string,correction:string)=>'/projects/'+job+'/corrections/'+correction+'/single-png-evidence-test';
    const onePath=endpoint(one.id,p1.correction.id),sameJobPath=endpoint(one.id,sameJob.correction.id),otherJob=endpoint(two.id,p2.correction.id);
    const fixture=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgZGIGAAAOAAfXb+R4AAAAAElFTkSuQmCC','base64');
    const another=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYWUDAAAgABC75asMAAAAAElFTkSuQmCC','base64');
    const metadata=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADnRFWHR0ZXN0AHN5bnRoZXRpY2Gk3AAAAAAMSURBVHicY2BkYgYAAA4AB9dv5HgAAAAASUVORK5CYII=','base64');
    const input=(bytes:Buffer,expectedCorrectionVersion=1)=>({fileName:'permit-reviewed-image.png',mime:'image/png',contentBase64:bytes.toString('base64'),
      expectedCorrectionVersion,expectedSha256:createHash('sha256').update(bytes).digest('hex')});
    expectStatus(await call(other,'POST',onePath,input(fixture)),404);
    expectStatus(await call(unassigned,'POST',onePath,input(fixture)),404);
    expectStatus(await call(owner,'POST',onePath,input(fixture)),403);
    expectStatus(await call(staff,'POST',endpoint(one.id,p2.correction.id),input(fixture)),404);
    expectStatus(await call(staff,'POST',onePath,{...input(fixture),mime:'image/jpeg'}),400);
    expectStatus(await call(staff,'POST',onePath,{...input(fixture),fileName:'original-personal-name.png'}),400);
    expectStatus(await call(staff,'POST',onePath,input(metadata)),400);
    expectStatus(await call(staff,'POST',onePath,input(Buffer.concat([fixture,Buffer.from([0])]))),400);
    assert.equal(scans,0);
    mode='unavailable';
    expectStatus(await call(staff,'POST',onePath,input(fixture)),503);
    mode='clean';
    const pair=await Promise.all([call(staff,'POST',onePath,input(fixture)),call(staff,'POST',onePath,input(fixture))]);
    assert.deepEqual(pair.map(r=>r.statusCode).sort(),[200,201],pair.map(r=>r.body).join(' / '));
    const saved=pair[0].json().file;
    assert.equal(pair[1].json().file.id,saved.id);
    expectStatus(await call(staff,'POST',onePath,input(another)),409);
    expectStatus(await call(staff,'POST',sameJobPath,input(fixture)),409);
    assert.deepEqual(expectStatus(await call(staff,'GET',sameJobPath),200).files,[]);
    const path=onePath+'/'+saved.id+'/content';
    expectStatus(await call(staff,'GET',otherJob+'/'+saved.id+'/content'),404);
    expectStatus(await call(unassigned,'GET',path),404);
    expectStatus(await call(other,'GET',path),404);
    const bytes=await call(owner,'GET',path);
    assert.equal(bytes.statusCode,200,bytes.body);
    assert.deepEqual(bytes.rawPayload,fixture);
    assert.equal(bytes.headers['content-disposition'],"attachment; filename*=UTF-8''permit-reviewed-image.png");
    assert.equal(bytes.headers['x-evidence-sha256'],input(fixture).expectedSha256);
    assert.equal(bytes.headers['cache-control'],'private, no-store');
    // Only a synthetic corrected record changes the assignment stage during the scanner handshake.
    mode='hold';
    const started=new Promise<void>(resolve=>{entered=resolve;});
    const active=Promise.resolve(call(staff,'POST',otherJob,input(another)));await started;
    try{
      const proof=expectStatus(await add(staff,'inspection_evidence','Synthetic corrected proof',{inspectionId:p2.inspection.id,
        observed:'2026-12-10',category:'correction',observation:'Synthetic repair complete',reference:'PNG-REF'}),201);
      expectStatus(await call(staff,'PATCH','/projects/'+two.id+'/inspection-corrections/'+p2.correction.id,{
        action:'submit',expectedVersion:p2.correction.version,evidenceId:proof.id}),200);
    }finally{release?.();}
    expectStatus(await active,403);
    assert.deepEqual(expectStatus(await call(staff,'GET',otherJob),200).files,[]);
    // Simulate a trusted workflow advancing the same correction without changing its final status or assignee.
    // Checking only authorization and status after scanning would accept a stale capture across that revision.
    const race=await makeCorrection(two.id);
    const racePath=endpoint(two.id,race.correction.id);
    mode='hold';
    const scanEntered=new Promise<void>(resolve=>{entered=resolve;});
    const slow=Promise.resolve(call(staff,'POST',racePath,input(another)));
    await scanEntered;
    try{
      await db.transaction(async tx=>{
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+owner.currentTenantId+':permit-warranty'},0))`);
        const result=await tx.update(moduleWorkflowItems).set({version:2})
          .where(and(eq(moduleWorkflowItems.tenantId,owner.currentTenantId),eq(moduleWorkflowItems.id,race.correction.id),
            eq(moduleWorkflowItems.version,1))).returning({id:moduleWorkflowItems.id});
        assert.equal(result.length,1);
      });
    }finally{release?.();}
    const stale=expectStatus(await slow,409);
    assert.equal(stale.error,'Reload the current assigned correction. No bytes were stored.');
    const before=scans;
    mode='clean';
    const {expectedCorrectionVersion: _oldVersion,...unversioned}=input(another);
    expectStatus(await call(staff,'POST',racePath,unversioned),400);
    expectStatus(await call(staff,'POST',racePath,input(another)),409);
    assert.equal(scans,before,'stale or unversioned upload may not reach scanning');
    assert.deepEqual(expectStatus(await call(staff,'GET',racePath),200).files,[]);
    const current=expectStatus(await call(staff,'POST',racePath,input(another,2)),201).file;
    const download=await call(staff,'GET',racePath+'/'+current.id+'/content');
    assert.equal(download.statusCode,200,download.body);
    assert.deepEqual(download.rawPayload,another);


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
