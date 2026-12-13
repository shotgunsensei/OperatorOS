import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

import { registerConstructionEvidenceStagingRoutes } from '../src/routes/construction-evidence-staging-routes.js';
import { setAttachmentScannerForTests } from '../src/lib/shared-attachments.js';
import { processSharedJob } from '../src/lib/shared-background-jobs.js';

test('disposable signed correction attachment contract fences files by assignment, safety scan and job',async()=>{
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
    // Never register this endpoint on the production app.
    registerConstructionEvidenceStagingRoutes(app,(raw:unknown)=>{
      const request=raw as {tenantModuleAccessLevel?:string;tenantContext?:{role:string}};
      return request.tenantModuleAccessLevel==='manager'||(request.tenantModuleAccessLevel==='user'&&
        ['owner','admin'].includes(request.tenantContext?.role??''));
    });
    await app.ready();
    const add=(u:Actor,kind:string,title:string,data:Record<string,string>)=>call(u,'POST','/industry-operations',{kind,title,data});
    const jobData={site:'Synthetic attachment worksite',owner:'Synthetic contractor',targetDate:'2026-12-23'};
    const one=expectStatus(await add(owner,'project','Synthetic job one',jobData),201);
    const two=expectStatus(await add(owner,'project','Synthetic job two',jobData),201);
    const makeCorrection=async(jobId:string)=>{
      const permit=expectStatus(await add(owner,'permit','Synthetic attachment permit',{projectId:jobId,authority:'Synthetic County',number:'',nextDate:'2026-12-09',note:''}),201);
      const inspection=expectStatus(await add(owner,'inspection','Synthetic inspection',{permitId:permit.id,date:'2026-12-09',inspector:'',result:''}),201);
      const attempt=expectStatus(await add(owner,'inspection_attempt','Synthetic failure',{inspectionId:inspection.id,occurred:'2026-12-09',
        inspector:'Synthetic Inspector',outcome:'corrections_required',findings:'Reference required',correctionDue:'2026-12-13',reference:'SYN-REF'}),201);
      return expectStatus(await call(owner,'POST','/projects/'+jobId+'/inspection-corrections',{
        action:'assign',failureId:attempt.id,assigneeId:staff.id,instructions:'Synthetic test only',
      }),201).record;
    };
    const c1=await makeCorrection(one.id),c2=await makeCorrection(two.id);
    const path=(job:string,correction:string)=>'/projects/'+job+'/corrections/'+correction+'/staged-evidence';
    const pathOne=path(one.id,c1.id),pathTwo=path(two.id,c2.id);
    const sample=Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n','ascii');
    const pdf={fileName:'fixture.pdf',mime:'application/pdf',contentBase64:sample.toString('base64')};
    const pngBytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jE9sAAAAASUVORK5CYII=','base64');
    const png={fileName:'fixture.png',mime:'image/png',contentBase64:pngBytes.toString('base64')};
    const sha=createHash('sha256').update(sample).digest('hex');
    expectStatus(await call(other,'GET',pathOne),404);
    expectStatus(await call(unassigned,'GET',pathOne),404);
    expectStatus(await call(unassigned,'POST',pathOne,pdf),404);
    expectStatus(await call(owner,'POST',pathOne,pdf),403);
    expectStatus(await call(staff,'POST',path(one.id,c2.id),pdf),404);
    assert.deepEqual(expectStatus(await call(staff,'GET',pathOne),200).files,[]);
    expectStatus(await call(staff,'POST',pathOne,pdf),503);
    setAttachmentScannerForTests({name:'permit-staging-synthetic-safety',configured:true,async scan(input){
      return input.detectedMimeType==='image/png'?'unavailable':'clean';
    }});
    expectStatus(await call(staff,'POST',pathOne,{...pdf,fileName:'../fixture.pdf'}),400);
    expectStatus(await call(staff,'POST',pathOne,{...pdf,mime:'image/png',fileName:'fake.png'}),400);
    expectStatus(await call(staff,'POST',pathOne,{...pdf,contentBase64:Buffer.concat([sample,Buffer.from('trailing-data')]).toString('base64')}),400);
    expectStatus(await call(staff,'POST',pathOne,{...pdf,contentBase64:Buffer.alloc(5*1024*1024+1,1).toString('base64')}),413);
    const receives=await Promise.all([call(staff,'POST',pathOne,pdf),call(staff,'POST',pathOne,pdf)]);
    assert.deepEqual(receives.map(r=>r.statusCode).sort(),[200,202],receives.map(r=>r.body).join(' / '));
    const saved=receives[0].json().file;
    assert.equal(saved.sha256,sha);
    assert.equal(receives[1].json().file.id,saved.id);
    assert.equal(saved.scanStatus,'pending');
    const otherScope=expectStatus(await call(staff,'POST',pathTwo,pdf),202).file;
    assert.notEqual(otherScope.id,saved.id);
    const unavailable=expectStatus(await call(staff,'POST',pathOne,png),202).file;
    const download=pathOne+'/'+saved.id+'/content';
    expectStatus(await call(staff,'GET',download),409);
    expectStatus(await call(staff,'GET',pathTwo+'/'+saved.id+'/content'),404);
    expectStatus(await call(other,'GET',download),404);
    expectStatus(await call(unassigned,'GET',download),404);

    // Claim only this fixture's two scan jobs, never another tenant or provider operation.
    for(const file of [saved,unavailable]){
      const queue:{rows:Record<string,unknown>[]}=await db.execute<Record<string,unknown>>(sql`UPDATE shared_jobs SET status='processing',lease_owner='permit-synthetic-file-scan',
        lease_expires_at=NOW()+INTERVAL '1 minute' WHERE tenant_id=${owner.currentTenantId}
        AND module_id=${fixtureModule.id} AND handler_key='shared.attachment.scan.v1'
        AND payload_json->>'attachmentId'=${file.id} AND status='pending' RETURNING *`);
      assert.equal(queue.rows.length,1);
      await processSharedJob(queue.rows[0]);
    }
    expectStatus(await call(staff,'GET',pathOne+'/'+unavailable.id+'/content'),409);
    const readable=await call(staff,'GET',download);
    assert.equal(readable.statusCode,200,readable.body);
    assert.equal(readable.headers['content-disposition'],"attachment; filename*=UTF-8''fixture.pdf");
    assert.equal(readable.headers['cache-control'],'private, no-store');
    assert.equal(readable.headers['x-content-type-options'],'nosniff');
    assert.equal(readable.headers['x-evidence-sha256'],sha);
    assert.deepEqual(readable.rawPayload,sample);
    assert.deepEqual((await call(owner,'GET',download)).rawPayload,sample);
    const live=expectStatus(await call(owner,'GET',pathOne),200).files.find((f:{id:string})=>f.id===saved.id);
    const remove=(u:Actor,expectedVersion:number)=>app.inject({method:'DELETE',url:base+pathOne+'/'+saved.id,headers:auth(u),payload:{expectedVersion}});
    expectStatus(await remove(staff,live.version),403);
    expectStatus(await remove(owner,live.version-1),404);
    expectStatus(await remove(owner,live.version),200);
    expectStatus(await call(staff,'GET',download),404);
    const purge=await db.execute(sql`SELECT a.blob_purged_at,b.attachment_id FROM shared_attachments a LEFT JOIN shared_attachment_blobs b
      ON b.attachment_id=a.id AND b.tenant_id=a.tenant_id WHERE a.tenant_id=${owner.currentTenantId} AND a.id=${saved.id}`);
    assert.ok(purge.rows[0]?.blob_purged_at);
    assert.equal(purge.rows[0]?.attachment_id,null);
  }finally{
    setAttachmentScannerForTests(null);
    await app.close();
    for(const membership of memberships){
      await db.delete(tenantUserModuleAccess).where(and(eq(tenantUserModuleAccess.tenantId,membership.tenantId),eq(tenantUserModuleAccess.userId,membership.userId)));
      await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,membership.tenantId),eq(tenantUsers.userId,membership.userId)));
    }
    const ids=actors.map(u=>u.currentTenantId);
    for(const tenantId of ids){
      await db.execute(sql`DELETE FROM shared_jobs WHERE tenant_id=${tenantId}`);
      await db.execute(sql`DELETE FROM shared_attachment_blobs WHERE tenant_id=${tenantId}`);
      await db.execute(sql`DELETE FROM shared_attachments WHERE tenant_id=${tenantId}`);
    }
    if(ids.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));
    }
    for(const user of [...actors].reverse())await cleanupUser(user.id);
    if(fixtureModule)await cleanupModule(fixtureModule.id);
  }
});
