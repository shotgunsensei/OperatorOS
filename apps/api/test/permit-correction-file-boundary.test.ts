import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import { createAttachment, getAttachmentContent, listAttachments, setAttachmentScannerForTests, softDeleteAttachment } from '../src/lib/shared-attachments.js';
import { createAttachmentDownloadGrant, listSharedPlatformOperations, requestAttachmentRescan } from '../src/lib/shared-platform-control-plane.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

test('Private Permit correction files are not exposed by generic attachment operations', async () => {
  await ensureSchemaReady();
  const module = await createTestModule('permit-warranty');
  const actor = await createTestUser();
  const tenantId = actor.currentTenantId;
  const lookup = { tenantId, moduleId: module.id, objectType: 'permit_correction_file_v1', objectId: randomUUID() };
  try {
    const file = await createAttachment({
      ...lookup, originalName:'synthetic-inspection.png', createdByUserId:actor.id,
      content:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=','base64'),
      declaredMimeType:'image/png',
    });
    const attachmentId = String(file.id);
    // Fixture state for policy checks only. A future document intake must run
    // the actual scanner worker and independently pin the signed correction.
    await db.execute(sql`UPDATE shared_attachments SET scan_status='clean' WHERE tenant_id=${tenantId} AND id=${attachmentId}`);
    assert.deepEqual(await listAttachments(lookup), [], 'ordinary attachment metadata list is not a Permit custody read');
    assert.deepEqual((await listSharedPlatformOperations({tenantId})).attachments, []);
    assert.equal(await getAttachmentContent({tenantId,moduleId:module.id,attachmentId}), null);
    assert.equal(await getAttachmentContent({...lookup,attachmentId}), null);
    await assert.rejects(createAttachmentDownloadGrant({
      tenantId,moduleId:module.id,attachmentId,actorUserId:actor.id,
    }),{ code:'ATTACHMENT_DOWNLOAD_UNAVAILABLE' });
    assert.equal(await softDeleteAttachment({...lookup,attachmentId,deletedByUserId:actor.id,version:1}),null);
    setAttachmentScannerForTests({name:'permit-private-fixture',configured:true,async scan(){return 'clean';}});
    try {
      await db.execute(sql`UPDATE shared_attachments SET scan_status='unavailable' WHERE tenant_id=${tenantId} AND id=${attachmentId}`);
      await assert.rejects(requestAttachmentRescan({tenantId,moduleId:module.id,attachmentId,actorUserId:actor.id}),
        {code:'ATTACHMENT_RESCAN_NOT_FOUND'});
    } finally {setAttachmentScannerForTests(null);}

    const {rows}=await db.execute(sql`SELECT id, deleted_at FROM shared_attachments WHERE tenant_id=${tenantId} AND id=${attachmentId}`);
    assert.equal(rows.length,1);
    assert.equal(rows[0]?.deleted_at,null);
    const other = { ...lookup, objectType:'synthetic_general_file', objectId:randomUUID() };
    const ordinary=await createAttachment({...other,originalName:'public-test-note.txt',
      content:Buffer.from('Synthetic unrelated file'),declaredMimeType:'text/plain',createdByUserId:actor.id});
    const ordinaryId=String(ordinary.id);
    await db.execute(sql`UPDATE shared_attachments SET scan_status='clean' WHERE tenant_id=${tenantId} AND id=${ordinaryId}`);
    assert.equal((await listAttachments(other)).length,1);
    assert.equal((await listSharedPlatformOperations({tenantId})).attachments[0]?.id,ordinaryId);
    assert.equal((await getAttachmentContent({...other,attachmentId:ordinaryId}))?.content.toString(),'Synthetic unrelated file');
    assert.ok((await createAttachmentDownloadGrant({tenantId,moduleId:module.id,attachmentId:ordinaryId,actorUserId:actor.id})).id);

  } finally {
    await db.execute(sql`DELETE FROM shared_download_grants WHERE tenant_id=${tenantId}`);
    await db.execute(sql`DELETE FROM shared_jobs WHERE tenant_id=${tenantId}`);
    await db.execute(sql`DELETE FROM shared_attachment_blobs WHERE tenant_id=${tenantId}`);
    await db.execute(sql`DELETE FROM shared_attachments WHERE tenant_id=${tenantId}`);
    await cleanupUser(actor.id);
    await cleanupModule(module.id);
  }
});
