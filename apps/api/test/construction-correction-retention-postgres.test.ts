import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import { modules } from '../src/schema.js';
import * as correction from '../src/lib/industry/construction-correction-store.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady, uniqueId } from './_setup.js';

test('disposable PostgreSQL: the bounded correction purge removes only expired reserved bytes for the selected tenant', async () => {
  assert.equal(typeof correction.purgeExpiredWorkerCorrectionAttachments, 'function', 'The dedicated custody purge must exist');
  await ensureSchemaReady();
  const owner = await createTestUser(), neighbor = await createTestUser();
  const tenantId = owner.currentTenantId!, otherTenantId = neighbor.currentTenantId!;
  const slug = 'permit-warranty';
  let createdModule: string | null = null;
  try {
    const existing = (await db.select().from(modules).where(eq(modules.slug, slug)).limit(1))[0];
    const mod = existing ?? await createTestModule(slug);
    if (!existing) createdModule = mod.id;
    const bytes = Buffer.from('Synthetic retained file');
    const hash = createHash('sha256').update(bytes).digest('hex');
    const reserved = 'construction_correction_attachment_v1';
    async function create(actor: typeof owner, kind: string, ageDays: number, retentionDays: number | null) {
      const fixture = await db.execute<{ id: string }>(sql`INSERT INTO shared_attachments
        (tenant_id,module_id,object_type,object_id,original_name,storage_key,size_bytes,detected_mime_type,sha256,scan_status,retention_until,created_by_user_id,created_at)
        VALUES (${actor.currentTenantId},${mod.id},${kind},${uniqueId('retention-correction')},'synthetic.txt',
          ${uniqueId('retention-custody-storage')},${bytes.length},'text/plain',${hash},'clean',
          CURRENT_TIMESTAMP + (${retentionDays}::int * INTERVAL '1 day'),${actor.id},CURRENT_TIMESTAMP - (${ageDays}::int * INTERVAL '1 day'))
        RETURNING id`);
      const id = fixture.rows[0].id;
      await db.execute(sql`INSERT INTO shared_attachment_blobs(tenant_id,attachment_id,content,content_length)
        VALUES (${actor.currentTenantId},${id},${bytes},${bytes.length})`);
      return id;
    }
    async function state(id: string, tenant: string) {
      const result = await db.execute<{ blob: boolean; deleted: boolean; purged: boolean; version: number }>(sql`
        SELECT blob.attachment_id IS NOT NULL AS blob,a.deleted_at IS NOT NULL AS deleted,a.blob_purged_at IS NOT NULL AS purged,a.version
        FROM shared_attachments a LEFT JOIN shared_attachment_blobs blob ON blob.tenant_id=a.tenant_id AND blob.attachment_id=a.id
        WHERE a.tenant_id=${tenant} AND a.id=${id}`);
      return result.rows[0];
    }
    const older = await create(owner, reserved, 10, 10);
    const overdue = await create(owner, reserved, 3, -2);
    const undated = await create(owner, reserved, 8, null);
    const newUndated = await create(owner, reserved, 1, null);
    const current = await create(owner, reserved, 1, 2);
    const ordinary = await create(owner, 'ordinary_fixture', 20, -2);
    const foreign = await create(neighbor, reserved, 10, -5);
    const purge = correction.purgeExpiredWorkerCorrectionAttachments;
    assert.equal(await purge(tenantId, 0), 0);
    assert.equal(await purge(tenantId, 1), 1);
    const removed = { blob: false, deleted: true, purged: true, version: 2 };
    const intact = { blob: true, deleted: false, purged: false, version: 1 };
    assert.deepEqual(await state(older,tenantId), removed, 'Hard age cap overrides a farther deadline');
    assert.deepEqual(await state(overdue,tenantId), intact, 'Limit bounds each tick');
    const parallel = await Promise.all([purge(tenantId, 25), purge(tenantId, 25)]);
    assert.equal(parallel[0] + parallel[1], 2, 'Parallel workers count each expired row once');
    for (const id of [overdue, undated]) assert.deepEqual(await state(id,tenantId), removed);
    assert.equal(await purge(tenantId), 0, 'Retry cannot purge or version twice');
    for (const id of [newUndated, current, ordinary]) assert.deepEqual(await state(id,tenantId), intact);
    assert.deepEqual(await state(foreign,otherTenantId), intact);
  } finally {
    await cleanupUser(owner.id);
    await cleanupUser(neighbor.id);
    if (createdModule) await cleanupModule(createdModule);
  }
});
