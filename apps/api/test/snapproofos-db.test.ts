process.env.SESSION_SECRET ||= 'operatoros-snapproofos-phase11b-test-v1';
process.env.NODE_ENV = 'test';
process.env.APP_ENV = 'test';

import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import { after, before, test } from 'node:test';
import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import {sha256Json} from '../src/lib/snapproofos.js';
import { modules, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import {
  cleanupModule,
  cleanupUser,
  createTestModule,
  createTestUser,
  ensureSchemaReady,
} from './_setup.js';

let app: ReturnType<typeof Fastify>;
let ownerA: Awaited<ReturnType<typeof createTestUser>>;
let ownerB: Awaited<ReturnType<typeof createTestUser>>;
let viewer: Awaited<ReturnType<typeof createTestUser>>;
let moduleRow: typeof modules.$inferSelect;
let createdModule = false;
let signToken: typeof import('../src/lib/auth.js').signToken;
let caseId = '';
let noteId = '';
let fileEvidenceId = '';

function headers(user: typeof ownerA, tenantId: string) {
  return {
    authorization: `Bearer ${signToken({
      userId: user.id,
      email: user.email,
      role: user.role,
      tokenVersion: user.tokenVersion,
      sessionType: 'platform',
    })}`,
    'x-tenant-id': tenantId,
  };
}

async function makeApp() {
  const instance = Fastify({ bodyLimit: 35_000_000 });
  await instance.register(cookie);
  const { registerSnapProofOsRoutes } = await import('../src/routes/snapproofos-routes.js');
  const { registerSnapProofOsPhase32Routes } =
    await import('../src/routes/snapproofos-phase32-routes.js');
  await registerSnapProofOsRoutes(instance);
  await registerSnapProofOsPhase32Routes(instance);
  await instance.ready();
  return instance;
}

async function cleanTenant(tenantId: string) {
  await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL operatoros.tenant_hard_delete = 'on'`);
    await tx.execute(sql`DELETE FROM snapproof_exports WHERE tenant_id=${tenantId}`);
    await tx.execute(sql`DELETE FROM snapproof_share_links WHERE tenant_id=${tenantId}`);
    await tx.execute(sql`DELETE FROM snapproof_custody_events WHERE tenant_id=${tenantId}`);
    await tx.execute(sql`DELETE FROM snapproof_comments WHERE tenant_id=${tenantId}`);
    await tx.execute(sql`DELETE FROM snapproof_findings WHERE tenant_id=${tenantId}`);
    await tx.execute(sql`DELETE FROM snapproof_reports WHERE tenant_id=${tenantId}`);
    await tx.execute(sql`DELETE FROM snapproof_evidence_items WHERE tenant_id=${tenantId}`);
    await tx.execute(sql`DELETE FROM snapproof_parts WHERE tenant_id=${tenantId}`);
    await tx.execute(sql`DELETE FROM snapproof_labor WHERE tenant_id=${tenantId}`);
    await tx.execute(sql`DELETE FROM snapproof_branding WHERE tenant_id=${tenantId}`);
    await tx.execute(sql`DELETE FROM shared_attachment_blobs WHERE tenant_id=${tenantId} AND attachment_id IN (
      SELECT id FROM shared_attachments WHERE module_id=${moduleRow.id}
    )`);
    await tx.execute(
      sql`DELETE FROM shared_attachments WHERE tenant_id=${tenantId} AND module_id=${moduleRow.id}`,
    );
    await tx.execute(
      sql`DELETE FROM shared_jobs WHERE tenant_id=${tenantId} AND module_id=${moduleRow.id}`,
    );
    await tx.execute(
      sql`DELETE FROM shared_activity_events WHERE tenant_id=${tenantId} AND module_id=${moduleRow.id}`,
    );
    await tx.execute(sql`DELETE FROM snapproof_cases WHERE tenant_id=${tenantId}`);
    await tx.execute(sql`DELETE FROM snapproof_customers WHERE tenant_id=${tenantId}`);
    await tx.execute(sql`DELETE FROM snapproof_templates WHERE tenant_id=${tenantId}`);
    await tx.execute(sql`DELETE FROM snapproof_settings WHERE tenant_id=${tenantId}`);
  });
}

before(async () => {
  await ensureSchemaReady();
  ({ signToken } = await import('../src/lib/auth.js'));
  ownerA = await createTestUser();
  ownerB = await createTestUser();
  viewer = await createTestUser();
  const [existing] = await db
    .select()
    .from(modules)
    .where(eq(modules.slug, 'snapproofos'))
    .limit(1);
  moduleRow = existing ?? (await createTestModule('snapproofos'));
  createdModule = !existing;
  await db.insert(tenantModules).values([
    {
      tenantId: ownerA.currentTenantId,
      moduleId: moduleRow.id,
      status: 'enabled',
      source: 'admin',
      allowAllMembers: true,
    },
    {
      tenantId: ownerB.currentTenantId,
      moduleId: moduleRow.id,
      status: 'enabled',
      source: 'admin',
      allowAllMembers: true,
    },
  ]);
  await db.insert(tenantUsers).values({
    tenantId: ownerA.currentTenantId,
    userId: viewer.id,
    role: 'member',
  });
  await db.insert(tenantUserModuleAccess).values({
    tenantId: ownerA.currentTenantId,
    userId: viewer.id,
    moduleId: moduleRow.id,
    accessLevel: 'viewer',
  });
  app = await makeApp();
});

after(async () => {
  if (app) await app.close();
  if (ownerA && moduleRow) await cleanTenant(ownerA.currentTenantId);
  if (ownerB && moduleRow) await cleanTenant(ownerB.currentTenantId);
  if (moduleRow) {
    await db
      .delete(tenantUserModuleAccess)
      .where(eq(tenantUserModuleAccess.moduleId, moduleRow.id));
    await db.delete(tenantModules).where(eq(tenantModules.moduleId, moduleRow.id));
  }
  for (const user of [viewer, ownerA, ownerB]) if (user) await cleanupUser(user.id);
  if (createdModule && moduleRow) await cleanupModule(moduleRow.id);
});

test('SnapProofOS requires OperatorOS entitlement and rejects browser tenant authority', async () => {
  const anonymous = await app.inject({ method: 'GET', url: '/v1/modules/snapproofos/dashboard' });
  assert.equal(anonymous.statusCode, 401, anonymous.body);
  const override = await app.inject({
    method: 'POST',
    url: '/v1/modules/snapproofos/cases',
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { reference: 'BAD-1', title: 'Client authority', tenantId: ownerB.currentTenantId },
  });
  assert.equal(override.statusCode, 400, override.body);
  assert.match(override.json().error, /trusted OperatorOS session/);
});

test('SnapProofOS persists private evidence, review, findings, custody, reports, and real exports', async () => {
  const createdCase = await app.inject({
    method: 'POST',
    url: '/v1/modules/snapproofos/cases',
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {
      reference: 'SP-INTEGRATION-001',
      title: 'Network installation proof',
      description: 'Customer installation completion evidence.',
      sourceContext: { captureChannel: 'api_test' },
    },
  });
  assert.equal(createdCase.statusCode, 201, createdCase.body);
  caseId = createdCase.json().id;

  const note = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/cases/${caseId}/evidence`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {
      title: 'Technician completion note',
      evidenceType: 'note',
      description: 'Rack installed, labeled, and accepted.',
      sourceType: 'technician_note',
      capturedAt: new Date().toISOString(),
      captureContext: { workOrder: 'WO-100' },
    },
  });
  assert.equal(note.statusCode, 201, note.body);
  noteId = note.json().id;

  const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
  const upload = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/cases/${caseId}/evidence`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {
      title: 'Signed completion document',
      evidenceType: 'document',
      description: 'Signed customer completion record.',
      sourceType: 'customer_upload',
      capturedAt: new Date().toISOString(),
      originalName: 'completion.pdf',
      declaredMimeType: 'application/pdf',
      contentBase64: pdf.toString('base64'),
      captureContext: { workOrder: 'WO-100' },
    },
  });
  assert.equal(upload.statusCode, 201, upload.body);
  fileEvidenceId = upload.json().id;
  assert.match(upload.json().attachmentSha256, /^[0-9a-f]{64}$/);
  await db.execute(sql`
    UPDATE shared_attachments SET scan_status='unavailable'
    WHERE tenant_id=${ownerA.currentTenantId} AND id=${upload.json().attachmentId}
  `);

  for (const evidence of [note.json(), upload.json()]) {
    const submitted = await app.inject({
      method: 'POST',
      url: `/v1/modules/snapproofos/evidence/${evidence.id}/submit`,
      headers: headers(ownerA, ownerA.currentTenantId),
      payload: {},
    });
    assert.equal(submitted.statusCode, 200, submitted.body);
    const decided = await app.inject({
      method: 'POST',
      url: `/v1/modules/snapproofos/evidence/${evidence.id}/decision`,
      headers: headers(ownerA, ownerA.currentTenantId),
      payload: { expectedVersion: submitted.json().version, decision: 'approve' },
    });
    assert.equal(decided.statusCode, 200, decided.body);
    assert.equal(decided.json().status, 'verified');
  }

  const download = await app.inject({
    method: 'GET',
    url: `/v1/modules/snapproofos/evidence/${fileEvidenceId}/download`,
    headers: headers(ownerA, ownerA.currentTenantId),
  });
  assert.equal(download.statusCode, 200, download.body);
  assert.equal(download.rawPayload.equals(pdf), true);
  assert.equal(download.headers['cache-control'], 'private, no-store');

  const finding = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/cases/${caseId}/findings`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {
      evidenceId: fileEvidenceId,
      title: 'Label verified',
      description: 'Rack and patch panel labels match the approved plan.',
      severity: 'info',
    },
  });
  assert.equal(finding.statusCode, 201, finding.body);
  const comment = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/cases/${caseId}/comments`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {
      evidenceId: noteId,
      body: 'Internal reviewer confirmed customer acknowledgement.',
      commentType: 'review',
    },
  });
  assert.equal(comment.statusCode, 201, comment.body);

  const prematureReport = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/cases/${caseId}/reports`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { title: 'Report before approval' },
  });
  assert.equal(prematureReport.statusCode, 409, prematureReport.body);
  assert.equal(prematureReport.json().code, 'SNAPPROOF_CASE_NOT_APPROVED');

  const submittedCase = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/cases/${caseId}/submit`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {},
  });
  assert.equal(submittedCase.statusCode, 200, submittedCase.body);
  const approvedCase = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/cases/${caseId}/decision`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { expectedVersion: submittedCase.json().version, decision: 'approve' },
  });
  assert.equal(approvedCase.statusCode, 200, approvedCase.body);
  assert.equal(approvedCase.json().status, 'approved');

  const lateFinding = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/cases/${caseId}/findings`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {
      title: 'Post-approval mutation',
      description: 'Approved report inputs must remain stable.',
      severity: 'medium',
    },
  });
  assert.equal(lateFinding.statusCode, 409, lateFinding.body);
  assert.equal(lateFinding.json().code, 'SNAPPROOF_CASE_STATE_CONFLICT');

  const report = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/cases/${caseId}/reports`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { title: 'Network installation completion report' },
  });
  assert.equal(report.statusCode, 201, report.body);
  assert.match(report.json().contentHash, /^[0-9a-f]{64}$/);
  const submitPath=`/v1/modules/snapproofos/reports/${report.json().id}/submit`;
  const exactSubmit={expectedVersion:report.json().version,expectedContentHash:report.json().contentHash,requestId:randomUUID()};
  const stale=await app.inject({method:'POST',url:submitPath,headers:headers(ownerA,ownerA.currentTenantId),payload:{...exactSubmit,expectedVersion:exactSubmit.expectedVersion+1}});assert.equal(stale.statusCode,409,stale.body);
  const wrongHash=await app.inject({method:'POST',url:submitPath,headers:headers(ownerA,ownerA.currentTenantId),payload:{...exactSubmit,expectedContentHash:'0'.repeat(64)}});assert.equal(wrongHash.statusCode,409,wrongHash.body);
  const reportSubmit=await app.inject({method:'POST',url:submitPath,headers:headers(ownerA,ownerA.currentTenantId),payload:exactSubmit});assert.equal(reportSubmit.statusCode,200,reportSubmit.body);
  assert.equal(reportSubmit.json().requestId,exactSubmit.requestId);assert.equal(reportSubmit.json().version,exactSubmit.expectedVersion+1);assert.equal(reportSubmit.json().replayed,false);assert.ok(reportSubmit.json().submissionReceiptId);
  const replay=await app.inject({method:'POST',url:submitPath,headers:headers(ownerA,ownerA.currentTenantId),payload:exactSubmit});assert.equal(replay.statusCode,200,replay.body);assert.equal(replay.json().replayed,true);assert.equal(replay.json().submissionReceiptId,reportSubmit.json().submissionReceiptId);assert.equal(replay.json().version,reportSubmit.json().version);
  const viewerReplay=await app.inject({method:'POST',url:submitPath,headers:headers(viewer,ownerA.currentTenantId),payload:exactSubmit});assert.equal(viewerReplay.statusCode,403,viewerReplay.body);
  const foreignReplay=await app.inject({method:'POST',url:submitPath,headers:headers(ownerB,ownerB.currentTenantId),payload:exactSubmit});assert.equal(foreignReplay.statusCode,409,foreignReplay.body);
  const duplicate=await app.inject({method:'POST',url:submitPath,headers:headers(ownerA,ownerA.currentTenantId),payload:{...exactSubmit,requestId:randomUUID()}});assert.equal(duplicate.statusCode,409,duplicate.body);
  const reportApproval = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/reports/${report.json().id}/decision`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { expectedVersion: reportSubmit.json().version, decision: 'approve' },
  });
  assert.equal(reportApproval.statusCode, 200, reportApproval.body);
  const exported = await app.inject({
    method: 'GET',
    url: `/v1/modules/snapproofos/reports/${report.json().id}/export?format=json`,
    headers: headers(ownerA, ownerA.currentTenantId),
  });
  assert.equal(exported.statusCode, 200, exported.body);
  assert.match(String(exported.headers['x-snapproof-export-sha256']), /^[0-9a-f]{64}$/);
  assert.equal(JSON.parse(exported.body).provenance.reportContentHash, report.json().contentHash);

  const chain = await app.inject({
    method: 'GET',
    url: `/v1/modules/snapproofos/cases/${caseId}/custody`,
    headers: headers(ownerA, ownerA.currentTenantId),
  });
  assert.equal(chain.statusCode, 200, chain.body);
  assert.ok(chain.json().events.length >= 12);
  const submissionEvents=await db.execute(sql`SELECT id,actor_user_id,metadata_json,correlation_id FROM shared_activity_events WHERE tenant_id=${ownerA.currentTenantId} AND module_id=${moduleRow.id} AND object_type='snapproof_report' AND object_id=${report.json().id} AND event_type='report_submitted'`);
  assert.equal(submissionEvents.rows.length,1);assert.equal(submissionEvents.rows[0].id,reportSubmit.json().submissionReceiptId);assert.equal(submissionEvents.rows[0].actor_user_id,ownerA.id);assert.equal(submissionEvents.rows[0].correlation_id,exactSubmit.requestId);
  for (let index = 1; index < chain.json().events.length; index += 1) {
    assert.equal(chain.json().events[index].previousHash, chain.json().events[index - 1].eventHash);
  }
  await assert.rejects(
    db.execute(
      sql`UPDATE snapproof_custody_events SET event_type='case_updated' WHERE tenant_id=${ownerA.currentTenantId} AND case_id=${caseId}`,
    ),
    (error: any) => {
      const databaseError = error?.cause ?? error;
      return /append-only/i.test(String(databaseError?.message));
    },
  );
});

test('SnapProofOS prevents cross-tenant enumeration and viewer mutation', async () => {
  const foreignCase = await app.inject({
    method: 'GET',
    url: `/v1/modules/snapproofos/cases/${caseId}`,
    headers: headers(ownerB, ownerB.currentTenantId),
  });
  assert.equal(foreignCase.statusCode, 404, foreignCase.body);
  const foreignEvidence = await app.inject({
    method: 'GET',
    url: `/v1/modules/snapproofos/evidence/${fileEvidenceId}`,
    headers: headers(ownerB, ownerB.currentTenantId),
  });
  assert.equal(foreignEvidence.statusCode, 404, foreignEvidence.body);
  const viewerRead = await app.inject({
    method: 'GET',
    url: '/v1/modules/snapproofos/dashboard',
    headers: headers(viewer, ownerA.currentTenantId),
  });
  assert.equal(viewerRead.statusCode, 200, viewerRead.body);
  const viewerWrite = await app.inject({
    method: 'POST',
    url: '/v1/modules/snapproofos/cases',
    headers: headers(viewer, ownerA.currentTenantId),
    payload: { reference: 'VIEWER-1', title: 'Viewer cannot create' },
  });
  assert.equal(viewerWrite.statusCode, 403, viewerWrite.body);
  assert.equal(viewerWrite.json().code, 'TENANT_MODULE_WRITE_ACCESS_REQUIRED');
});

test('SnapProofOS replaces only the reviewed job guide revision', async () => {
  const requestHeaders = headers(ownerA, ownerA.currentTenantId);
  const base = '/v1/modules/snapproofos';
  const created = await app.inject({ method: 'POST', url: `${base}/jobs`, headers: requestHeaders, payload: { title: 'Synthetic guide replacement job' } });
  assert.equal(created.statusCode, 201, created.body);
  const jobId = created.json().job.id;
  const apply = (templateId: string, expectedVersion?: number) => app.inject({
    method: 'POST', url: `${base}/jobs/${jobId}/apply-template`, headers: requestHeaders, payload: { templateId, expectedVersion },
  });
  const first = await apply('builtin-sp-install-1'); // Existing clients still attach without a revision parameter.
  assert.equal(first.statusCode, 200, first.body);
  const version = first.json().job.version;
  assert.ok(Number.isSafeInteger(version) && version > 0);
  const invalid = await apply('builtin-sp-warranty-1', 0);
  assert.equal(invalid.statusCode, 400, invalid.body);
  const candidates = await Promise.all([
    apply('builtin-sp-warranty-1', version),
    apply('builtin-sp-maintenance-1', version),
  ]);
  assert.deepEqual(candidates.map(result => result.statusCode).sort(), [200, 409]);
  const saved = candidates.find(result => result.statusCode === 200)!.json().job;
  const read = await app.inject({ method: 'GET', url: `${base}/jobs/${jobId}`, headers: requestHeaders });
  assert.equal(read.statusCode, 200, read.body);
  const current = read.json().job;
  assert.equal(current.id, jobId);
  assert.equal(current.templateId, saved.templateId);
  assert.equal(current.version, version + 1);
  assert.deepEqual(current.sourceContext.templateSections, saved.sourceContext.templateSections);
  assert.equal(current.sourceContext.templateSections.length, 3);
  const industry=await apply('builtin-sp-food-shift-close-1',current.version);assert.equal(industry.statusCode,200,industry.body);
  assert.equal(industry.json().job.templateId,'builtin-sp-food-shift-close-1');
  const industryRead=await app.inject({method:'GET',url:`${base}/jobs/${jobId}`,headers:requestHeaders});
  assert.equal(industryRead.statusCode,200,industryRead.body);
  assert.equal(industryRead.json().job.sourceContext.templateSections[1].label,'Stock and cleanup exceptions');
  assert.match(industryRead.json().job.sourceContext.templateSections[2].guidance,/native register close/i);

});

test('organization administrator creates and reuses exact private capture guide, without cross-tenant or viewer writes', async () => {
  const base='/v1/modules/snapproofos', requestHeaders=headers(ownerA, ownerA.currentTenantId);
  const templateId='8d711e9d-1101-405d-8b0b-098c174a0001';
  const payload={templateId,name:'Reviewed custom field guide',description:'Reusable synthetic instructions',defaultJobType:'field_service',icon:'clipboard',sections:[{key:'before',label:'Baseline',guidance:'Record observed condition'},{key:'after',label:'Verification',guidance:'Record checks actually run'}]};
  const create=(input:Record<string,unknown>,h=requestHeaders)=>app.inject({method:'POST',url:base+'/templates',headers:h,payload:input});
  assert.equal((await create(payload,headers(viewer,ownerA.currentTenantId))).statusCode,403);
  assert.equal((await create({...payload,sections:[payload.sections[0],payload.sections[0]]})).statusCode,400);
  const saved=await create(payload);assert.equal(saved.statusCode,201,saved.body);
  assert.equal(saved.json().template.id,templateId);assert.deepEqual(saved.json().template.sections,payload.sections);
  const replay=await create(payload);assert.equal(replay.statusCode,200,replay.body);assert.deepEqual(replay.json().template,saved.json().template);
  assert.equal((await create({...payload,name:'Changed'})).statusCode,409);
  assert.equal((await create(payload,headers(ownerB,ownerB.currentTenantId))).statusCode,409);
  const other=await app.inject({method:'GET',url:base+'/templates',headers:headers(ownerB,ownerB.currentTenantId)});assert.equal(other.statusCode,200);assert.equal(other.json().templates.some((x:Record<string,unknown>)=>x.id===templateId),false);
  const job=await app.inject({method:'POST',url:base+'/jobs',headers:requestHeaders,payload:{title:'Synthetic custom guide job'}});
  assert.equal(job.statusCode,201,job.body);
  const applied=await app.inject({method:'POST',url:base+'/jobs/'+job.json().job.id+'/apply-template',headers:requestHeaders,payload:{templateId,expectedVersion:job.json().job.version}});
  assert.equal(applied.statusCode,200,applied.body);assert.deepEqual(applied.json().job.sourceContext.templateSections,payload.sections);
  const revision={expectedVersion:1,name:'Revised field guide',description:'Reviewed instructions',defaultJobType:'field_service',sections:[payload.sections[1],payload.sections[0]]};
  const update=(input:Record<string,unknown>,h=requestHeaders,id=templateId)=>app.inject({method:'PATCH',url:base+'/templates/'+id,headers:h,payload:input});
  assert.equal((await update(revision,headers(viewer,ownerA.currentTenantId))).statusCode,403);
  assert.equal((await update(revision,headers(ownerB,ownerB.currentTenantId))).statusCode,409);
  const revised=await update(revision);assert.equal(revised.statusCode,200,revised.body);assert.equal(revised.json().template.version,2);assert.deepEqual(revised.json().template.sections,revision.sections);
  assert.equal((await update(revision)).statusCode,409);
  const oldJob=await app.inject({method:'GET',url:base+'/jobs/'+job.json().job.id,headers:requestHeaders});
  assert.equal(oldJob.statusCode,200,oldJob.body);assert.deepEqual(oldJob.json().job.sourceContext,applied.json().job.sourceContext);assert.equal(oldJob.json().job.version,applied.json().job.version);
  const attach=(expectedTemplateVersion?:number)=>app.inject({method:'POST',url:base+'/jobs/'+job.json().job.id+'/apply-template',headers:requestHeaders,payload:{templateId,expectedVersion:applied.json().job.version,expectedTemplateVersion}});
  assert.equal((await attach(1)).statusCode,409);assert.equal((await attach()).statusCode,409);
  const replacement=await attach(2);assert.equal(replacement.statusCode,200,replacement.body);
  assert.equal(replacement.json().job.sourceContext.templateVersion,2);assert.equal(replacement.json().job.sourceContext.templateName,revision.name);
  assert.deepEqual(replacement.json().job.sourceContext.templateSections,revision.sections);
});
test('guided mobile capture binds real private file to exact attached step and preserves replay across guide replacement',async()=>{
  const base='/v1/modules/snapproofos',h=headers(ownerA,ownerA.currentTenantId);
  const made=await app.inject({method:'POST',url:base+'/jobs',headers:h,payload:{title:'Synthetic guided field job'}});assert.equal(made.statusCode,201,made.body);
  const id=made.json().job.id,apply=(templateId:string,expectedVersion:number)=>app.inject({method:'POST',url:base+'/jobs/'+id+'/apply-template',headers:h,payload:{templateId,expectedVersion}});
  const attached=await apply('builtin-sp-install-1',made.json().job.version);assert.equal(attached.statusCode,200,attached.body);
  const job=attached.json().job,step=job.sourceContext.templateSections[0],{sha256Json}=await import('../src/lib/snapproofos.js');
  const guideStep={templateId:job.templateId,templateVersion:job.sourceContext.templateVersion,stepKey:step.key,stepDigest:sha256Json([step.key,step.label,step.guidance])};
  const payload={title:'Actual synthetic baseline file',fileType:'document',originalName:'baseline.pdf',declaredMimeType:'application/pdf',contentBase64:Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n').toString('base64'),sourceType:'mobile_capture',capturedAt:new Date().toISOString(),expectedCaptureIdentity:{userId:ownerA.id,tenantId:ownerA.currentTenantId},clientMutationId:'guided-synthetic-file-1',guideStep};
  const upload=(p:Record<string,unknown>)=>app.inject({method:'POST',url:base+'/jobs/'+id+'/files',headers:h,payload:p});
  assert.equal((await upload({...payload,guideStep:{...guideStep,stepDigest:'0'.repeat(64)}})).statusCode,409);
  assert.equal((await upload({...payload,guideStep:undefined,privacyMetadata:{captureGuide:guideStep}})).statusCode,400);
  const saved=await upload(payload);assert.equal(saved.statusCode,201,saved.body);assert.deepEqual(saved.json().file.privacyMetadata.captureGuide,guideStep);
  const moved=await apply('builtin-sp-warranty-1',job.version);assert.equal(moved.statusCode,200,moved.body);
  const replay=await upload(payload);assert.equal(replay.statusCode,200,replay.body);assert.equal(replay.json().file.id,saved.json().file.id);
  assert.equal((await upload({...payload,clientMutationId:'guided-synthetic-file-2'})).statusCode,409);
  const current=await app.inject({method:'GET',url:base+'/jobs/'+id,headers:h});assert.equal(current.statusCode,200,current.body);
  assert.equal(current.json().files.length,1);assert.deepEqual(current.json().files[0].privacyMetadata.captureGuide,guideStep);
  assert.equal(current.json().job.templateId,'builtin-sp-warranty-1');
});
test('explicit held guided capture recovery preserves same bytes and original step, disallows changed instructions and duplicates',async()=>{
 const base='/v1/modules/snapproofos',h=headers(ownerA,ownerA.currentTenantId),templateId='8d711e9d-1101-405d-8b0b-098c174a0002',step={key:'before',label:'Before',guidance:'Observe exact condition'};
 const created=await app.inject({method:'POST',url:base+'/templates',headers:h,payload:{templateId,name:'Recovery guide',sections:[step],defaultJobType:'field_service'}});assert.equal(created.statusCode,201,created.body);
 const job=await app.inject({method:'POST',url:base+'/jobs',headers:h,payload:{title:'Synthetic held guide recovery'}});assert.equal(job.statusCode,201,job.body);
 const id=job.json().job.id,apply=(expectedVersion:number,expectedTemplateVersion:number)=>app.inject({method:'POST',url:base+'/jobs/'+id+'/apply-template',headers:h,payload:{templateId,expectedVersion,expectedTemplateVersion}});
 const first=await apply(job.json().job.version,1);assert.equal(first.statusCode,200,first.body);
 const {sha256Json}=await import('../src/lib/snapproofos.js'),old={templateId,templateVersion:1,stepKey:step.key,stepDigest:sha256Json([step.key,step.label,step.guidance])},current={...old,templateVersion:2};
 const payload={title:'Original private held file',fileType:'document',originalName:'baseline.pdf',declaredMimeType:'application/pdf',contentBase64:Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n').toString('base64'),sourceType:'mobile_capture',capturedAt:new Date().toISOString(),expectedCaptureIdentity:{userId:ownerA.id,tenantId:ownerA.currentTenantId},clientMutationId:'held-guide-recovery-1',guideStep:old};
 const upload=(p:Record<string,unknown>)=>app.inject({method:'POST',url:base+'/jobs/'+id+'/files',headers:h,payload:p});
 const earlier=await upload({...payload,clientMutationId:'held-guide-original-saved'});assert.equal(earlier.statusCode,201,earlier.body);
 const revision=await app.inject({method:'PATCH',url:base+'/templates/'+templateId,headers:h,payload:{expectedVersion:1,name:'Recovery guide revised',defaultJobType:'field_service',sections:[step]}});assert.equal(revision.statusCode,200,revision.body);
 const moved=await apply(first.json().job.version,2);assert.equal(moved.statusCode,200,moved.body);
 assert.equal((await upload(payload)).statusCode,409);
 const recovery={...payload,guideStep:current,guideRecovery:{originalGuide:old,confirmed:true}};
 assert.equal((await upload({...recovery,guideRecovery:{originalGuide:{...old,stepDigest:'0'.repeat(64)},confirmed:true}})).statusCode,409);
 const originalReplay=await upload({...recovery,clientMutationId:'held-guide-original-saved'});assert.equal(originalReplay.statusCode,200,originalReplay.body);assert.equal(originalReplay.json().file.id,earlier.json().file.id);assert.deepEqual(originalReplay.json().file.privacyMetadata.captureGuide,old);
 const saved=await upload(recovery);assert.equal(saved.statusCode,201,saved.body);assert.deepEqual(saved.json().file.privacyMetadata.captureGuide,current);assert.deepEqual(saved.json().file.privacyMetadata.captureGuideRecovery,old);
 assert.equal(saved.json().file.attachmentSha256,earlier.json().file.attachmentSha256);
 const replay=await upload(recovery);assert.equal(replay.statusCode,200,replay.body);assert.equal(replay.json().file.id,saved.json().file.id);
 const result=await app.inject({method:'GET',url:base+'/jobs/'+id,headers:h});assert.equal(result.statusCode,200,result.body);assert.equal(result.json().files.length,2);
});
test('manager guided field closeout checks current linked clean evidence and records native completion separately from proof approval',async()=>{
 const base='/v1/modules/snapproofos',h=headers(ownerA,ownerA.currentTenantId),templateId='8d711e9d-1101-405d-8b0b-098c174a0003',step={key:'before',label:'Before',guidance:'Observe exact baseline'};
 const template=await app.inject({method:'POST',url:base+'/templates',headers:h,payload:{templateId,name:'Closeout guide',sections:[step],defaultJobType:'field_service'}});assert.equal(template.statusCode,201,template.body);
 const made=await app.inject({method:'POST',url:base+'/jobs',headers:h,payload:{title:'Synthetic reviewed field completion'}});assert.equal(made.statusCode,201,made.body);
 const id=made.json().job.id,url=base+'/jobs/'+id,attached=await app.inject({method:'POST',url:url+'/apply-template',headers:h,payload:{templateId,expectedVersion:made.json().job.version,expectedTemplateVersion:1}});assert.equal(attached.statusCode,200,attached.body);
 const started=await app.inject({method:'PATCH',url,headers:h,payload:{status:'in_progress'}});assert.equal(started.statusCode,200,started.body);
 const read=(headers=h)=>app.inject({method:'GET',url:url+'/guide-readiness',headers});
 const initial=await read();assert.equal(initial.statusCode,200,initial.body);assert.equal(initial.json().missing,1);assert.equal(initial.json().canComplete,false);
 assert.equal((await read(headers(viewer,ownerA.currentTenantId))).statusCode,403);
 assert.equal((await read(headers(ownerB,ownerB.currentTenantId))).statusCode,404);
 const {sha256Json}=await import('../src/lib/snapproofos.js'),guideStep={templateId,templateVersion:1,stepKey:step.key,stepDigest:sha256Json([step.key,step.label,step.guidance])};
 const captured=await app.inject({method:'POST',url:url+'/files',headers:h,payload:{title:'Synthetic actual baseline file',fileType:'document',originalName:'baseline.pdf',declaredMimeType:'application/pdf',contentBase64:Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n').toString('base64'),sourceType:'mobile_capture',capturedAt:new Date().toISOString(),expectedCaptureIdentity:{userId:ownerA.id,tenantId:ownerA.currentTenantId},clientMutationId:'guided-closeout-file',guideStep}});assert.equal(captured.statusCode,201,captured.body);
 const pending=await read();assert.equal(pending.json().canComplete,false);assert.equal(pending.json().steps[0].otherCount,1);
 // Synthetic scanner outcome fixture only; no real malware scanner/provider is claimed.
 await db.execute(sql`UPDATE shared_attachments SET scan_status='clean',version=version+1 WHERE id=${captured.json().file.attachmentId} AND tenant_id=${ownerA.currentTenantId}`);
 const clean=await read();assert.equal(clean.statusCode,200,clean.body);assert.equal(clean.json().canComplete,true);assert.equal(clean.json().steps[0].cleanCount,1);
 const complete=(v:Record<string,any>)=>app.inject({method:'POST',url:url+'/guide-readiness',headers:h,payload:{commandId:'8d711e9d-1101-405d-8b0b-098c174a0004',expectedVersion:v.version,reviewDigest:v.reviewDigest,expectedActorId:ownerA.id,expectedTenantId:ownerA.currentTenantId,confirmed:true}});
 assert.equal((await complete(pending.json())).statusCode,409);
 const saved=await complete(clean.json());assert.equal(saved.statusCode,200,saved.body);assert.equal(saved.json().currentStatus,'completed');assert.equal(saved.json().completedVersion,clean.json().version+1);
 const replay=await complete(clean.json());assert.equal(replay.statusCode,200,replay.body);assert.deepEqual(replay.json(),saved.json());
 const reopened=await app.inject({method:'GET',url,headers:h});assert.equal(reopened.statusCode,200,reopened.body);assert.equal(reopened.json().job.status,'completed');assert.equal(reopened.json().job.proofStatus,started.json().job.proofStatus);assert.equal(reopened.json().files.length,1);
});
test('evidence linked finding review pins exact same-job files and preserves original issue when manager resolves actual correction',async()=>{
 const base='/v1/modules/snapproofos',h=headers(ownerA,ownerA.currentTenantId);
 const make=async(title:string)=>{const r=await app.inject({method:'POST',url:base+'/jobs',headers:h,payload:{title}});assert.equal(r.statusCode,201,r.body);return r.json().job;};
 const job=await make('Synthetic issue job'),other=await make('Synthetic unrelated job');
 async function file(j:string,key:string){
  const r=await app.inject({method:'POST',url:base+'/jobs/'+j+'/files',headers:h,payload:{title:key,fileType:'document',originalName:key+'.pdf',declaredMimeType:'application/pdf',contentBase64:Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n').toString('base64'),sourceType:'mobile_capture',expectedCaptureIdentity:{userId:ownerA.id,tenantId:ownerA.currentTenantId},clientMutationId:key}});
  assert.equal(r.statusCode,201,r.body);const f=r.json().file;
  // Synthetic scan state for exact isolated fixture, not an actual scanner.
  await db.execute(sql`UPDATE shared_attachments SET scan_status='clean' WHERE id=${f.attachmentId} AND tenant_id=${ownerA.currentTenantId}`);return f;
 }
 const original=await file(job.id,'original-finding-proof'),corrective=await file(job.id,'corrective-finding-proof'),foreign=await file(other.id,'different-job-proof');
 const pin=(f:any)=>({evidenceId:f.id,expectedEvidenceVersion:f.version,expectedEvidenceSha256:f.attachmentSha256});
 const identity={expectedActorId:ownerA.id,expectedTenantId:ownerA.currentTenantId},create={...identity,...pin(original),commandId:'8d711e9d-1101-405d-8b0b-098c174a0005',issue:'Observed loose fitting',cause:'Observed fastening issue',severity:'medium'};
 const add=(payload:Record<string,unknown>)=>app.inject({method:'POST',url:base+'/jobs/'+job.id+'/findings',headers:h,payload});
 assert.equal((await add({...create,...pin(foreign)})).statusCode,409);assert.equal((await add({...create,expectedEvidenceVersion:original.version+1})).statusCode,409);
 const made=await add(create);assert.equal(made.statusCode,201,made.body);const f=made.json().finding;assert.equal(f.evidenceId,original.id);assert.equal(f.tenantId,ownerA.currentTenantId);assert.equal(f.createdByUserId,ownerA.id);assert.equal(f.caseId,job.id);assert.match(String(made.headers['cache-control']),/private, no-store/);
 const replay=await add(create);assert.equal(replay.statusCode,200,replay.body);assert.equal(replay.json().finding.id,f.id);assert.deepEqual(replay.json().finding,f);
 const command={...identity,...pin(corrective),jobId:job.id,expectedVersion:f.version,commandId:'8d711e9d-1101-405d-8b0b-098c174a0006',resolution:'Reviewed replacement and recorded follow-up check',confirmed:true};
 const resolve=(payload:Record<string,unknown>,headers=h)=>app.inject({method:'POST',url:base+'/findings/'+f.id+'/review-resolution',headers,payload});
 assert.equal((await resolve(command,headers(viewer,ownerA.currentTenantId))).statusCode,403);
 assert.equal((await resolve({...command,...pin(original)})).statusCode,409);assert.equal((await resolve({...command,...pin(foreign)})).statusCode,409);
 const done=await resolve(command);assert.equal(done.statusCode,200,done.body);assert.equal(done.json().finding.status,'resolved');assert.equal(done.json().finding.evidenceId,original.id);assert.equal(done.json().finding.resolvedByUserId,ownerA.id);
 const retried=await resolve(command);assert.equal(retried.statusCode,200,retried.body);assert.equal(retried.json().receiptId,done.json().receiptId);
 const refreshed=await app.inject({method:'GET',url:base+'/jobs/'+job.id,headers:h});assert.equal(refreshed.statusCode,200,refreshed.body);assert.equal(refreshed.json().findings.length,1);assert.equal(Object.hasOwn(refreshed.json().findings[0],'tenantId'),false);assert.equal(refreshed.json().findings[0].resolutionEvidence.evidenceId,corrective.id);assert.equal(refreshed.json().job.proofStatus,job.proofStatus);
 assert.equal((await app.inject({method:'PATCH',url:base+'/findings/'+f.id,headers:h,payload:{resolution:'Rewrite after reviewed resolution'}})).statusCode,409);
});
test('Phase 32 persists the customer to approved branded export and revocable share journey across restart', async () => {
  const customer = await app.inject({
    method: 'POST',
    url: '/v1/modules/snapproofos/customers',
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {
      name: 'Field Proof Customer',
      email: 'field@example.test',
      company: 'Example Operations',
    },
  });
  assert.equal(customer.statusCode, 201, customer.body);
  const customerId = customer.json().customer.id;
  const branding = await app.inject({
    method: 'PATCH',
    url: '/v1/modules/snapproofos/branding',
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {
      companyName: 'Example Field Operations',
      accentColor: '#b91c1c',
      footerText: 'Verified work by Example Field Operations',
    },
  });
  assert.equal(branding.statusCode, 200, branding.body);
  const logoBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
  const logo = await app.inject({
    method: 'POST',
    url: '/v1/modules/snapproofos/branding/logo',
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {
      originalName: 'example-logo.png',
      declaredMimeType: 'image/png',
      contentBase64: logoBytes.toString('base64'),
    },
  });
  assert.equal(logo.statusCode, 201, logo.body);
  assert.match(logo.json().branding.logoAttachmentId, /^[0-9a-f-]{36}$/i);
  await db.execute(
    sql`UPDATE shared_attachments SET scan_status='unavailable' WHERE tenant_id=${ownerA.currentTenantId} AND id=${logo.json().branding.logoAttachmentId}`,
  );
  const logoDownload = await app.inject({
    method: 'GET',
    url: '/v1/modules/snapproofos/branding/logo',
    headers: headers(ownerA, ownerA.currentTenantId),
  });
  assert.equal(logoDownload.statusCode, 200, logoDownload.body);
  assert.deepEqual(logoDownload.rawPayload, logoBytes);
  const mutationId = 'phase32-job-replay-1';
  const created = await app.inject({
    method: 'POST',
    url: '/v1/modules/snapproofos/jobs',
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {
      title: 'Field installation',
      customerId,
      siteAddress: '100 Main Street',
      jobType: 'installation',
      clientMutationId: mutationId,
    },
  });
  assert.equal(created.statusCode, 201, created.body);
  const jobId = created.json().job.id;
  const replay = await app.inject({
    method: 'POST',
    url: '/v1/modules/snapproofos/jobs',
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { title: 'Field installation duplicate', customerId, clientMutationId: mutationId },
  });
  assert.equal(replay.statusCode, 201, replay.body);
  assert.equal(replay.json().job.id, jobId);

  const finding = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/jobs/${jobId}/findings`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {
      issue: 'Damaged termination',
      cause: 'Prior strain',
      resolution: 'Re-terminated and tested',
      recommendation: 'Inspect annually',
      severity: 'high',
    },
  });
  assert.equal(finding.statusCode, 201, finding.body);
  const customerNote = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/jobs/${jobId}/notes`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {
      body: 'Customer witnessed and accepted the completed test.',
      noteType: 'customer_facing',
    },
  });
  assert.equal(customerNote.statusCode, 201, customerNote.body);
  const internalNote = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/jobs/${jobId}/notes`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { body: 'Internal margin note must never appear publicly.', noteType: 'internal' },
  });
  assert.equal(internalNote.statusCode, 201, internalNote.body);
  assert.equal(internalNote.json().note.tenantId,ownerA.currentTenantId);
  assert.equal(internalNote.json().note.createdByUserId,ownerA.id);
  assert.equal(internalNote.json().note.caseId,jobId);
  assert.match(String(internalNote.headers['cache-control']),/private, no-store/);
  const voiceBytes = Buffer.from('ID3voice-note-test', 'ascii');
  const voiceNote = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/jobs/${jobId}/notes`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {
      body: 'Technician voice note transcript.',
      noteType: 'voice_transcript',
      audioName: 'field-note.mp3',
      declaredMimeType: 'audio/mpeg',
      contentBase64: voiceBytes.toString('base64'),
    },
  });
  assert.equal(voiceNote.statusCode, 201, voiceNote.body);
  assert.ok(voiceNote.json().note.audioAttachmentId);
  await db.execute(
    sql`UPDATE shared_attachments SET scan_status='unavailable' WHERE tenant_id=${ownerA.currentTenantId} AND id=${voiceNote.json().note.audioAttachmentId}`,
  );
  const voiceDownload = await app.inject({
    method: 'GET',
    url: `/v1/modules/snapproofos/notes/${voiceNote.json().note.id}/audio`,
    headers: headers(ownerA, ownerA.currentTenantId),
  });
  assert.equal(voiceDownload.statusCode, 200, voiceDownload.body);
  assert.deepEqual(voiceDownload.rawPayload, voiceBytes);
  const part = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/jobs/${jobId}/parts`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { name: 'Termination kit', quantity: 2, unitCostCents: 2500, unitPriceCents: 6000 },
  });
  assert.equal(part.statusCode, 201, part.body);
  assert.equal(Number(part.json().part.totalPriceCents), 12000);
  assert.equal(part.json().part.tenantId,ownerA.currentTenantId);
  assert.equal(part.json().part.createdByUserId,ownerA.id);
  assert.equal(part.json().part.caseId,jobId);
  assert.match(String(part.headers['cache-control']),/private, no-store/);
  const labor = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/jobs/${jobId}/labor`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { description: 'Installation and test', hours: 2, rateCents: 9000 },
  });
  assert.equal(labor.statusCode, 201, labor.body);
  assert.equal(Number(labor.json().labor.totalCents), 18000);
  assert.equal(labor.json().labor.tenantId,ownerA.currentTenantId);
  assert.equal(labor.json().labor.createdByUserId,ownerA.id);
  assert.equal(labor.json().labor.caseId,jobId);
  assert.match(String(labor.headers['cache-control']),/private, no-store/);

  const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
  const filePayload = {
    title: 'Signed completion',
    fileType: 'document',
    caption: 'Customer sign-off',
    capturedAt: new Date().toISOString(),
    sourceType: 'mobile_capture',
    originalName: 'completion.pdf',
    declaredMimeType: 'application/pdf',
    contentBase64: pdf.toString('base64'),
    clientMutationId: 'phase32-file-replay-1',
    expectedCaptureIdentity: { userId: ownerA.id, tenantId: ownerA.currentTenantId },
  };
  const file = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/jobs/${jobId}/files`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: filePayload,
  });
  assert.equal(file.statusCode, 201, file.body);
  const phase32FileId = file.json().file.id;
  const fileReplay = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/jobs/${jobId}/files`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: filePayload,
  });
  assert.equal(fileReplay.statusCode, 200, fileReplay.body);
  assert.equal(fileReplay.json().file.id, phase32FileId);
  const fileMetadata = await app.inject({
    method: 'PATCH',
    url: `/v1/modules/snapproofos/files/${phase32FileId}`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { caption: 'Signed customer completion record', sortOrder: 2 },
  });
  assert.equal(fileMetadata.statusCode, 200, fileMetadata.body);
  assert.equal(fileMetadata.json().file.sortOrder, 2);
  const invalidFile = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/jobs/${jobId}/files`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {
      ...filePayload,
      originalName: 'spoofed.pdf',
      contentBase64: Buffer.from('not a pdf').toString('base64'),
      clientMutationId: 'phase32-invalid-file',
    },
  });
  assert.equal(invalidFile.statusCode, 422, invalidFile.body);
  await db.execute(
    sql`UPDATE shared_attachments SET scan_status='unavailable' WHERE tenant_id=${ownerA.currentTenantId} AND id=${file.json().file.attachmentId}`,
  );
  const fileSubmit = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/evidence/${phase32FileId}/submit`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {},
  });
  assert.equal(fileSubmit.statusCode, 200, fileSubmit.body);
  const fileApprove = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/evidence/${phase32FileId}/decision`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { expectedVersion: fileSubmit.json().version, decision: 'approve' },
  });
  assert.equal(fileApprove.statusCode, 200, fileApprove.body);
  await app.inject({
    method: 'PATCH',
    url: `/v1/modules/snapproofos/jobs/${jobId}`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { status: 'completed' },
  });
  const proofSubmit = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/cases/${jobId}/submit`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {},
  });
  assert.equal(proofSubmit.statusCode, 200, proofSubmit.body);
  const proofApprove = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/cases/${jobId}/decision`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { expectedVersion: proofSubmit.json().version, decision: 'approve' },
  });
  assert.equal(proofApprove.statusCode, 200, proofApprove.body);

  const generated = await app.inject({
    method: 'POST',
    url: '/v1/modules/snapproofos/reports/generate',
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {
      jobId,
      title: 'Field installation client report',
      reportType: 'full_report',
      tone: 'client_friendly',
    },
  });
  assert.equal(generated.statusCode, 201, generated.body);
  const reportId = generated.json().report.id;
  const snapshot = generated.json().report.content;
  assert.equal(snapshot.fingerprintEncoding,'canonical-json-v1');assert.equal(sha256Json(snapshot),generated.json().report.contentHash);
  assert.equal(snapshot.totals.totalCents, 30000);
  assert.equal(snapshot.branding.companyName, 'Example Field Operations');
  assert.equal(snapshot.notes.length, 1);
  assert.doesNotMatch(JSON.stringify(snapshot), /Internal margin note/);
  const reportSubmit = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/reports/${reportId}/submit`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: {expectedVersion:generated.json().report.version,expectedContentHash:generated.json().report.contentHash,requestId:randomUUID()},
  });
  assert.equal(reportSubmit.statusCode, 200, reportSubmit.body);
  const reviewQueue=await app.inject({method:'GET',url:'/v1/modules/snapproofos/report-review-work',headers:headers(ownerA,ownerA.currentTenantId)});assert.equal(reviewQueue.statusCode,200,reviewQueue.body);assert.equal(reviewQueue.headers['cache-control'],'private, no-store');const queued=reviewQueue.json().work.find((r:any)=>r.id===reportId);assert.equal(queued.caseId,jobId);assert.equal(queued.caseVersion,proofApprove.json().version);assert.equal(queued.contentHash,reportSubmit.json().contentHash);assert.equal(queued.proofStatus,'approved');assert.equal(queued.content,undefined);
  assert.equal((await app.inject({method:'GET',url:'/v1/modules/snapproofos/report-review-work',headers:headers(viewer,ownerA.currentTenantId)})).statusCode,403);assert.ok(!(await app.inject({method:'GET',url:'/v1/modules/snapproofos/report-review-work',headers:headers(ownerB,ownerB.currentTenantId)})).json().work.some((r:any)=>r.id===reportId));
  const decisionPath=`/v1/modules/snapproofos/reports/${reportId}/decision`,decisionCommand={expectedVersion:reportSubmit.json().version,expectedCaseVersion:queued.caseVersion,expectedContentHash:queued.contentHash,requestId:randomUUID(),decision:'approve',reason:'Actual synthetic report review.'};
  const decide=(payload:Record<string,unknown>,who=ownerA,org=ownerA.currentTenantId)=>app.inject({method:'POST',url:decisionPath,headers:headers(who,org),payload});
  assert.equal((await decide({...decisionCommand,expectedCaseVersion:queued.caseVersion+1})).statusCode,409);assert.equal((await decide({...decisionCommand,expectedContentHash:'0'.repeat(64)})).statusCode,409);assert.equal((await decide(decisionCommand,viewer)).statusCode,403);assert.equal((await decide(decisionCommand,ownerB,ownerB.currentTenantId)).statusCode,409);
  await db.execute(sql`UPDATE snapproof_reports SET content=${JSON.stringify({...snapshot,generatedAt:'2000-01-01T00:00:00.000Z'})}::jsonb WHERE tenant_id=${ownerA.currentTenantId} AND id=${reportId}`);assert.equal((await decide(decisionCommand)).statusCode,409);await db.execute(sql`UPDATE snapproof_reports SET content=${JSON.stringify(snapshot)}::jsonb WHERE tenant_id=${ownerA.currentTenantId} AND id=${reportId}`);
  const reportApprove=await decide(decisionCommand);assert.equal(reportApprove.statusCode,200,reportApprove.body);const decisionReceipt=reportApprove.json().decisionReceipt;assert.equal(decisionReceipt.requestId,decisionCommand.requestId);assert.equal(decisionReceipt.reportId,reportId);assert.equal(decisionReceipt.caseVersion,queued.caseVersion);assert.equal(decisionReceipt.contentHash,queued.contentHash);assert.equal(decisionReceipt.snapshotSha256,queued.contentHash);assert.equal(decisionReceipt.status,'approved');assert.match(decisionReceipt.custodyEventHash,/^[a-f0-9]{64}$/);
  const originalDecision=await app.inject({method:'GET',url:`/v1/modules/snapproofos/reports/${reportId}/decision-receipts/${decisionCommand.requestId}`,headers:headers(ownerA,ownerA.currentTenantId)});assert.equal(originalDecision.statusCode,200,originalDecision.body);assert.deepEqual(originalDecision.json().decisionReceipt,decisionReceipt);const replayDecision=await decide(decisionCommand);assert.equal(replayDecision.statusCode,200);assert.equal(replayDecision.json().replayed,true);assert.deepEqual(replayDecision.json().decisionReceipt,decisionReceipt);assert.equal((await decide({...decisionCommand,reason:'Changed review note'})).statusCode,409);
  const custodyDecision=await db.execute(sql`SELECT id,event_hash,payload FROM snapproof_custody_events WHERE tenant_id=${ownerA.currentTenantId} AND case_id=${jobId} AND event_type='report_approved' AND payload->>'requestId'=${decisionCommand.requestId}`);assert.equal(custodyDecision.rows.length,1);assert.equal(custodyDecision.rows[0].id,decisionReceipt.custodyEventId);assert.equal(custodyDecision.rows[0].event_hash,decisionReceipt.custodyEventHash);
  const afterReview=await app.inject({method:'GET',url:'/v1/modules/snapproofos/report-review-work',headers:headers(ownerA,ownerA.currentTenantId)});assert.ok(!afterReview.json().work.some((r:any)=>r.id===reportId));
  const immutable = await app.inject({
    method: 'PATCH',
    url: `/v1/modules/snapproofos/reports/${reportId}`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { title: 'Rewrite approved history' },
  });
  assert.equal(immutable.statusCode, 409, immutable.body);

  // A historical synthetic snapshot can have the old pre-serialization
  // fingerprint. Preserve that recorded value, while witnessing actual JSON.
  const historical=await app.inject({method:'POST',url:'/v1/modules/snapproofos/reports/generate',headers:headers(ownerA,ownerA.currentTenantId),payload:{jobId,title:'Historical synthetic report',reportType:'full_report',tone:'client_friendly'}});assert.equal(historical.statusCode,201,historical.body);const historyReport=historical.json().report,legacyContent={...historyReport.content};delete legacyContent.fingerprintEncoding;const legacyHash='e'.repeat(64);
  await db.execute(sql`UPDATE snapproof_reports SET content=${JSON.stringify(legacyContent)}::jsonb,content_hash=${legacyHash} WHERE tenant_id=${ownerA.currentTenantId} AND id=${historyReport.id}`);
  const legacyMeta=await app.inject({method:'PATCH',url:`/v1/modules/snapproofos/reports/${historyReport.id}`,headers:headers(ownerA,ownerA.currentTenantId),payload:{title:'Historical synthetic report renamed'}});assert.equal(legacyMeta.statusCode,200,legacyMeta.body);assert.equal(legacyMeta.json().report.contentHash,legacyHash);
  const legacySubmit=await app.inject({method:'POST',url:`/v1/modules/snapproofos/reports/${historyReport.id}/submit`,headers:headers(ownerA,ownerA.currentTenantId),payload:{expectedVersion:legacyMeta.json().report.version,expectedContentHash:legacyHash,requestId:randomUUID()}});assert.equal(legacySubmit.statusCode,200,legacySubmit.body);
  const legacyReview=await app.inject({method:'POST',url:`/v1/modules/snapproofos/reports/${historyReport.id}/decision`,headers:headers(ownerA,ownerA.currentTenantId),payload:{expectedVersion:legacySubmit.json().version,expectedCaseVersion:queued.caseVersion,expectedContentHash:legacyHash,requestId:randomUUID(),decision:'reject',reason:'Historical synthetic source returned.'}});assert.equal(legacyReview.statusCode,200,legacyReview.body);assert.equal(legacyReview.json().contentHash,legacyHash);assert.equal(legacyReview.json().decisionReceipt.contentHash,legacyHash);assert.equal(legacyReview.json().decisionReceipt.snapshotSha256,sha256Json(legacyContent));assert.notEqual(legacyReview.json().decisionReceipt.snapshotSha256,legacyHash);

  const viewerExport = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/reports/${reportId}/exports`,
    headers: headers(viewer, ownerA.currentTenantId),
    payload: { format: 'pdf' },
  });
  assert.equal(viewerExport.statusCode, 403, viewerExport.body);

  for (const format of ['pdf', 'docx'] as const) {
    const output = await app.inject({
      method: 'POST',
      url: `/v1/modules/snapproofos/reports/${reportId}/exports`,
      headers: headers(ownerA, ownerA.currentTenantId),
      payload: { format },
    });
    assert.equal(output.statusCode, 201, output.body);
    assert.match(output.json().export.exportHash, /^[0-9a-f]{64}$/);
    const download = await app.inject({
      method: 'GET',
      url: `/v1/modules/snapproofos/exports/${output.json().export.id}/download`,
      headers: headers(ownerA, ownerA.currentTenantId),
    });
    assert.equal(download.statusCode, 200, download.body);
    assert.equal(download.rawPayload.length, output.json().export.byteLength);
    if (format === 'pdf')
      assert.equal(download.rawPayload.subarray(0, 5).toString('ascii'), '%PDF-');
    else assert.equal(download.rawPayload.readUInt32LE(0), 0x04034b50);
  }
  const approvedVersion=reportApprove.json().version,recoveryPath=`/v1/modules/snapproofos/reports/${reportId}/exports?expectedVersion=${approvedVersion}`;
  const exactRecovery=await app.inject({method:'GET',url:recoveryPath,headers:headers(viewer,ownerA.currentTenantId)});
  assert.equal(exactRecovery.statusCode,200,exactRecovery.body);assert.equal(exactRecovery.headers['cache-control'],'private, no-store');
  assert.equal(exactRecovery.json().reportId,reportId);assert.equal(exactRecovery.json().jobId,jobId);assert.equal(exactRecovery.json().reportVersion,approvedVersion);
  assert.deepEqual(exactRecovery.json().exports.map((r:any)=>r.format).sort(),['docx','pdf']);assert.ok(exactRecovery.json().exports.every((r:any)=>r.caseId===jobId&&r.reportId===reportId&&/^[a-f0-9]{64}$/.test(r.exportHash)));
  assert.equal((await app.inject({method:'GET',url:recoveryPath,headers:headers(ownerB,ownerB.currentTenantId)})).statusCode,404);
  assert.equal((await app.inject({method:'GET',url:`/v1/modules/snapproofos/reports/${reportId}/exports?expectedVersion=${approvedVersion+1}`,headers:headers(ownerA,ownerA.currentTenantId)})).statusCode,404);
  const repeatRecovery=await app.inject({method:'GET',url:recoveryPath,headers:headers(ownerA,ownerA.currentTenantId)});assert.deepEqual(repeatRecovery.json().exports,exactRecovery.json().exports);
  const [packageDocx,packagePdf]=['docx','pdf'].map(format=>exactRecovery.json().exports.find((r:any)=>r.format===format));
  const approvedHash=reportApprove.json().contentHash,packagePath=`/v1/modules/snapproofos/reports/${reportId}/delivery-package`;
  const query=new URLSearchParams({expectedVersion:String(approvedVersion),expectedContentHash:approvedHash,pdfId:packagePdf.id,pdfHash:packagePdf.exportHash,docxId:packageDocx.id,docxHash:packageDocx.exportHash});
  const packageGet=(who=viewer,org=ownerA.currentTenantId,params=query)=>app.inject({method:'GET',url:packagePath+'?'+params,headers:headers(who,org)});
  const packet=await packageGet();assert.equal(packet.statusCode,200,packet.body);assert.equal(packet.headers['cache-control'],'private, no-store');assert.equal(packet.headers['x-snapproof-report-sha256'],approvedHash);assert.equal(packet.headers['x-snapproof-pdf-id'],packagePdf.id);assert.equal(packet.headers['x-snapproof-docx-id'],packageDocx.id);assert.equal(packet.headers['x-snapproof-package-sha256'],createHash('sha256').update(packet.rawPayload).digest('hex'));
  const contents=new Map<string,Buffer>();let cursor=0;while(packet.rawPayload.readUInt32LE(cursor)===0x04034b50){const size=packet.rawPayload.readUInt32LE(cursor+18),nameLength=packet.rawPayload.readUInt16LE(cursor+26),extra=packet.rawPayload.readUInt16LE(cursor+28),start=cursor+30+nameLength+extra;const name=packet.rawPayload.subarray(cursor+30,cursor+30+nameLength).toString('utf8');contents.set(name,packet.rawPayload.subarray(start,start+size));cursor=start+size;}
  assert.deepEqual([...contents.keys()].sort(),['READ-ME.txt','approved-report-editable.docx','approved-report.pdf','manifest.json'].sort());
  const manifest=JSON.parse(contents.get('manifest.json')!.toString());assert.equal(manifest.reportContentHash,approvedHash);assert.equal(manifest.reportVersion,approvedVersion);assert.equal(manifest.status,'approved');for(const [name,source] of [['approved-report.pdf',packagePdf],['approved-report-editable.docx',packageDocx]] as const){const bytes=contents.get(name)!;assert.equal(createHash('sha256').update(bytes).digest('hex'),source.exportHash);assert.equal(bytes.length,source.byteLength);assert.equal(manifest.files.find((r:any)=>r.name===name).exportId,source.id);}
  assert.match(contents.get('READ-ME.txt')!.toString(),/NOT SENT/);assert.deepEqual((await packageGet()).rawPayload,packet.rawPayload);assert.equal((await packageGet(ownerB,ownerB.currentTenantId)).statusCode,404);
  const stale=new URLSearchParams(query);stale.set('expectedVersion',String(approvedVersion+1));assert.equal((await packageGet(viewer,ownerA.currentTenantId,stale)).statusCode,404);
  const swapped=new URLSearchParams(query);swapped.set('pdfId',packageDocx.id);swapped.set('docxId',packagePdf.id);assert.equal((await packageGet(viewer,ownerA.currentTenantId,swapped)).statusCode,404);
  const pdfOnly=new URLSearchParams(query);pdfOnly.delete('docxId');pdfOnly.delete('docxHash');const pdfPacket=await packageGet(viewer,ownerA.currentTenantId,pdfOnly);assert.equal(pdfPacket.statusCode,200);assert.equal(pdfPacket.headers['x-snapproof-docx-id'],'none');
  assert.deepEqual((await app.inject({method:'GET',url:recoveryPath,headers:headers(ownerA,ownerA.currentTenantId)})).json().exports,exactRecovery.json().exports);
  const shared = await app.inject({
    method: 'POST',
    url: `/v1/modules/snapproofos/reports/${reportId}/share-links`,
    headers: headers(ownerA, ownerA.currentTenantId),
    payload: { expiresInDays: 7, allowDownload: true },
  });
  assert.equal(shared.statusCode, 201, shared.body);
  const rawToken = shared.json().shareLink.token;
  assert.equal(rawToken.length, 43);
  const stored = await db.execute(
    sql`SELECT token_hash FROM snapproof_share_links WHERE tenant_id=${ownerA.currentTenantId} AND id=${shared.json().shareLink.id}`,
  );
  assert.notEqual(stored.rows[0]?.token_hash, rawToken);
  const publicView = await app.inject({
    method: 'GET',
    url: `/v1/public/snapproofos/reports/${rawToken}`,
  });
  assert.equal(publicView.statusCode, 200, publicView.body);
  assert.doesNotMatch(
    publicView.body,
    /Internal margin note|tenant_id|created_by_user_id|createdByUserId|assignedToUserId|unitCostCents|technicianUserId|audioAttachmentId/,
  );
  const publicDownload = await app.inject({
    method: 'GET',
    url: `/v1/public/snapproofos/reports/${rawToken}/download?format=pdf`,
  });
  assert.equal(publicDownload.statusCode, 200, publicDownload.body);
  assert.equal(publicDownload.rawPayload.subarray(0, 5).toString('ascii'), '%PDF-');
  const access = await db.execute(
    sql`SELECT access_count FROM snapproof_share_links WHERE tenant_id=${ownerA.currentTenantId} AND id=${shared.json().shareLink.id}`,
  );
  assert.equal(Number(access.rows[0]?.access_count), 2);
  const foreign = await app.inject({
    method: 'GET',
    url: `/v1/modules/snapproofos/jobs/${jobId}`,
    headers: headers(ownerB, ownerB.currentTenantId),
  });
  assert.equal(foreign.statusCode, 404, foreign.body);
  const viewerWrite = await app.inject({
    method: 'POST',
    url: '/v1/modules/snapproofos/customers',
    headers: headers(viewer, ownerA.currentTenantId),
    payload: { name: 'Denied' },
  });
  assert.equal(viewerWrite.statusCode, 403, viewerWrite.body);
  const linkId = shared.json().shareLink.id;
  const revoked = await app.inject({
    method: 'DELETE',
    url: `/v1/modules/snapproofos/share-links/${linkId}`,
    headers: headers(ownerA, ownerA.currentTenantId),
  });
  assert.equal(revoked.statusCode, 200, revoked.body);
  const afterRevoke = await app.inject({
    method: 'GET',
    url: `/v1/public/snapproofos/reports/${rawToken}`,
  });
  assert.equal(afterRevoke.statusCode, 404, afterRevoke.body);

  await app.close();
  app = await makeApp();
  const persisted = await app.inject({
    method: 'GET',
    url: `/v1/modules/snapproofos/jobs/${jobId}`,
    headers: headers(ownerA, ownerA.currentTenantId),
  });
  assert.equal(persisted.statusCode, 200, persisted.body);
  assert.equal(persisted.json().job.customerName, 'Field Proof Customer');
  assert.equal(persisted.json().parts.length, 1);
  assert.equal(Object.hasOwn(persisted.json().parts[0],'tenantId'),false);
  assert.equal(persisted.json().labor.length, 1);
  assert.equal(Object.hasOwn(persisted.json().labor[0],'tenantId'),false);
});
