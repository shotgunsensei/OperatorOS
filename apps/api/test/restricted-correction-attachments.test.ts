import assert from 'node:assert/strict';
import test from 'node:test';
import { PgDialect } from 'drizzle-orm/pg-core';

process.env.APP_ENV = 'test';
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'correction-attachment-boundary-tests-only';
process.env.DATABASE_URL = 'postgresql://operatoros:local-only@127.0.0.1:7349/operatoros_test';

const { createAttachmentWithOutcome, getAttachmentContent, listAttachments,
  setAttachmentScannerForTests, softDeleteAttachment } = await import('../src/lib/shared-attachments.js');
const { consumeAttachmentDownloadGrant, createAttachmentDownloadGrant, listSharedPlatformOperations,
  requestAttachmentRescan } = await import('../src/lib/shared-platform-control-plane.js');

const reserved = 'construction_correction_attachment_v1';
const fixture = { tenantId: 'tenant-fixture', moduleId: 'module-fixture',
  attachmentId: '11111111-1111-4111-8111-111111111111', objectId: 'correction-fixture' };
const dialect = new PgDialect();
function emptyExecutor() {
  const queries: ReturnType<PgDialect['sqlToQuery']>[] = [];
  const executor = { execute: async (statement: Parameters<PgDialect['sqlToQuery']>[0]) => {
    queries.push(dialect.sqlToQuery(statement));
    return { rows: [] };
  } };
  return { queries, executor, database: { transaction: async (fn: (tx: typeof executor) => Promise<unknown>) => fn(executor) } };
}
function rejectsReserved(query: ReturnType<PgDialect['sqlToQuery']>) {
  const where=query.sql.match(/(?:\battachment\.)?object_type\s*<>\s*\$(\d+)/);
  assert.ok(where, 'generic query must explicitly exclude reserved correction custody');
  assert.equal(query.params[Number(where[1])-1], reserved);
}

test('generic attachment create never starts a transaction for the reserved type', async () => {
  const { executor, queries }=emptyExecutor();
  await assert.rejects(createAttachmentWithOutcome({...fixture,objectType:reserved,originalName:'fixture.pdf',
    content:Buffer.from('%PDF-1.7\n%%EOF\n'),declaredMimeType:'application/pdf',createdByUserId:'fixture-user'},
    executor as never),{code:'ATTACHMENT_OBJECT_TYPE_RESTRICTED'});
  assert.equal(queries.length,0);
});

test('generic list neither enumerates nor reads nor removes correction custody', async () => {
  const { executor, queries }=emptyExecutor();
  await listAttachments({...fixture,objectType:reserved},executor as never);
  await getAttachmentContent({...fixture,objectType:null,objectId:null},executor as never);
  await softDeleteAttachment({...fixture,version:1,deletedByUserId:'fixture-user'},executor as never);
  await listSharedPlatformOperations({tenantId:fixture.tenantId},executor as never);
  const attachmentQueries=queries.filter(q=>/\bshared_attachments\b/.test(q.sql));
  assert.equal(attachmentQueries.length,4);
  attachmentQueries.forEach(rejectsReserved);
});

test('generic rescan and grant issuance and consumption exclude correction custody', async () => {
  const { executor, database, queries }=emptyExecutor();
  setAttachmentScannerForTests({name:'synthetic',configured:true,scan:async()=>'clean'});
  try {
    await assert.rejects(requestAttachmentRescan({...fixture,actorUserId:'fixture-user'},undefined,database as never),
      {code:'ATTACHMENT_RESCAN_NOT_FOUND'});
    await assert.rejects(createAttachmentDownloadGrant({...fixture,actorUserId:'fixture-user'},executor as never),
      {code:'ATTACHMENT_DOWNLOAD_UNAVAILABLE'});
    assert.equal(await consumeAttachmentDownloadGrant('unit-fixture-token',database as never),null);
    assert.equal(queries.length,3);
    queries.forEach(rejectsReserved);
    assert.match(queries[2].sql,/attachment\.tenant_id = grant_row\.tenant_id/);
    assert.match(queries[2].sql,/attachment\.module_id = grant_row\.module_id/);
  } finally {setAttachmentScannerForTests(null);}
});
