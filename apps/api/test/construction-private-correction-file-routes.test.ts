import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import test from 'node:test';
import {eq,sql} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../src/db.js';
import {moduleWorkflowItems as items,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {permitWarrantyPrivateProofObjectType} from '../src/lib/private-proof-attachment.js';
import {ATTACHMENT_SCAN_JOB,setAttachmentScannerForTests} from '../src/lib/shared-attachments.js';
import {reviewConstructionDraftRetention} from '../src/lib/industry/construction-correction-store.js';
import {processSharedJob} from '../src/lib/shared-background-jobs.js';
import {registerConstructionCorrectionRoutes} from '../src/routes/construction-correction-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('private correction file pilot stages once and protects clean bytes across tenants and revisions',async()=>{
  await ensureSchemaReady();
  const app=fastify(), standard=fastify();
  type User=Awaited<ReturnType<typeof createTestUser>>;
  const users:User[]=[];
  const fixtureUser=async()=>{const u=await createTestUser();users.push(u);return u;};
  let mod:Awaited<ReturnType<typeof createTestModule>>|undefined;
  let tenantId:string|undefined;
  const base='/v1/modules/permit-warranty/projects';
  const proofType=permitWarrantyPrivateProofObjectType;
  try{
    registerConstructionCorrectionRoutes(standard,()=>false);
    assert.equal(standard.hasRoute({method:'POST',url:base+'/:projectId/inspection-corrections/:id/private-files'}),false);
    assert.equal(standard.hasRoute({method:'GET',url:base+'/:projectId/inspection-corrections/:id/private-files'}),false);
    const owner=await fixtureUser(),worker=await fixtureUser(),nextWorker=await fixtureUser(),outside=await fixtureUser();
    tenantId=owner.currentTenantId;
    mod=await createTestModule('permit-warranty');
    await db.insert(tenantModules).values([owner,outside].map(u=>({
      tenantId:u.currentTenantId,moduleId:mod!.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    for(const u of [worker,nextWorker]){
      await db.insert(tenantUsers).values({tenantId,userId:u.id,role:'member'});
      await db.insert(tenantUserModuleAccess).values({tenantId,userId:u.id,moduleId:mod.id,accessLevel:'user'});
    }
    await app.register(cookie);
    registerConstructionCorrectionRoutes(app,r=>(r as {user:{id:string}}).user.id===owner.id,{privateFilePilotTenantId:tenantId});
    await app.ready();
    const seed=async(itemType:string,data:Record<string,string>,status='active')=>{
      const [row]=await db.insert(items).values({tenantId:owner.currentTenantId,moduleSlug:'permit-warranty',
        itemType,title:'Synthetic correction custody',data,status,createdByUserId:owner.id}).returning();
      return row;
    };
    const project=await seed('industry_v1:project',{});
    const wrongProject=await seed('industry_v1:project',{});
    const permit=await seed('industry_v1:permit',{projectId:project.id});
    const inspection=await seed('industry_v1:inspection',{permitId:permit.id});
    const failed=await seed('industry_v1:inspection_attempt',{inspectionId:inspection.id,outcome:'corrections_required'});
    const data={projectId:project.id,failureId:failed.id,assigneeId:worker.id};
    const correction=await seed('construction_inspection_correction_v1',data,'assigned');
    const path=(projectId=project.id)=>base+'/'+projectId+'/inspection-corrections/'+correction.id+'/private-files';
    const request=(u:User,method:'GET'|'POST'|'PATCH',url:string,payload?:Record<string,unknown>)=>app.inject({method,url,payload,headers:{
      authorization:'Bearer '+signToken({userId:u.id,email:u.email,role:u.role,tokenVersion:u.tokenVersion,sessionType:'platform'}),
      'x-tenant-id':u===outside?outside.currentTenantId:owner.currentTenantId,
    }});
    const board=base+'/'+project.id+'/inspection-corrections';
    assert.deepEqual((await request(worker,'GET',board)).json().capabilities,{manager:false,privateFiles:true});
    const externalBoard=await request(outside,'GET',board);
    assert.equal(externalBoard.statusCode,200);
    assert.deepEqual(externalBoard.json(),{records:[],capabilities:{manager:false}});
    const contents=(text:string)=>{const b=Buffer.from(text);return {
      bytes:b,sha256:createHash('sha256').update(b).digest('hex'),contentBase64:b.toString('base64'),
    };};
    const scanExactFixture=async(attachmentId:string,expected:ReturnType<typeof contents>,outcome:'clean'|'unavailable')=>{
      // Claim only this fixture's job. Run the shared scan handler itself and
      // inject only the isolated vendor response, not the stored row state.
      const lease='permit-fixture-'+randomUUID();
      const claimed=await db.execute(sql`UPDATE shared_jobs SET status='processing',lease_owner=${lease}
        WHERE tenant_id=${tenantId} AND module_id=${mod!.id} AND handler_key=${ATTACHMENT_SCAN_JOB}
          AND payload_json->>'attachmentId'=${attachmentId} AND status='pending' RETURNING *`);
      assert.equal(claimed.rows.length,1);
      const delivered:unknown[]=[];
      setAttachmentScannerForTests({name:'permit-exact-fixture',configured:true,async scan(input){
        delivered.push(input);return outcome;
      }});
      try{await processSharedJob(claimed.rows[0]);}
      finally{setAttachmentScannerForTests(null);}
      assert.deepEqual(delivered,[{content:expected.bytes,detectedMimeType:'application/pdf',sha256:expected.sha256}]);
      const processed=await db.execute(sql`SELECT status FROM shared_jobs WHERE id=${String(claimed.rows[0].id)} AND tenant_id=${tenantId}`);
      assert.equal(processed.rows[0]?.status,'completed');
    };
    const {bytes,...proof}=contents('%PDF-1.7\n%Fictional inspection evidence\n');
    const input={...proof,mimeType:'application/pdf',requestId:randomUUID(),expectedVersion:correction.version};
    for(const u of [owner,outside,nextWorker])assert.equal((await request(u,'POST',path(),input)).statusCode,404);
    assert.equal((await request(worker,'POST',path(wrongProject.id),input)).statusCode,404);
    const wrong=contents('not a PDF');
    assert.equal((await request(worker,'POST',path(),{...input,sha256:wrong.sha256,contentBase64:wrong.contentBase64})).statusCode,400);
    const created=await request(worker,'POST',path(),input);
    assert.equal(created.statusCode,201,created.body);
    assert.equal(created.headers['cache-control'],'private, no-store');
    const file=created.json().file;
    assert.equal(file.scanStatus,'pending');
    assert.equal(file.sha256,proof.sha256);
    const retry=await request(worker,'POST',path(),input);
    assert.equal(retry.statusCode,200,retry.body);
    assert.equal(retry.json().file.id,file.id);
    assert.equal(retry.json().duplicate,true);
    const changed=contents('%PDF-1.7\n%different synthetic evidence\n');
    assert.equal((await request(worker,'POST',path(),{...input,sha256:changed.sha256,contentBase64:changed.contentBase64})).statusCode,409);
    const freshKeyDuplicate=await request(worker,'POST',path(),{...input,requestId:randomUUID()});
    assert.equal(freshKeyDuplicate.statusCode,409,freshKeyDuplicate.body);
    assert.match(freshKeyDuplicate.json().error,/already staged/);
    const list=path()+'?revision='+correction.version;
    assert.deepEqual((await request(worker,'GET',list)).json(),{files:[file]});
    for(const u of [owner,outside,nextWorker])assert.equal((await request(u,'GET',list)).statusCode,404);
    assert.equal((await request(worker,'GET',path(wrongProject.id)+'?revision='+correction.version)).statusCode,404);
    assert.equal((await request(worker,'GET',path()+'?revision='+(correction.version+1))).statusCode,404);
    const qs='?revision='+correction.version+'&sha256='+proof.sha256;
    const status=path()+'/'+file.id+'/status'+qs,download=path()+'/'+file.id+'/download'+qs;
    assert.equal((await request(worker,'GET',status)).json().file.scanStatus,'pending');
    assert.equal((await request(owner,'GET',status)).statusCode,404);
    assert.equal((await request(owner,'GET',download)).statusCode,404);
    assert.equal((await request(outside,'GET',status)).statusCode,404);
    assert.equal((await request(nextWorker,'GET',status)).statusCode,404);
    await scanExactFixture(file.id,{bytes,...proof},'clean');
    assert.equal((await request(worker,'GET',status)).json().file.scanStatus,'clean');
    assert.deepEqual((await request(worker,'GET',list)).json(),{files:[{...file,attachmentVersion:file.attachmentVersion+1,scanStatus:'clean'}]});
    assert.equal((await request(worker,'GET',download)).statusCode,404);
    assert.equal((await request(owner,'GET',download)).statusCode,404);
    const wrongDigest=proof.sha256=== '0'.repeat(64) ? '1'.repeat(64) : '0'.repeat(64);
    assert.equal((await request(worker,'GET',status.replace(proof.sha256,wrongDigest))).statusCode,404);
    assert.equal((await request(worker,'GET',status.replace('revision='+correction.version,'revision='+(correction.version+1)))).statusCode,404);
    const {rows}=await db.execute<{count:number}>(sql`SELECT count(*)::int AS count FROM shared_attachments
      WHERE tenant_id=${tenantId} AND object_type=${proofType}`);
    assert.equal(rows[0]?.count,1);
    const archived=await seed('construction_inspection_correction_v1',data,'assigned');
    const archivedPath=path().replace(correction.id,archived.id);
    const second=await request(worker,'POST',archivedPath,{...input,expectedVersion:archived.version});
    assert.equal(second.statusCode,201,second.body);
    await db.update(items).set({version:correction.version+1,data:{...data,assigneeId:nextWorker.id}}).where(eq(items.id,correction.id));
    assert.equal((await request(owner,'GET',download)).statusCode,404);
    assert.equal((await request(owner,'GET',status)).statusCode,404);
    assert.equal((await request(worker,'POST',path(),input)).statusCode,404);
    assert.equal((await request(worker,'GET',list)).statusCode,404);
    assert.deepEqual((await request(nextWorker,'GET',path()+'?revision='+(correction.version+1))).json(),{files:[]});
    assert.equal((await request(nextWorker,'POST',path(),{...input,expectedVersion:correction.version+1})).statusCode,201);

    // Purged content must never be reconstructed from a replay even while the assignment is open.
    const oldFile=second.json().file.id;
    await scanExactFixture(oldFile,{bytes,...proof},'unavailable');
    const archivedStatus=archivedPath+'/'+oldFile+'/status?revision='+archived.version+'&sha256='+proof.sha256;
    assert.equal((await request(worker,'GET',archivedStatus)).json().file.scanStatus,'unavailable');
    const managerScope={tenantId,projectId:project.id,actorId:owner.id,manager:true};
    assert.equal(await reviewConstructionDraftRetention(managerScope,archived.id,archived.version,oldFile),'preserve');
    await db.execute(sql`UPDATE shared_attachments SET retention_until=NOW()-interval '1 second'
      WHERE id=${oldFile} AND tenant_id=${tenantId}`);
    assert.equal(await reviewConstructionDraftRetention(managerScope,archived.id,archived.version,oldFile),'expired_unsubmitted_current_draft');
    assert.equal(await reviewConstructionDraftRetention({...managerScope,tenantId:outside.currentTenantId},archived.id,archived.version,oldFile),'preserve');
    assert.equal(await reviewConstructionDraftRetention({...managerScope,manager:false},archived.id,archived.version,oldFile),'preserve');
    assert.equal(await reviewConstructionDraftRetention(managerScope,archived.id,archived.version+1,oldFile),'preserve');
    assert.equal((await request(worker,'GET',archivedStatus)).statusCode,404);
    assert.deepEqual((await request(worker,'GET',archivedPath+'?revision='+archived.version)).json(),{files:[]});
    const retained=await db.execute(sql`SELECT file.deleted_at,blob.content FROM shared_attachments file
      JOIN shared_attachment_blobs blob ON blob.tenant_id=file.tenant_id AND blob.attachment_id=file.id
      WHERE file.tenant_id=${tenantId} AND file.id=${oldFile}`);
    assert.deepEqual(retained.rows,[{deleted_at:null,content:bytes}]);
    await db.execute(sql`UPDATE shared_attachments SET retention_until=NOW()+interval '1 day'
      WHERE id=${oldFile} AND tenant_id=${tenantId}`);

    await db.execute(sql`DELETE FROM shared_attachment_blobs WHERE tenant_id=${tenantId} AND attachment_id=${oldFile}`);
    await db.execute(sql`UPDATE shared_attachments SET blob_purged_at=NOW() WHERE tenant_id=${tenantId} AND id=${oldFile}`);
    assert.equal((await request(worker,'POST',archivedPath,{...input,expectedVersion:archived.version})).statusCode,409);
    assert.equal((await db.execute(sql`SELECT 1 FROM shared_attachment_blobs WHERE tenant_id=${tenantId} AND attachment_id=${oldFile}`)).rows.length,0);
    const review=await seed('construction_inspection_correction_v1',data,'assigned');
    const baseReview=base+'/'+project.id+'/inspection-corrections/'+review.id;
    const uploaded=await request(worker,'POST',baseReview+'/private-files',{...input,requestId:randomUUID(),expectedVersion:review.version});
    assert.equal(uploaded.statusCode,201,uploaded.body);
    const pending=uploaded.json().file;
    const [evidence]=await db.insert(items).values({tenantId:owner.currentTenantId,moduleSlug:'permit-warranty',
      itemType:'industry_v1:inspection_evidence',title:'Fictional repair reference',status:'active',
      data:{inspectionId:inspection.id,category:'photo_reference',reference:'Fictional field photo',observed:'2026-12-21'},
      createdAt:new Date('2026-12-21T10:30:00Z'),createdByUserId:worker.id}).returning();
    await db.update(items).set({createdAt:new Date('2026-12-21T09:30:00Z'),data:{...failed.data,occurred:'2026-12-21'}}).where(eq(items.id,failed.id));
    const submit={action:'submit',expectedVersion:review.version,evidenceId:evidence.id,
      privateFile:{id:pending.id,attachmentVersion:pending.attachmentVersion,sha256:pending.sha256}};
    assert.equal((await request(worker,'PATCH',baseReview,submit)).statusCode,409);
    await scanExactFixture(pending.id,{bytes,...proof},'clean');
    assert.equal((await request(worker,'PATCH',baseReview,submit)).statusCode,409);
    const sent=await request(worker,'PATCH',baseReview,{...submit,
      privateFile:{...submit.privateFile,attachmentVersion:pending.attachmentVersion+1}});
    assert.equal(sent.statusCode,200,sent.body);
    assert.equal(sent.json().record.status,'submitted');
    assert.equal(sent.json().record.data.privateEvidenceVersion,evidence.version);
    const sentVersion=sent.json().record.version;
    assert.equal(await reviewConstructionDraftRetention(managerScope,review.id,sentVersion,pending.id),'preserve');

    const currentDownload=baseReview+'/private-files/'+pending.id+'/download?revision='+sentVersion+'&sha256='+pending.sha256;
    const managerProof=await request(owner,'GET',currentDownload);
    assert.equal(managerProof.statusCode,200,managerProof.body);
    assert.deepEqual(managerProof.rawPayload,bytes);
    assert.equal(managerProof.headers['content-disposition'],'attachment; filename="inspection-proof.pdf"');
    assert.equal(managerProof.headers['x-content-type-options'],'nosniff');
    assert.equal(managerProof.headers['cache-control'],'private, no-store');
    assert.equal((await request(worker,'GET',currentDownload)).statusCode,404);
    assert.equal((await request(nextWorker,'GET',currentDownload)).statusCode,404);
    assert.equal((await request(owner,'GET',currentDownload.replace('revision='+sentVersion,'revision='+review.version))).statusCode,404);
    // A reference changed after the worker pinned the exact submitted bytes.
    // Neither a manager read nor a passing inspection may reuse the old grant.
    await db.update(items).set({version:evidence.version+1}).where(eq(items.id,evidence.id));
    assert.equal((await request(owner,'GET',currentDownload)).statusCode,404);
    const pass=await seed('industry_v1:inspection_attempt',{inspectionId:inspection.id,outcome:'passed',
      occurred:'2026-12-22',reference:'Synthetic passing authority reference'});
    assert.equal((await request(owner,'PATCH',baseReview,{action:'verify',expectedVersion:sentVersion,reinspectionId:pass.id})).statusCode,409);
    const returned=await request(owner,'PATCH',baseReview,{action:'return',requestId:randomUUID(),expectedVersion:sentVersion,
      expectedEvidenceId:evidence.id,expectedEvidenceVersion:evidence.version+1,reason:'Synthetic review returned to worker.'});
    assert.equal(returned.statusCode,200,returned.body);
    assert.equal(returned.json().record.data.privateFile,undefined);
    assert.equal(returned.json().record.data.privateEvidenceVersion,undefined);
    assert.equal((await request(owner,'GET',currentDownload.replace('revision='+sentVersion,'revision='+returned.json().record.version))).statusCode,404);

  }finally{
    await app.close();await standard.close();
    if(tenantId){
      if(mod)await db.execute(sql`DELETE FROM shared_jobs WHERE tenant_id=${tenantId} AND module_id=${mod.id} AND handler_key=${ATTACHMENT_SCAN_JOB}`);
      await db.execute(sql`DELETE FROM shared_attachment_blobs
        WHERE tenant_id=${tenantId} AND attachment_id IN (SELECT id FROM shared_attachments WHERE tenant_id=${tenantId} AND object_type=${proofType})`);
      await db.execute(sql`DELETE FROM shared_attachments WHERE tenant_id=${tenantId} AND object_type=${proofType}`);
    }
    for(const u of [...users].reverse())await cleanupUser(u.id);
    if(mod)await cleanupModule(mod.id);
  }
});
