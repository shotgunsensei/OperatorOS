import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { and, eq, sql } from 'drizzle-orm';

import { db } from '../src/db.js';
import { modules, moduleWorkflowItems as items, tenantModules, tenantUsers } from '../src/schema.js';
import * as correction from '../src/lib/industry/construction-correction-store.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady, uniqueId } from './_setup.js';

test('disposable PostgreSQL: only the current working assignee can read exact clean, unexpired correction bytes', async () => {
  assert.equal(typeof correction.readWorkerCorrectionAttachment, 'function',
    'The dedicated current-assignee reader must exist');
  await ensureSchemaReady();
  const owner = await createTestUser(), worker = await createTestUser();
  const tenantId = owner.currentTenantId!;
  const slug = 'permit-warranty';
  let createdModule: string | null = null;
  try {
    const existing = (await db.select().from(modules).where(eq(modules.slug, slug)).limit(1))[0];
    const mod = existing ?? await createTestModule(slug);
    if (!existing) createdModule = mod.id;
    const moduleId = mod.id;
    await db.insert(tenantModules).values({ tenantId, moduleId, status: 'enabled', source: 'included', allowAllMembers: true });
    const membership = and(eq(tenantUsers.tenantId, tenantId), eq(tenantUsers.userId, worker.id));
    await db.insert(tenantUsers).values({ tenantId, userId: worker.id, role: 'member' });
    const common = { tenantId, moduleSlug: slug, createdByUserId: owner.id };
    const [project] = await db.insert(items).values({ ...common, itemType: 'industry_v1:project', title: 'Synthetic project', status: 'open' }).returning();
    const [record] = await db.insert(items).values({ ...common, itemType: 'construction_inspection_correction_v1', title: 'Synthetic correction', status: 'assigned',
      data: { projectId: project.id, assigneeId: worker.id } }).returning();
    const bytes = Buffer.from('Synthetic field check only');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const attachment = await db.execute<{ id: string }>(sql`INSERT INTO shared_attachments
      (tenant_id,module_id,object_type,object_id,original_name,storage_key,size_bytes,detected_mime_type,sha256,scan_status,retention_until,created_by_user_id)
      VALUES (${tenantId},${moduleId},'construction_correction_attachment_v1',${record.id},'field-check.txt',
        ${uniqueId('correction-proof-storage')},${bytes.length},'text/plain',${sha256},'clean',NOW()+INTERVAL '1 day',${worker.id}) RETURNING id`);
    const attachmentId = attachment.rows[0].id;
    await db.execute(sql`INSERT INTO shared_attachment_blobs(tenant_id,attachment_id,content,content_length)
      VALUES (${tenantId},${attachmentId},${bytes},${bytes.length})`);
    const scope = { tenantId, actorId: worker.id, projectId: project.id, correctionId: record.id, revision: record.version };
    const read = correction.readWorkerCorrectionAttachment;
    assert.equal(await read(scope), null, 'An unbound file never appears');
    const link = { ...common, createdByUserId: worker.id, itemType: 'construction_correction_custody_link_v1',
      title: 'Synthetic private file binding', status: 'recorded',
      data: { projectId: project.id, correctionId: record.id, correctionRevision: record.version,
        workerId: worker.id, attachmentId, attachmentVersion: 1, sha256 } };
    await db.insert(items).values(link);
    assert.deepEqual(await read(scope), { content: bytes, sha256 });
    assert.equal(await read({ ...scope, actorId: owner.id }), null, 'No owner or manager override');
    assert.equal(await read({ ...scope, tenantId: worker.currentTenantId! }), null);
    assert.equal(await read({ ...scope, projectId: record.id }), null);
    assert.equal(await read({ ...scope, revision: record.version + 1 }), null);

    const [duplicate] = await db.insert(items).values(link).returning();
    assert.equal(await read(scope), null, 'Ambiguous file bindings are not resolved by arbitrary ordering');
    await db.delete(items).where(eq(items.id, duplicate.id));

    await db.execute(sql`UPDATE shared_attachments SET scan_status='pending' WHERE tenant_id=${tenantId} AND id=${attachmentId}`);
    assert.equal(await read(scope), null, 'Pending scan');
    await db.execute(sql`UPDATE shared_attachments SET scan_status='clean',retention_until=NOW()-INTERVAL '1 minute'
      WHERE tenant_id=${tenantId} AND id=${attachmentId}`);
    assert.equal(await read(scope), null, 'Expired even before physical purge');
    await db.execute(sql`UPDATE shared_attachments SET retention_until=NOW()+INTERVAL '1 day',created_at=NOW()-INTERVAL '8 day'
      WHERE tenant_id=${tenantId} AND id=${attachmentId}`);
    assert.equal(await read(scope), null, 'The hard age cap also prevents read before the maintenance pass');
    await db.execute(sql`UPDATE shared_attachments SET created_at=NOW() WHERE tenant_id=${tenantId} AND id=${attachmentId}`);
    await db.execute(sql`UPDATE shared_attachments SET retention_until=NULL WHERE tenant_id=${tenantId} AND id=${attachmentId}`);
    assert.equal(await read(scope), null, 'No indefinite retention');
    await db.execute(sql`UPDATE shared_attachments SET retention_until=NOW()+INTERVAL '1 day', deleted_at=NOW()
      WHERE tenant_id=${tenantId} AND id=${attachmentId}`);
    assert.equal(await read(scope), null, 'Deleted metadata');
    await db.execute(sql`UPDATE shared_attachments SET deleted_at=NULL WHERE tenant_id=${tenantId} AND id=${attachmentId}`);
    const wrong = Buffer.alloc(bytes.length, 65);
    await db.execute(sql`UPDATE shared_attachment_blobs SET content=${wrong} WHERE tenant_id=${tenantId} AND attachment_id=${attachmentId}`);
    assert.equal(await read(scope), null, 'Same-sized but different bytes');
    await db.execute(sql`UPDATE shared_attachment_blobs SET content=${bytes} WHERE tenant_id=${tenantId} AND attachment_id=${attachmentId}`);

    await db.update(tenantUsers).set({ role: 'viewer' }).where(membership);
    assert.equal(await read(scope), null);
    await db.update(tenantUsers).set({ role: 'member' }).where(membership);
    const tenantModule = and(eq(tenantModules.tenantId, tenantId), eq(tenantModules.moduleId, moduleId));
    await db.update(tenantModules).set({ status: 'disabled' }).where(tenantModule);
    assert.equal(await read(scope), null);
    await db.update(tenantModules).set({ status: 'enabled' }).where(tenantModule);
    assert.deepEqual(await read(scope), { content: bytes, sha256 });
    await db.update(items).set({ version: 2, data: { ...record.data, assigneeId: owner.id } }).where(eq(items.id, record.id));
    assert.equal(await read(scope), null, 'Former worker cannot read over a changed assignment');
    assert.equal(await read({ ...scope, actorId: owner.id, revision: 2 }), null, 'New assignment never inherits old bytes');
  } finally {
    await cleanupUser(owner.id);
    await cleanupUser(worker.id);
    if (createdModule) await cleanupModule(createdModule);
  }
});
