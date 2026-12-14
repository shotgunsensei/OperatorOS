import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import { moduleWorkflowItems as items, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { processSharedJobBatch } from '../src/lib/shared-background-jobs.js';
import { setAttachmentScannerForTests } from '../src/lib/shared-attachments.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

test('Assigned Permit worker uploads once; only current scoped reviewers can download clean exact bytes', async () => {
  await ensureSchemaReady();
  const { mountPermitCorrectionFilePilot }=await import('../src/routes/permit-correction-file-pilot.js');
  const {commandConstructionCorrection}=await import('../src/lib/industry/construction-correction-store.js');
  const Fastify=(await import('fastify')).default;
  const cookie=(await import('@fastify/cookie')).default;
  const {signToken}=await import('../src/lib/auth.js');
  const app=Fastify(), off=Fastify();
  const module=await createTestModule('permit-warranty');
  const title='Synthetic inspection';
  const [manager,worker,inTenant,outsider]=await Promise.all([createTestUser(),createTestUser(),createTestUser(),createTestUser()]);
  const tenant=manager.currentTenantId;
  type Actor=typeof manager;
  let finishScan:'clean'|'unavailable'='unavailable';
  setAttachmentScannerForTests({name:'disposable-permit-fixture',configured:true,async scan(){return finishScan;}});
  try {
    await db.insert(tenantUsers).values([worker,inTenant].map(a=>({tenantId:tenant,userId:a.id,role:'member'})));
    await db.insert(tenantModules).values([tenant,outsider.currentTenantId].map(tenantId=>({
      tenantId,moduleId:module.id,status:'enabled',source:'admin',allowAllMembers:true,
    })));
    await db.insert(tenantUserModuleAccess).values([manager,worker,inTenant].map(a=>({
      tenantId:tenant,moduleId:module.id,userId:a.id,accessLevel:a===manager?'manager':'user',
    })));
    const scope={tenantId:tenant,moduleSlug:'permit-warranty',createdByUserId:manager.id,title};
    const [project,otherProject]=await db.insert(items).values([1,2].map(()=>({
      ...scope,itemType:'industry_v1:project',status:'active',data:{},
    }))).returning();
    const add=async(itemType:string,data:Record<string,string>,creator=manager.id)=>{
      const [row]=await db.insert(items).values({...scope,itemType,status:'recorded',data,createdByUserId:creator}).returning();
      return row;
    };
    const permit=await add('industry_v1:permit',{projectId:project.id});
    const inspection=await add('industry_v1:inspection',{permitId:permit.id});
    const failure=await add('industry_v1:inspection_attempt',{inspectionId:inspection.id,outcome:'corrections_required',occurred:'2026-12-10'});
    const proof=await add('industry_v1:inspection_evidence',{inspectionId:inspection.id,category:'photo_reference',reference:'SYNTHETIC-PROOF',observed:'2026-12-11'},worker.id);
    const secondProof=await add('industry_v1:inspection_evidence',{inspectionId:inspection.id,category:'photo_reference',reference:'SECOND-SYNTHETIC-PROOF',observed:'2026-12-11'},worker.id);
    const [correction,otherCorrection]=await db.insert(items).values([1,2].map(()=>({
      ...scope,itemType:'construction_inspection_correction_v1',status:'assigned',
      data:{projectId:project.id,assigneeId:worker.id,failureId:failure.id},
    }))).returning();
    const base='/v1/modules/permit-warranty/projects/'+project.id+'/inspection-corrections/'+correction.id+'/private-file-pilot';
    await app.register(cookie);
    assert.equal(await mountPermitCorrectionFilePilot(off,tenant,{}),false);
    assert.equal(await mountPermitCorrectionFilePilot(app,tenant,process.env),true);
    await off.ready();await app.ready();
    assert.equal((await off.inject({method:'POST',url:base})).statusCode,404);
    const headers=(actor:Actor)=>({authorization:'Bearer '+signToken({
      userId:actor.id,email:actor.email,role:actor.role,tokenVersion:actor.tokenVersion,sessionType:'platform',
    }),'x-tenant-id':actor===outsider?outsider.currentTenantId:tenant});
    const call=(actor:Actor,method:'POST'|'GET',url:string,payload?:unknown)=>app.inject({
      method,url,headers:headers(actor),...(payload?{payload:payload as Record<string,unknown>}:{})});
    const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=','base64');
    const digest=createHash('sha256').update(bytes).digest('hex');
    const form={requestId:randomUUID(),expectedVersion:correction.version,evidenceId:proof.id,evidenceVersion:proof.version,mime:'image/png',contentBase64:bytes.toString('base64')};
    assert.equal((await call(inTenant,'POST',base,form)).statusCode,404);
    assert.equal((await call(manager,'POST',base,form)).statusCode,404);
    assert.equal((await call(outsider,'POST',base,form)).statusCode,404);
    assert.equal((await call(worker,'POST',base,{...form,expectedVersion:99})).statusCode,409);
    assert.equal((await call(worker,'POST',base,{...form,mime:'application/pdf'})).statusCode,400);
    assert.equal((await call(worker,'POST',base,{...form,evidenceVersion:proof.version+1})).statusCode,404);
    const race=await Promise.all([call(worker,'POST',base,form),call(worker,'POST',base,form)]);
    assert.deepEqual(race.map(response=>response.statusCode).sort(),[200,201]);
    const info=race.find(response=>response.statusCode===201)!.json();
    assert.deepEqual(race.find(response=>response.statusCode===200)!.json(),{...info,replayed:true});
    assert.deepEqual(Object.keys(info).sort(),['id','mime','replayed','sha256','size']);
    assert.equal(info.sha256,digest);
    assert.equal(info.size,bytes.length);
    const same=await call(worker,'POST',base,form);
    assert.equal(same.statusCode,200,same.body);
    assert.deepEqual(same.json(),{...info,replayed:true});
    assert.equal((await call(worker,'POST',base,{...form,requestId:randomUUID()})).statusCode,409);
    const read=base+'/'+info.id+'?version='+correction.version;
    assert.equal((await call(manager,'GET',read)).statusCode,409); // pending
    await processSharedJobBatch({workerId:'synthetic-permit-worker'});
    assert.equal((await call(manager,'GET',read)).statusCode,409); // scanner unavailable
    // Use a distinct still-active assignment, not a generic rescan or a
    // manually rewritten safety result, to exercise the clean path.
    finishScan='clean';
    const second=base.replace(correction.id,otherCorrection.id);
    const secondUpload=await call(worker,'POST',second,{...form,requestId:randomUUID(),expectedVersion:otherCorrection.version,evidenceId:secondProof.id,evidenceVersion:secondProof.version});
    assert.equal(secondUpload.statusCode,201,secondUpload.body);
    await processSharedJobBatch({workerId:'synthetic-permit-worker'});
    const correctionScope={tenantId:tenant,actorId:worker.id,projectId:project.id,manager:false};
    assert.equal((await call(manager,'GET',second+'/'+secondUpload.json().id+'?version='+otherCorrection.version)).statusCode,409);
    const submitted=await commandConstructionCorrection(correctionScope,otherCorrection.id,{action:'submit',expectedVersion:otherCorrection.version,evidenceId:secondProof.id});
    const secondRead=second+'/'+secondUpload.json().id+'?version='+submitted.version;
    for(const actor of [manager,worker]){
      const download=await call(actor,'GET',secondRead);
      assert.equal(download.statusCode,200,download.body);
      assert.equal(download.headers['cache-control'],'private, no-store');
      assert.equal(download.headers['x-content-type-options'],'nosniff');
      assert.match(String(download.headers['content-disposition']),/^attachment;/);
      assert.deepEqual(download.rawPayload,bytes);
    }
    await db.update(items).set({version:secondProof.version+1}).where(and(eq(items.tenantId,tenant),eq(items.id,secondProof.id)));
    assert.equal((await call(manager,'GET',secondRead)).statusCode,404);
    await db.update(items).set({version:secondProof.version}).where(and(eq(items.tenantId,tenant),eq(items.id,secondProof.id)));
    assert.equal((await call(manager,'GET',secondRead.replace('?version='+submitted.version,'?version='+otherCorrection.version))).statusCode,409);
    assert.equal((await call(inTenant,'GET',secondRead)).statusCode,404);
    assert.equal((await call(outsider,'GET',secondRead)).statusCode,404);
    assert.equal((await call(manager,'GET',secondRead.replace(project.id,otherProject.id))).statusCode,404);
    assert.equal((await call(manager,'GET',secondRead.replace(otherCorrection.id,correction.id).replace('?version='+submitted.version,'?version='+correction.version))).statusCode,404);
    await db.delete(tenantUserModuleAccess).where(and(eq(tenantUserModuleAccess.tenantId,tenant),
      eq(tenantUserModuleAccess.userId,manager.id),eq(tenantUserModuleAccess.moduleId,module.id)));
    assert.equal((await call(manager,'GET',secondRead)).statusCode,404,'tenant ownership alone is not a private file grant');
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,moduleId:module.id,userId:manager.id,accessLevel:'manager'});

    await db.update(items).set({version:submitted.version+1}).where(and(eq(items.tenantId,tenant),eq(items.id,otherCorrection.id)));
    assert.equal((await call(manager,'GET',secondRead)).statusCode,409);
    await db.update(items).set({version:submitted.version}).where(and(eq(items.tenantId,tenant),eq(items.id,otherCorrection.id)));
    // A retained blob is not readable after its explicit custody window.
    await db.execute(sql`UPDATE shared_attachments SET retention_until=NOW()-INTERVAL '1 minute'
      WHERE tenant_id=${tenant} AND object_id=${secondUpload.json().id}`);
    assert.equal((await call(manager,'GET',secondRead)).statusCode,409);
    const stored=await db.execute(sql`SELECT COUNT(*)::int AS n FROM shared_attachments WHERE tenant_id=${tenant}`);
    assert.equal(stored.rows[0]?.n,2,'one durable file per exact assignment version');

  } finally {
    setAttachmentScannerForTests(null);
    await app.close();await off.close();
    await db.execute(sql`DELETE FROM shared_jobs WHERE tenant_id=${tenant}`);
    await db.execute(sql`DELETE FROM shared_attachment_blobs WHERE tenant_id=${tenant}`);
    await db.execute(sql`DELETE FROM shared_attachments WHERE tenant_id=${tenant}`);
    await db.delete(items).where(eq(items.tenantId,tenant));
    for(const actor of [outsider,inTenant,worker,manager])await cleanupUser(actor.id);
    await cleanupModule(module.id);
  }
});
