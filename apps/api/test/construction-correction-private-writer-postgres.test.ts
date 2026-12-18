import assert from 'node:assert/strict';
import test from 'node:test';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import { modules, moduleWorkflowItems as items, tenantModules, tenantUsers } from '../src/schema.js';
import * as correction from '../src/lib/industry/construction-correction-store.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

test('disposable PostgreSQL: staging binds one pending file to the exact active worker revision', async () => {
  assert.equal(typeof correction.stageWorkerCorrectionAttachment, 'function', 'The private staging writer must exist');
  await ensureSchemaReady();
  const owner = await createTestUser(), worker = await createTestUser();
  const tenantId = owner.currentTenantId!, slug = 'permit-warranty';
  let createdModule: string | null = null;
  try {
    const existing = (await db.select().from(modules).where(eq(modules.slug, slug)).limit(1))[0];
    const mod = existing ?? await createTestModule(slug);
    if (!existing) createdModule = mod.id;
    await db.insert(tenantModules).values({ tenantId, moduleId: mod.id, status: 'enabled', source: 'included', allowAllMembers: true });
    const membership = and(eq(tenantUsers.tenantId, tenantId), eq(tenantUsers.userId, worker.id));
    await db.insert(tenantUsers).values({ tenantId, userId: worker.id, role: 'member' });
    const common = { tenantId, moduleSlug: slug, createdByUserId: owner.id };
    const [project] = await db.insert(items).values({ ...common, itemType: 'industry_v1:project', title: 'Synthetic project', status: 'open' }).returning();
    const [record] = await db.insert(items).values({ ...common, itemType: 'construction_inspection_correction_v1', title: 'Synthetic correction', status: 'assigned',
      data: { projectId: project.id, assigneeId: worker.id } }).returning();
    const scope = { tenantId, actorId: worker.id, projectId: project.id, correctionId: record.id, revision: record.version };
    // A non-production JPEG-signature fixture; no claim about scanning or display.
    const content = Buffer.from([255,216,255,224,0,16,74,70,73,70,0,255,217]);
    const stage = correction.stageWorkerCorrectionAttachment;
    const input = { content, fileName: 'synthetic-proof.jpg' };
    assert.equal(await stage({ ...scope, actorId: owner.id },input), null);
    assert.equal(await stage({ ...scope, revision: scope.revision+1 },input), null);
    assert.equal(await stage(scope,{ ...input, content: Buffer.alloc(0) }), null);
    assert.equal(await stage(scope,{ ...input, fileName: 'invalid.jpg\n' }), null);
    assert.equal(await stage(scope,{ ...input, fileName: 'wrong-type.png' }), null);
    assert.equal(await stage(scope,{ ...input, fileName: '../synthetic.jpg' }), null);
    await db.update(tenantUsers).set({ role: 'viewer' }).where(membership);
    assert.equal(await stage(scope,input), null);
    await db.update(tenantUsers).set({ role: 'member' }).where(membership);
    const both = await Promise.all([stage(scope,input),stage(scope,input)]);
    assert.equal(both.filter(outcome=>outcome?.duplicate===false).length,1);
    assert.equal(both.filter(outcome=>outcome?.duplicate===true).length,1);
    assert.equal(await stage(scope,{ ...input, content: Buffer.concat([content,Buffer.from([9])]) }), null);
    assert.equal(await correction.readWorkerCorrectionAttachment(scope), null);
    const result = await db.execute(sql`SELECT a.scan_status,b.content,a.retention_until>NOW() AND a.retention_until<=NOW()+INTERVAL '7 days' AS finite
      FROM shared_attachments a JOIN shared_attachment_blobs b ON b.attachment_id=a.id AND b.tenant_id=a.tenant_id
      WHERE a.object_id=${record.id} AND a.tenant_id=${tenantId} AND a.object_type='construction_correction_attachment_v1'`);
    assert.deepEqual(result.rows,[{ scan_status: 'pending', content, finite: true }]);
    const bindings = await db.execute(sql`SELECT count(*)::int AS total FROM module_workflow_items
      WHERE tenant_id=${tenantId} AND item_type='construction_correction_custody_link_v1' AND data->>'correctionId'=${record.id}`);
    assert.equal(bindings.rows[0].total,1);
    await db.update(items).set({ version: 2, data: { ...record.data, assigneeId: owner.id } }).where(eq(items.id, record.id));
    assert.equal(await stage(scope,input), null);
  } finally {
    await cleanupUser(owner.id);
    await cleanupUser(worker.id);
    if (createdModule) await cleanupModule(createdModule);
  }
});
