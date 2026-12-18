import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { eq, sql } from 'drizzle-orm';

import { db } from '../src/db.js';
import { modules, tenantModules } from '../src/schema.js';
import { signToken } from '../src/lib/auth.js';
import { ATTACHMENT_SCAN_JOB, getAttachmentContent, listAttachments, setAttachmentScannerForTests, softDeleteAttachment } from '../src/lib/shared-attachments.js';
import { enqueueSharedJob, processSharedJobBatch } from '../src/lib/shared-background-jobs.js';
import { registerSharedPlatformRoutes } from '../src/routes/shared-platform-routes.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady, uniqueId } from './_setup.js';

test('disposable PostgreSQL: reserved correction files stay out of generic shared operations',async()=>{
  await ensureSchemaReady();
  const owner=await createTestUser(),tenantId=owner.currentTenantId!;
  const app=Fastify();
  let createdModule:string|null=null;
  try {
    const existing=(await db.select({id:modules.id}).from(modules).where(eq(modules.slug,'permit-warranty')).limit(1))[0];
    const moduleId=existing?.id??(createdModule=(await createTestModule('permit-warranty')).id);
    await db.insert(tenantModules).values({tenantId,moduleId,status:'enabled',source:'included',allowAllMembers:true});
    const auth={authorization:`Bearer ${signToken({userId:owner.id,email:owner.email,role:owner.role,
      tokenVersion:owner.tokenVersion,sessionType:'platform'})}`};
    await app.register(cookie,{secret:'disposable-test-cookie'});
    await registerSharedPlatformRoutes(app);
    await app.ready();
    const type='construction_correction_attachment_v1',objectId=uniqueId('correction');
    const grantsPath='/v1/tenants/'+tenantId+'/shared-platform/attachments/';
    const opsPath='/v1/tenants/'+tenantId+'/shared-platform/operations';
    const bytes=Buffer.from('Bounded synthetic proof bytes');
    const hash=createHash('sha256').update(bytes).digest('hex');
    async function fixture(objectType:string,scan:string) {
      const a=await db.execute(sql`INSERT INTO shared_attachments(tenant_id,module_id,object_type,object_id,
        original_name,storage_key,size_bytes,detected_mime_type,sha256,scan_status,created_by_user_id)
        VALUES (${tenantId},${moduleId},${objectType},${objectId},'synthetic-proof.txt',
        ${uniqueId('attachment-storage')},${bytes.length},'text/plain',${hash},${scan},${owner.id}) RETURNING id`);
      const attachmentId=String(a.rows[0].id);
      await db.execute(sql`INSERT INTO shared_attachment_blobs(tenant_id,attachment_id,content,content_length)
        VALUES (${tenantId},${attachmentId},${bytes},${bytes.length})`);
      return attachmentId;
    }
    const restricted=await fixture(type,'clean');
    const awaitingRescan=await fixture(type,'unavailable');
    const ordinary=await fixture('ordinary_fixture','clean');

    assert.deepEqual(await listAttachments({tenantId,moduleId,objectType:type,objectId}),[]);
    assert.equal(await getAttachmentContent({tenantId,moduleId,attachmentId:restricted}),null);
    assert.equal(await softDeleteAttachment({tenantId,moduleId,attachmentId:restricted,
      version:1,deletedByUserId:owner.id}),null);
    const ops=await app.inject({method:'GET',url:opsPath,headers:auth});
    assert.equal(ops.statusCode,200,ops.body);
    const attachments=ops.json().attachments as Array<{id:string}>;
    assert.ok(attachments.some(row=>row.id===ordinary));
    assert.ok(!attachments.some(row=>[restricted,awaitingRescan].includes(row.id)));

    const bad=await app.inject({method:'POST',url:grantsPath+restricted+'/download-grant',headers:auth,
      payload:{moduleSlug:'permit-warranty'}});
    assert.equal(bad.json().code,'ATTACHMENT_DOWNLOAD_UNAVAILABLE');
    const normal=await app.inject({method:'POST',url:grantsPath+ordinary+'/download-grant',headers:auth,
      payload:{moduleSlug:'permit-warranty'}});
    assert.equal(normal.statusCode,201,normal.body);
    const read=await app.inject({method:'GET',url:'/v1/shared-downloads/'+normal.json().grant.token});
    assert.equal(read.statusCode,200);
    assert.deepEqual(read.rawPayload,bytes);
    assert.equal(read.headers['cache-control'],'private, no-store');

    // Seed a dormant fixture reference directly to exercise defensive
    // consumption independently of the issuance guard.
    const token=randomBytes(32).toString('base64url'),tokenHash=createHash('sha256').update(token).digest('hex');
    await db.execute(sql`INSERT INTO shared_download_grants(tenant_id,module_id,attachment_id,token_hash,created_by_user_id,expires_at)
      VALUES (${tenantId},${moduleId},${restricted},${tokenHash},${owner.id},NOW()+INTERVAL '5 minute')`);
    const blocked=await app.inject({method:'GET',url:'/v1/shared-downloads/'+token});
    assert.equal(blocked.statusCode,404);
    assert.equal(blocked.json().code,'DOWNLOAD_GRANT_NOT_FOUND');
    const retained=await db.execute(sql`SELECT use_count FROM shared_download_grants WHERE tenant_id=${tenantId} AND token_hash=${tokenHash}`);
    assert.equal(retained.rows[0].use_count,0);

    setAttachmentScannerForTests({name:'disposable-fixture',configured:true,scan:async()=>'clean'});
    const rescan=await app.inject({method:'POST',url:grantsPath+awaitingRescan+'/rescan',headers:auth,
      payload:{moduleSlug:'permit-warranty'}});
    assert.equal(rescan.json().code,'ATTACHMENT_RESCAN_NOT_FOUND');
    const original=await db.execute(sql`SELECT scan_status FROM shared_attachments WHERE id=${awaitingRescan} AND tenant_id=${tenantId}`);
    assert.equal(original.rows[0].scan_status,'unavailable');

    const dormantRestricted = await fixture(type, 'pending'), regularPending = await fixture('ordinary_fixture', 'pending');
    let scanned = 0;
    setAttachmentScannerForTests({
      name: 'disposable-fixture', configured: true,
      scan: async () => { scanned += 1; return 'clean'; },
    });
    for (const attachmentId of [dormantRestricted, regularPending]) {
      await enqueueSharedJob({ tenantId, moduleId, handlerKey: ATTACHMENT_SCAN_JOB,
        payload: { attachmentId }, idempotencyKey: uniqueId('fixture-scan') });
    }
    await processSharedJobBatch({ workerId: 'disposable-custody-legacy-queue' });
    const scanResult = await db.execute<{id:string;scan_status:string;version:number}>(sql`
      SELECT id,scan_status,version FROM shared_attachments WHERE tenant_id=${tenantId}
        AND id IN (${dormantRestricted},${regularPending})`);
    assert.equal(scanned, 1, 'Only the ordinary queued file is sent to the scanner');
    const byId = new Map(scanResult.rows.map(row=>[row.id,[row.scan_status,row.version]]));
    assert.deepEqual(byId.get(dormantRestricted), ['pending',1]);
    assert.deepEqual(byId.get(regularPending), ['clean',2]);
  } finally {
    setAttachmentScannerForTests(null);
    await app.close();
    await cleanupUser(owner.id);
    if(createdModule)await cleanupModule(createdModule);
  }
});
