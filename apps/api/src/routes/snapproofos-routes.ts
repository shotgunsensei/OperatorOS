import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { sql } from 'drizzle-orm';
import { db } from '../db.js';
import {
  createAttachment,
  getAttachmentContent,
  listAttachments,
} from '../lib/shared-attachments.js';
import {
  CASE_STATUSES,
  createCustodyHash,
  csvCell,
  parseCaseInput,
  parseCasePatch,
  parseCommentInput,
  parseDecisionInput,
  parseReportSubmission,
  parseEvidenceInput,
  parseFindingInput,
  parseListQuery,
  parseRetentionInput,
  sha256Json,
  SnapProofValidationError,
} from '../lib/snapproofos.js';
import { buildSnapProofMigrationPlan } from '../lib/snapproofos-import.js';
import {
  requireTenantAdmin,
  requireTenantModuleAccess,
  requireTenantModuleWriteAccess,
} from '../lib/tenant-auth.js';
import { appendActivityEvent } from '../lib/shared-usage-activity.js';

const readGuards = [requireTenantModuleAccess('snapproofos')];
const writeGuards = [...readGuards, requireTenantModuleWriteAccess];
const adminGuards = [...writeGuards, requireTenantAdmin];
const base = '/v1/modules/snapproofos';
type Executor = Pick<typeof db, 'execute'>;
type Context = { tenantId: string };
type User = { id: string };

function validation(reply: FastifyReply, error: unknown) {
  if (!(error instanceof SnapProofValidationError)) return false;
  reply.code(400).send({ error: error.message, code: error.code });
  return true;
}

function notFound(reply: FastifyReply, entity: string) {
  return reply.code(404).send({
    error: `${entity} not found`,
    code: `SNAPPROOF_${entity.toUpperCase().replaceAll(' ', '_')}_NOT_FOUND`,
  });
}

function conflict(reply: FastifyReply, error: string, code = 'SNAPPROOF_VERSION_CONFLICT') {
  return reply.code(409).send({ error, code });
}

function camelKey(key: string) {
  return key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

function safeRow(row: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(row)
    .filter(([key]) => !['tenant_id', 'deleted_at'].includes(key))
    .map(([key, value]) => [camelKey(key), value]));
}

async function moduleId(executor: Executor = db): Promise<string> {
  const result = await executor.execute(sql`SELECT id FROM modules WHERE slug='snapproofos' LIMIT 1`);
  const id = result.rows[0]?.id;
  if (!id) throw Object.assign(new Error('SnapProofOS module registry is unavailable'), { code: 'SNAPPROOF_MODULE_UNAVAILABLE' });
  return String(id);
}

async function scopedCase(tenantId: string, caseId: string, executor: Executor = db, lock = false) {
  const result = await executor.execute(sql`
    SELECT * FROM snapproof_cases
    WHERE tenant_id=${tenantId} AND id=${caseId} AND deleted_at IS NULL
    LIMIT 1
    ${lock ? sql`FOR UPDATE` : sql``}
  `);
  return result.rows[0] as Record<string, any> | undefined;
}

async function scopedEvidence(tenantId: string, evidenceId: string, executor: Executor = db) {
  const result = await executor.execute(sql`
    SELECT * FROM snapproof_evidence_items
    WHERE tenant_id=${tenantId} AND id=${evidenceId} AND deleted_at IS NULL
    LIMIT 1
  `);
  return result.rows[0] as Record<string, any> | undefined;
}

export async function appendCustody(input: {
  tenantId: string;
  caseId: string;
  evidenceId?: string | null;
  actorUserId: string | null;
  eventType: string;
  payload: Record<string, unknown>;
}, executor: Executor) {
  const evidenceId = input.evidenceId ?? null;
  const currentCase = await scopedCase(input.tenantId, input.caseId, executor, true);
  if (!currentCase) throw Object.assign(new Error('Case not found'), { code: 'SNAPPROOF_CASE_NOT_FOUND' });
  const latest = await executor.execute(sql`
    SELECT sequence_number,event_hash
    FROM snapproof_custody_events
    WHERE tenant_id=${input.tenantId} AND case_id=${input.caseId}
    ORDER BY sequence_number DESC LIMIT 1
  `);
  const previous = latest.rows[0] as Record<string, unknown> | undefined;
  const sequenceNumber = Number(previous?.sequence_number ?? 0) + 1;
  const previousHash = previous ? String(previous.event_hash) : null;
  const createdAt = new Date();
  const eventHash = createCustodyHash({
    tenantId: input.tenantId,
    caseId: input.caseId,
    evidenceId,
    actorUserId: input.actorUserId,
    sequenceNumber,
    eventType: input.eventType,
    previousHash,
    payload: input.payload,
    createdAt: createdAt.toISOString(),
  });
  const result = await executor.execute(sql`
    INSERT INTO snapproof_custody_events (
      tenant_id,case_id,evidence_id,actor_user_id,sequence_number,event_type,
      previous_hash,event_hash,payload,created_at
    ) VALUES (
      ${input.tenantId},${input.caseId},${evidenceId},${input.actorUserId},
      ${sequenceNumber},${input.eventType},${previousHash},${eventHash},
      ${JSON.stringify(input.payload)}::jsonb,${createdAt}
    )
    RETURNING *
  `);
  return result.rows[0] as Record<string, unknown>;
}

async function assertEvidenceBelongsToCase(tenantId: string, caseId: string, evidenceId: string | null) {
  if (!evidenceId) return true;
  const result = await db.execute(sql`
    SELECT 1 FROM snapproof_evidence_items
    WHERE tenant_id=${tenantId} AND case_id=${caseId} AND id=${evidenceId} AND deleted_at IS NULL
    LIMIT 1
  `);
  return result.rows.length === 1;
}

function attachmentError(reply: FastifyReply, error: any) {
  const code = String(error?.code ?? '');
  if (!code.startsWith('ATTACHMENT_')) return false;
  const status = ['ATTACHMENT_SCAN_PENDING', 'ATTACHMENT_QUARANTINED', 'ATTACHMENT_INTEGRITY_FAILED']
    .includes(code) ? 409 : 422;
  reply.code(status).send({ error: error.message, code });
  return true;
}

export async function registerSnapProofOsRoutes(app: FastifyInstance): Promise<void> {
  app.get(`${base}/dashboard`, { preHandler: readGuards }, async request => {
    const { tenantId } = (request as any).tenantContext as Context;
    const result = await db.execute(sql`
      SELECT
        (SELECT COUNT(*)::int FROM snapproof_cases WHERE tenant_id=${tenantId} AND deleted_at IS NULL) AS cases,
        (SELECT COUNT(*)::int FROM snapproof_evidence_items WHERE tenant_id=${tenantId} AND deleted_at IS NULL) AS evidence,
        (SELECT COUNT(*)::int FROM snapproof_evidence_items WHERE tenant_id=${tenantId} AND status='in_review' AND deleted_at IS NULL) AS evidence_in_review,
        (SELECT COUNT(*)::int FROM snapproof_findings WHERE tenant_id=${tenantId} AND status='open' AND deleted_at IS NULL) AS open_findings,
        (SELECT COUNT(*)::int FROM snapproof_reports WHERE tenant_id=${tenantId} AND status='approved') AS approved_reports,
        (SELECT COUNT(*)::int FROM snapproof_customers WHERE tenant_id=${tenantId} AND archived_at IS NULL) AS customers,
        (SELECT COUNT(*)::int FROM snapproof_cases WHERE tenant_id=${tenantId} AND job_status='in_progress' AND deleted_at IS NULL) AS active_jobs,
        (SELECT COUNT(*)::int FROM snapproof_cases WHERE tenant_id=${tenantId} AND job_status<>'archived' AND due_at<NOW() AND deleted_at IS NULL) AS overdue_jobs,
        (SELECT COALESCE(SUM(quantity*unit_price_cents),0)::bigint FROM snapproof_parts WHERE tenant_id=${tenantId} AND deleted_at IS NULL) AS parts_revenue_cents,
        (SELECT COALESCE(SUM(hours*rate_cents),0)::bigint FROM snapproof_labor WHERE tenant_id=${tenantId} AND deleted_at IS NULL) AS labor_revenue_cents,
        (SELECT COUNT(*)::int FROM shared_activity_events WHERE tenant_id=${tenantId} AND module_id=(SELECT id FROM modules WHERE slug='snapproofos' LIMIT 1) AND created_at>=NOW()-INTERVAL '7 days') AS recent_activity
    `);
    return { counts: safeRow(result.rows[0] as Record<string, unknown>) };
  });

  app.get(`${base}/cases`, { preHandler: readGuards }, async (request, reply) => {
    let query;
    try { query = parseListQuery(request.query); } catch (error) { if (validation(reply, error)) return; throw error; }
    if (query.status && !CASE_STATUSES.includes(query.status as any)) {
      return reply.code(400).send({ error: 'Invalid case status', code: 'SNAPPROOF_VALIDATION_FAILED' });
    }
    const { tenantId } = (request as any).tenantContext as Context;
    const search = query.search ? `%${query.search}%` : null;
    const result = await db.execute(sql`
      SELECT c.*,
        (SELECT COUNT(*)::int FROM snapproof_evidence_items e
          WHERE e.tenant_id=c.tenant_id AND e.case_id=c.id AND e.deleted_at IS NULL) AS evidence_count,
        COUNT(*) OVER()::int AS total_count
      FROM snapproof_cases c
      WHERE c.tenant_id=${tenantId} AND c.deleted_at IS NULL
        AND (${query.status}::text IS NULL OR c.status=${query.status})
        AND (${search}::text IS NULL OR c.title ILIKE ${search} OR c.reference ILIKE ${search})
      ORDER BY c.updated_at DESC,c.id DESC
      LIMIT ${query.limit} OFFSET ${query.offset}
    `);
    const total = Number(result.rows[0]?.total_count ?? 0);
    return { items: result.rows.map(row => safeRow(row as Record<string, unknown>)), total, limit: query.limit, offset: query.offset };
  });

  app.post(`${base}/cases`, { preHandler: writeGuards }, async (request, reply) => {
    let input;
    try { input = parseCaseInput(request.body); } catch (error) { if (validation(reply, error)) return; throw error; }
    const { tenantId } = (request as any).tenantContext as Context;
    const user = (request as any).user as User;
    try {
      const row = await db.transaction(async tx => {
        const settings = await tx.execute(sql`
          INSERT INTO snapproof_settings(tenant_id,updated_by_user_id)
          VALUES (${tenantId},${user.id}) ON CONFLICT (tenant_id) DO UPDATE SET tenant_id=EXCLUDED.tenant_id
          RETURNING default_retention_days
        `);
        const retentionDays = Number(settings.rows[0]?.default_retention_days ?? 2555);
        const retentionUntil = new Date(Date.now() + retentionDays * 86_400_000);
        const created = await tx.execute(sql`
          INSERT INTO snapproof_cases (
            tenant_id,created_by_user_id,assigned_to_user_id,reference,title,description,
            case_type,source_context,retention_until
          ) VALUES (
            ${tenantId},${user.id},${input.assignedToUserId},${input.reference},${input.title},
            ${input.description},${input.caseType},${JSON.stringify(input.sourceContext)}::jsonb,${retentionUntil}
          ) RETURNING *
        `);
        const value = created.rows[0] as Record<string, any>;
        await appendCustody({
          tenantId, caseId: String(value.id), actorUserId: user.id,
          eventType: 'case_created', payload: { reference: input.reference, title: input.title, caseType: input.caseType },
        }, tx);
        await appendActivityEvent({
          tenantId, moduleId: await moduleId(tx), actorUserId: user.id,
          objectType: 'snapproof_case', objectId: String(value.id), eventType: 'created',
          summary: `Created evidence case ${input.reference}`, metadata: { status: 'draft' },
        }, tx);
        return value;
      });
      return reply.code(201).send(safeRow(row));
    } catch (error: any) {
      if (error?.code === '23505') return conflict(reply, 'Case reference already exists', 'SNAPPROOF_CASE_REFERENCE_CONFLICT');
      throw error;
    }
  });

  app.get(`${base}/cases/:id`, { preHandler: readGuards }, async (request, reply) => {
    const { tenantId } = (request as any).tenantContext as Context;
    const id = (request.params as any).id;
    const row = await scopedCase(tenantId, id);
    if (!row) return notFound(reply, 'case');
    const [evidence, findings, comments, reports, attachments] = await Promise.all([
      db.execute(sql`SELECT * FROM snapproof_evidence_items WHERE tenant_id=${tenantId} AND case_id=${id} AND deleted_at IS NULL ORDER BY created_at DESC`),
      db.execute(sql`SELECT * FROM snapproof_findings WHERE tenant_id=${tenantId} AND case_id=${id} AND deleted_at IS NULL ORDER BY created_at DESC`),
      db.execute(sql`SELECT * FROM snapproof_comments WHERE tenant_id=${tenantId} AND case_id=${id} ORDER BY created_at,id`),
      db.execute(sql`SELECT * FROM snapproof_reports WHERE tenant_id=${tenantId} AND case_id=${id} ORDER BY created_at DESC`),
      listAttachments({ tenantId, moduleId: await moduleId(), objectType: 'snapproof_evidence', objectId: id, limit: 100 }),
    ]);
    return {
      case: safeRow(row),
      evidence: evidence.rows.map(value => safeRow(value as Record<string, unknown>)),
      findings: findings.rows.map(value => safeRow(value as Record<string, unknown>)),
      comments: comments.rows.map(value => safeRow(value as Record<string, unknown>)),
      reports: reports.rows.map(value => safeRow(value as Record<string, unknown>)),
      attachments,
    };
  });

  app.patch(`${base}/cases/:id`, { preHandler: writeGuards }, async (request, reply) => {
    let input;
    try { input = parseCasePatch(request.body); } catch (error) { if (validation(reply, error)) return; throw error; }
    const { tenantId } = (request as any).tenantContext as Context;
    const user = (request as any).user as User;
    const caseId = (request.params as any).id;
    const current = await scopedCase(tenantId, caseId);
    if (!current) return notFound(reply, 'case');
    if (!['draft', 'collecting', 'rejected'].includes(current.status)) return conflict(reply, 'Case cannot be edited in its current state', 'SNAPPROOF_CASE_STATE_CONFLICT');
    const changes = input.changes;
    const result = await db.transaction(async tx => {
      const updated = await tx.execute(sql`
        UPDATE snapproof_cases SET
          title=COALESCE(${changes.title as string | null | undefined},title),
          description=CASE WHEN ${'description' in changes} THEN ${changes.description as string | null} ELSE description END,
          case_type=COALESCE(${changes.caseType as string | null | undefined},case_type),
          source_context=CASE WHEN ${'sourceContext' in changes} THEN ${JSON.stringify(changes.sourceContext ?? {})}::jsonb ELSE source_context END,
          assigned_to_user_id=CASE WHEN ${'assignedToUserId' in changes} THEN ${changes.assignedToUserId as string | null} ELSE assigned_to_user_id END,
          version=version+1,updated_at=NOW()
        WHERE tenant_id=${tenantId} AND id=${caseId} AND version=${input.expectedVersion} AND deleted_at IS NULL
        RETURNING *
      `);
      const row = updated.rows[0] as Record<string, unknown> | undefined;
      if (!row) return null;
      await appendCustody({ tenantId, caseId, actorUserId: user.id, eventType: 'case_updated', payload: { fields: Object.keys(changes) } }, tx);
      return row;
    });
    return result ? safeRow(result) : conflict(reply, 'Case changed; reload before saving');
  });

  app.post(`${base}/cases/:id/submit`, { preHandler: writeGuards }, async (request, reply) => {
    const { tenantId } = (request as any).tenantContext as Context;
    const user = (request as any).user as User;
    const caseId = (request.params as any).id;
    const row = await db.transaction(async tx => {
      const countResult = await tx.execute(sql`
        SELECT COUNT(*)::int AS count FROM snapproof_evidence_items
        WHERE tenant_id=${tenantId} AND case_id=${caseId} AND deleted_at IS NULL
      `);
      if (Number(countResult.rows[0]?.count ?? 0) === 0) return 'empty';
      const updated = await tx.execute(sql`
        UPDATE snapproof_cases SET status='in_review',version=version+1,updated_at=NOW()
        WHERE tenant_id=${tenantId} AND id=${caseId} AND status IN ('draft','collecting','rejected') AND deleted_at IS NULL
        RETURNING *
      `);
      if (!updated.rows[0]) return null;
      await appendCustody({ tenantId, caseId, actorUserId: user.id, eventType: 'case_submitted', payload: {} }, tx);
      return updated.rows[0] as Record<string, unknown>;
    });
    if (row === 'empty') return conflict(reply, 'At least one evidence item is required', 'SNAPPROOF_CASE_EVIDENCE_REQUIRED');
    return row ? safeRow(row) : conflict(reply, 'Case is not eligible for review', 'SNAPPROOF_CASE_STATE_CONFLICT');
  });

  app.post(`${base}/cases/:id/decision`, { preHandler: adminGuards }, async (request, reply) => {
    let input;
    try { input = parseDecisionInput(request.body); } catch (error) { if (validation(reply, error)) return; throw error; }
    const { tenantId } = (request as any).tenantContext as Context;
    const user = (request as any).user as User;
    const caseId = (request.params as any).id;
    if (input.decision === 'approve') {
      const pending = await db.execute(sql`
        SELECT COUNT(*)::int AS count FROM snapproof_evidence_items
        WHERE tenant_id=${tenantId} AND case_id=${caseId} AND deleted_at IS NULL AND status<>'verified'
      `);
      if (Number(pending.rows[0]?.count ?? 0) > 0) {
        return conflict(reply, 'Every evidence item must be verified before case approval', 'SNAPPROOF_UNVERIFIED_EVIDENCE');
      }
    }
    const status = input.decision === 'approve' ? 'approved' : 'rejected';
    const eventType = input.decision === 'approve' ? 'case_approved' : 'case_rejected';
    const row = await db.transaction(async tx => {
      const updated = await tx.execute(sql`
        UPDATE snapproof_cases SET status=${status},version=version+1,updated_at=NOW()
        WHERE tenant_id=${tenantId} AND id=${caseId} AND status='in_review'
          AND version=${input.expectedVersion} AND deleted_at IS NULL
        RETURNING *
      `);
      if (!updated.rows[0]) return null;
      await appendCustody({ tenantId, caseId, actorUserId: user.id, eventType, payload: { reason: input.reason } }, tx);
      return updated.rows[0] as Record<string, unknown>;
    });
    return row ? safeRow(row) : conflict(reply, 'Case review state or version changed');
  });

  app.post(`${base}/cases/:id/evidence`, {
    preHandler: writeGuards,
    bodyLimit: 35_000_000,
  }, async (request, reply) => {
    let input;
    try { input = parseEvidenceInput(request.body); } catch (error) { if (validation(reply, error)) return; throw error; }
    const { tenantId } = (request as any).tenantContext as Context;
    const user = (request as any).user as User;
    const caseId = (request.params as any).id;
    const currentCase = await scopedCase(tenantId, caseId);
    if (!currentCase) return notFound(reply, 'case');
    if (!['draft', 'collecting', 'rejected'].includes(currentCase.status)) {
      return conflict(reply, 'Evidence cannot be added in the current case state', 'SNAPPROOF_CASE_STATE_CONFLICT');
    }
    try {
      const row = await db.transaction(async tx => {
        const evidenceId = randomUUID();
        const module = await moduleId(tx);
        const attachment = input.content ? await createAttachment({
          tenantId,
          moduleId: module,
          objectType: 'snapproof_evidence',
          objectId: caseId,
          originalName: input.originalName!,
          declaredMimeType: input.declaredMimeType,
          content: input.content,
          createdByUserId: user.id,
          retentionUntil: currentCase.retention_until ? new Date(currentCase.retention_until) : null,
          correlationId: request.id,
        }, tx) : null;
        const inserted = await tx.execute(sql`
          INSERT INTO snapproof_evidence_items (
            id,tenant_id,case_id,created_by_user_id,attachment_id,title,evidence_type,
            description,captured_at,source_type,source_reference,capture_context,attachment_sha256
          ) VALUES (
            ${evidenceId},${tenantId},${caseId},${user.id},${attachment?.id ?? null},
            ${input.title},${input.evidenceType},${input.description},${input.capturedAt},
            ${input.sourceType},${input.sourceReference},${JSON.stringify(input.captureContext)}::jsonb,
            ${attachment?.sha256 ?? null}
          ) RETURNING *
        `);
        await tx.execute(sql`
          UPDATE snapproof_cases SET status='collecting',version=version+1,updated_at=NOW()
          WHERE tenant_id=${tenantId} AND id=${caseId} AND status IN ('draft','rejected')
        `);
        await appendCustody({
          tenantId, caseId, evidenceId, actorUserId: user.id, eventType: 'evidence_captured',
          payload: {
            title: input.title, evidenceType: input.evidenceType, capturedAt: input.capturedAt.toISOString(),
            sourceType: input.sourceType, attachmentSha256: attachment?.sha256 ?? null,
          },
        }, tx);
        await appendActivityEvent({
          tenantId, moduleId: module, actorUserId: user.id, objectType: 'snapproof_evidence',
          objectId: evidenceId, eventType: 'captured', summary: `Captured ${input.evidenceType} evidence`,
          metadata: { caseId, hasAttachment: !!attachment },
        }, tx);
        return inserted.rows[0] as Record<string, unknown>;
      });
      return reply.code(201).send(safeRow(row));
    } catch (error) {
      if (attachmentError(reply, error)) return;
      throw error;
    }
  });

  app.get(`${base}/evidence`, { preHandler: readGuards }, async (request, reply) => {
    let query;
    try { query = parseListQuery(request.query); } catch (error) { if (validation(reply, error)) return; throw error; }
    const { tenantId } = (request as any).tenantContext as Context;
    const search = query.search ? `%${query.search}%` : null;
    const result = await db.execute(sql`
      SELECT e.*,c.reference AS case_reference,c.title AS case_title,COUNT(*) OVER()::int AS total_count
      FROM snapproof_evidence_items e JOIN snapproof_cases c
        ON c.tenant_id=e.tenant_id AND c.id=e.case_id
      WHERE e.tenant_id=${tenantId} AND e.deleted_at IS NULL AND c.deleted_at IS NULL
        AND (${query.status}::text IS NULL OR e.status=${query.status})
        AND (${search}::text IS NULL OR e.title ILIKE ${search} OR c.reference ILIKE ${search})
      ORDER BY e.updated_at DESC,e.id DESC LIMIT ${query.limit} OFFSET ${query.offset}
    `);
    return {
      items: result.rows.map(row => safeRow(row as Record<string, unknown>)),
      total: Number(result.rows[0]?.total_count ?? 0), limit: query.limit, offset: query.offset,
    };
  });

  app.get(`${base}/evidence/:id`, { preHandler: readGuards }, async (request, reply) => {
    const { tenantId } = (request as any).tenantContext as Context;
    const row = await scopedEvidence(tenantId, (request.params as any).id);
    return row ? { evidence: safeRow(row) } : notFound(reply, 'evidence');
  });

  app.post(`${base}/evidence/:id/submit`, { preHandler: writeGuards }, async (request, reply) => {
    const { tenantId } = (request as any).tenantContext as Context;
    const user = (request as any).user as User;
    const evidenceId = (request.params as any).id;
    const row = await db.transaction(async tx => {
      const updated = await tx.execute(sql`
        UPDATE snapproof_evidence_items SET status='in_review',version=version+1,updated_at=NOW()
        WHERE tenant_id=${tenantId} AND id=${evidenceId} AND status IN ('captured','rejected') AND deleted_at IS NULL
        RETURNING *
      `);
      const value = updated.rows[0] as Record<string, any> | undefined;
      if (!value) return null;
      await appendCustody({ tenantId, caseId: String(value.case_id), evidenceId, actorUserId: user.id, eventType: 'evidence_submitted', payload: {} }, tx);
      return value;
    });
    return row ? safeRow(row) : conflict(reply, 'Evidence is not eligible for review', 'SNAPPROOF_EVIDENCE_STATE_CONFLICT');
  });

  app.post(`${base}/evidence/:id/decision`, { preHandler: adminGuards }, async (request, reply) => {
    let input;
    try { input = parseDecisionInput(request.body); } catch (error) { if (validation(reply, error)) return; throw error; }
    const { tenantId } = (request as any).tenantContext as Context;
    const user = (request as any).user as User;
    const evidenceId = (request.params as any).id;
    const current = await scopedEvidence(tenantId, evidenceId);
    if (!current) return notFound(reply, 'evidence');
    if (input.decision === 'approve' && current.attachment_id) {
      try {
        const content = await getAttachmentContent({
          tenantId, moduleId: await moduleId(), attachmentId: String(current.attachment_id),
          objectType: 'snapproof_evidence', objectId: String(current.case_id),
        });
        if (!content) return notFound(reply, 'evidence attachment');
      } catch (error) {
        if (attachmentError(reply, error)) return;
        throw error;
      }
    }
    const status = input.decision === 'approve' ? 'verified' : 'rejected';
    const eventType = input.decision === 'approve' ? 'evidence_verified' : 'evidence_rejected';
    const row = await db.transaction(async tx => {
      const updated = await tx.execute(sql`
        UPDATE snapproof_evidence_items SET
          status=${status},
          verified_by_user_id=CASE WHEN ${status}='verified' THEN ${user.id} ELSE NULL END,
          verified_at=CASE WHEN ${status}='verified' THEN NOW() ELSE NULL END,
          rejection_reason=CASE WHEN ${status}='rejected' THEN ${input.reason} ELSE NULL END,
          version=version+1,updated_at=NOW()
        WHERE tenant_id=${tenantId} AND id=${evidenceId} AND status='in_review'
          AND version=${input.expectedVersion} AND deleted_at IS NULL
        RETURNING *
      `);
      const value = updated.rows[0] as Record<string, any> | undefined;
      if (!value) return null;
      await appendCustody({
        tenantId, caseId: String(value.case_id), evidenceId, actorUserId: user.id,
        eventType, payload: { reason: input.reason, attachmentSha256: value.attachment_sha256 },
      }, tx);
      return value;
    });
    return row ? safeRow(row) : conflict(reply, 'Evidence review state or version changed');
  });

  app.get(`${base}/evidence/:id/download`, { preHandler: readGuards }, async (request, reply) => {
    const { tenantId } = (request as any).tenantContext as Context;
    const user = (request as any).user as User;
    const evidenceId = (request.params as any).id;
    const evidence = await scopedEvidence(tenantId, evidenceId);
    if (!evidence?.attachment_id) return notFound(reply, 'evidence attachment');
    try {
      const result = await getAttachmentContent({
        tenantId, moduleId: await moduleId(), attachmentId: String(evidence.attachment_id),
        objectType: 'snapproof_evidence', objectId: String(evidence.case_id),
      });
      if (!result) return notFound(reply, 'evidence attachment');
      await db.transaction(tx => appendCustody({
        tenantId, caseId: String(evidence.case_id), evidenceId, actorUserId: user.id,
        eventType: 'evidence_downloaded', payload: { attachmentSha256: evidence.attachment_sha256 },
      }, tx));
      reply.type(String(result.metadata.detected_mime_type))
        .header('Content-Disposition', `attachment; filename="${String(result.metadata.original_name).replaceAll('"', '')}"`)
        .header('Cache-Control', 'private, no-store')
        .header('X-Content-Type-Options', 'nosniff');
      return reply.send(result.content);
    } catch (error) {
      if (attachmentError(reply, error)) return;
      throw error;
    }
  });

  app.post(`${base}/evidence/:id/integrity`, { preHandler: writeGuards }, async (request, reply) => {
    const { tenantId } = (request as any).tenantContext as Context;
    const user = (request as any).user as User;
    const evidenceId = (request.params as any).id;
    const evidence = await scopedEvidence(tenantId, evidenceId);
    if (!evidence) return notFound(reply, 'evidence');
    if (!evidence.attachment_id) return { ok: true, evidenceId, kind: 'note', sha256: null };
    try {
      const result = await getAttachmentContent({
        tenantId, moduleId: await moduleId(), attachmentId: String(evidence.attachment_id),
        objectType: 'snapproof_evidence', objectId: String(evidence.case_id),
      });
      if (!result) return notFound(reply, 'evidence attachment');
      await db.transaction(tx => appendCustody({
        tenantId, caseId: String(evidence.case_id), evidenceId, actorUserId: user.id,
        eventType: 'integrity_checked',
        payload: { result: 'matched', sha256: result.metadata.sha256 },
      }, tx));
      return { ok: true, evidenceId, sha256: result.metadata.sha256 };
    } catch (error) {
      if (attachmentError(reply, error)) return;
      throw error;
    }
  });

  app.get(`${base}/cases/:id/findings`, { preHandler: readGuards }, async (request, reply) => {
    const { tenantId } = (request as any).tenantContext as Context;
    const caseId = (request.params as any).id;
    if (!await scopedCase(tenantId, caseId)) return notFound(reply, 'case');
    const result = await db.execute(sql`
      SELECT * FROM snapproof_findings WHERE tenant_id=${tenantId} AND case_id=${caseId}
        AND deleted_at IS NULL ORDER BY created_at DESC
    `);
    return { findings: result.rows.map(row => safeRow(row as Record<string, unknown>)) };
  });

  app.post(`${base}/cases/:id/findings`, { preHandler: writeGuards }, async (request, reply) => {
    let input;
    try { input = parseFindingInput(request.body); } catch (error) { if (validation(reply, error)) return; throw error; }
    const { tenantId } = (request as any).tenantContext as Context;
    const user = (request as any).user as User;
    const caseId = (request.params as any).id;
    const currentCase = await scopedCase(tenantId, caseId);
    if (!currentCase) return notFound(reply, 'case');
    if (!['draft', 'collecting', 'rejected'].includes(currentCase.status)) {
      return conflict(reply, 'Findings cannot be added in the current case state', 'SNAPPROOF_CASE_STATE_CONFLICT');
    }
    if (!await assertEvidenceBelongsToCase(tenantId, caseId, input.evidenceId)) return notFound(reply, 'evidence');
    const row = await db.transaction(async tx => {
      const inserted = await tx.execute(sql`
        INSERT INTO snapproof_findings (
          tenant_id,case_id,evidence_id,created_by_user_id,title,description,recommendation,category,severity
        ) VALUES (
          ${tenantId},${caseId},${input.evidenceId},${user.id},${input.title},${input.description},
          ${input.recommendation},${input.category},${input.severity}
        ) RETURNING *
      `);
      const value = inserted.rows[0] as Record<string, any>;
      await appendCustody({
        tenantId, caseId, evidenceId: input.evidenceId, actorUserId: user.id,
        eventType: 'finding_added', payload: { findingId: value.id, title: input.title, severity: input.severity },
      }, tx);
      return value;
    });
    return reply.code(201).send(safeRow(row));
  });

  app.get(`${base}/cases/:id/comments`, { preHandler: readGuards }, async (request, reply) => {
    const { tenantId } = (request as any).tenantContext as Context;
    const caseId = (request.params as any).id;
    if (!await scopedCase(tenantId, caseId)) return notFound(reply, 'case');
    const result = await db.execute(sql`
      SELECT * FROM snapproof_comments WHERE tenant_id=${tenantId} AND case_id=${caseId} ORDER BY created_at,id
    `);
    return { comments: result.rows.map(row => safeRow(row as Record<string, unknown>)) };
  });

  app.post(`${base}/cases/:id/comments`, { preHandler: writeGuards }, async (request, reply) => {
    let input;
    try { input = parseCommentInput(request.body); } catch (error) { if (validation(reply, error)) return; throw error; }
    const { tenantId } = (request as any).tenantContext as Context;
    const user = (request as any).user as User;
    const caseId = (request.params as any).id;
    if (!await scopedCase(tenantId, caseId)) return notFound(reply, 'case');
    if (!await assertEvidenceBelongsToCase(tenantId, caseId, input.evidenceId)) return notFound(reply, 'evidence');
    const row = await db.transaction(async tx => {
      const inserted = await tx.execute(sql`
        INSERT INTO snapproof_comments(tenant_id,case_id,evidence_id,created_by_user_id,comment_type,body)
        VALUES (${tenantId},${caseId},${input.evidenceId},${user.id},${input.commentType},${input.body})
        RETURNING *
      `);
      const value = inserted.rows[0] as Record<string, any>;
      await appendCustody({
        tenantId, caseId, evidenceId: input.evidenceId, actorUserId: user.id,
        eventType: 'comment_added', payload: { commentId: value.id, commentType: input.commentType },
      }, tx);
      return value;
    });
    return reply.code(201).send(safeRow(row));
  });

  app.get(`${base}/cases/:id/custody`, { preHandler: readGuards }, async (request, reply) => {
    const { tenantId } = (request as any).tenantContext as Context;
    const caseId = (request.params as any).id;
    if (!await scopedCase(tenantId, caseId)) return notFound(reply, 'case');
    const result = await db.execute(sql`
      SELECT id,case_id,evidence_id,actor_user_id,sequence_number,event_type,previous_hash,event_hash,payload,created_at
      FROM snapproof_custody_events WHERE tenant_id=${tenantId} AND case_id=${caseId}
      ORDER BY sequence_number
    `);
    return { events: result.rows.map(row => safeRow(row as Record<string, unknown>)) };
  });

  app.patch(`${base}/cases/:id/retention`, { preHandler: adminGuards }, async (request, reply) => {
    let input;
    try { input = parseRetentionInput(request.body); } catch (error) { if (validation(reply, error)) return; throw error; }
    const { tenantId } = (request as any).tenantContext as Context;
    const user = (request as any).user as User;
    const caseId = (request.params as any).id;
    const row = await db.transaction(async tx => {
      const current = await scopedCase(tenantId, caseId, tx, true);
      if (!current || Number(current.version) !== input.expectedVersion) return null;
      const legalHold = input.legalHold ?? Boolean(current.legal_hold);
      const retentionUntil = input.retentionUntil === undefined ? current.retention_until : input.retentionUntil;
      const updated = await tx.execute(sql`
        UPDATE snapproof_cases SET legal_hold=${legalHold},retention_until=${retentionUntil},
          version=version+1,updated_at=NOW()
        WHERE tenant_id=${tenantId} AND id=${caseId} AND version=${input.expectedVersion}
        RETURNING *
      `);
      await tx.execute(sql`
        UPDATE shared_attachments SET retention_until=${retentionUntil},updated_at=NOW(),version=version+1
        WHERE tenant_id=${tenantId} AND module_id=${await moduleId(tx)}
          AND object_type='snapproof_evidence' AND object_id=${caseId} AND deleted_at IS NULL
      `);
      await appendCustody({
        tenantId, caseId, actorUserId: user.id,
        eventType: input.legalHold === undefined ? 'retention_changed' : 'legal_hold_changed',
        payload: { legalHold, retentionUntil: retentionUntil ? new Date(retentionUntil).toISOString() : null },
      }, tx);
      return updated.rows[0] as Record<string, unknown>;
    });
    return row ? safeRow(row) : conflict(reply, 'Case retention state or version changed');
  });

  app.post(`${base}/cases/:id/archive`, { preHandler: adminGuards }, async (request, reply) => {
    const { tenantId } = (request as any).tenantContext as Context;
    const user = (request as any).user as User;
    const caseId = (request.params as any).id;
    const row = await db.transaction(async tx => {
      const updated = await tx.execute(sql`
        UPDATE snapproof_cases SET status='archived',version=version+1,updated_at=NOW()
        WHERE tenant_id=${tenantId} AND id=${caseId} AND legal_hold=FALSE
          AND status IN ('approved','rejected') AND deleted_at IS NULL
        RETURNING *
      `);
      if (!updated.rows[0]) return null;
      await tx.execute(sql`
        UPDATE snapproof_evidence_items SET status='archived',version=version+1,updated_at=NOW()
        WHERE tenant_id=${tenantId} AND case_id=${caseId} AND deleted_at IS NULL
      `);
      await appendCustody({ tenantId, caseId, actorUserId: user.id, eventType: 'case_archived', payload: {} }, tx);
      return updated.rows[0] as Record<string, unknown>;
    });
    return row ? safeRow(row) : conflict(reply, 'Case cannot be archived while on legal hold or in its current state', 'SNAPPROOF_ARCHIVE_BLOCKED');
  });

  app.get(`${base}/reports`, { preHandler: readGuards }, async (request, reply) => {
    let query;
    try { query = parseListQuery(request.query); } catch (error) { if (validation(reply, error)) return; throw error; }
    const { tenantId } = (request as any).tenantContext as Context;
    const result = await db.execute(sql`
      SELECT r.*,c.reference AS case_reference,c.title AS case_title,COUNT(*) OVER()::int AS total_count
      FROM snapproof_reports r JOIN snapproof_cases c ON c.tenant_id=r.tenant_id AND c.id=r.case_id
      WHERE r.tenant_id=${tenantId} AND (${query.status}::text IS NULL OR r.status=${query.status})
      ORDER BY r.updated_at DESC LIMIT ${query.limit} OFFSET ${query.offset}
    `);
    return {
      items: result.rows.map(row => safeRow(row as Record<string, unknown>)),
      total: Number(result.rows[0]?.total_count ?? 0), limit: query.limit, offset: query.offset,
    };
  });

  app.post(`${base}/cases/:id/reports`, { preHandler: writeGuards }, async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title || title.length > 200) return reply.code(400).send({ error: 'title is required and must not exceed 200 characters', code: 'SNAPPROOF_VALIDATION_FAILED' });
    const { tenantId } = (request as any).tenantContext as Context;
    const user = (request as any).user as User;
    const caseId = (request.params as any).id;
    const caseRow = await scopedCase(tenantId, caseId);
    if (!caseRow) return notFound(reply, 'case');
    if (caseRow.status !== 'approved') {
      return conflict(reply, 'Reports require an approved case', 'SNAPPROOF_CASE_NOT_APPROVED');
    }
    const [evidence, findings] = await Promise.all([
      db.execute(sql`
        SELECT id,title,evidence_type,description,captured_at,source_type,source_reference,status,attachment_sha256
        FROM snapproof_evidence_items WHERE tenant_id=${tenantId} AND case_id=${caseId} AND deleted_at IS NULL ORDER BY created_at,id
      `),
      db.execute(sql`
        SELECT id,evidence_id,title,description,recommendation,category,severity,status
        FROM snapproof_findings WHERE tenant_id=${tenantId} AND case_id=${caseId} AND deleted_at IS NULL ORDER BY created_at,id
      `),
    ]);
    const content = {
      schema: 'operatoros.snapproof.report.v1',
      generatedAt: new Date().toISOString(),
      case: {
        id: caseRow.id, reference: caseRow.reference, title: caseRow.title,
        description: caseRow.description, caseType: caseRow.case_type, status: caseRow.status,
      },
      evidence: evidence.rows.map(row => safeRow(row as Record<string, unknown>)),
      findings: findings.rows.map(row => safeRow(row as Record<string, unknown>)),
    };
    const contentHash = sha256Json(content);
    const row = await db.transaction(async tx => {
      const inserted = await tx.execute(sql`
        INSERT INTO snapproof_reports(tenant_id,case_id,created_by_user_id,title,content,content_hash)
        VALUES (${tenantId},${caseId},${user.id},${title},${JSON.stringify(content)}::jsonb,${contentHash})
        RETURNING *
      `);
      const value = inserted.rows[0] as Record<string, any>;
      await appendCustody({
        tenantId, caseId, actorUserId: user.id, eventType: 'report_created',
        payload: { reportId: value.id, contentHash },
      }, tx);
      return value;
    });
    return reply.code(201).send(safeRow(row));
  });

  app.get(`${base}/reports/:id`, { preHandler: readGuards }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { tenantId } = (request as any).tenantContext as Context;
    const result = await db.execute(sql`
      SELECT * FROM snapproof_reports WHERE tenant_id=${tenantId} AND id=${(request.params as any).id} LIMIT 1
    `);
    return result.rows[0] ? { report: safeRow(result.rows[0] as Record<string, unknown>) } : notFound(reply, 'report');
  });

  app.post(`${base}/reports/:id/submit`, { preHandler: writeGuards }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    let input;try{input=parseReportSubmission(request.body);}catch(error){if(validation(reply,error))return;throw error;}
    const { tenantId } = (request as any).tenantContext as Context;
    const user=(request as any).user as User,reportId=(request.params as any).id;
    const result=await db.transaction(async tx=>{
      const linked=await tx.execute(sql`SELECT case_id FROM snapproof_reports WHERE tenant_id=${tenantId} AND id=${reportId} LIMIT 1`);
      const caseId=linked.rows[0]?.case_id;if(typeof caseId!=='string'||!await scopedCase(tenantId,caseId,tx,true))return null;
      const current=await tx.execute(sql`SELECT * FROM snapproof_reports WHERE tenant_id=${tenantId} AND case_id=${caseId} AND id=${reportId} FOR UPDATE`);
      const row=current.rows[0] as Record<string,any>|undefined;if(!row||row.content_hash!==input.expectedContentHash||(row.content?.fingerprintEncoding==='canonical-json-v1'&&sha256Json(row.content)!==row.content_hash))return null;
      const mod=await moduleId(tx);
      const prior=await tx.execute(sql`SELECT id,actor_user_id,metadata_json FROM shared_activity_events WHERE tenant_id=${tenantId} AND module_id=${mod} AND object_type='snapproof_report' AND object_id=${reportId} AND event_type='report_submitted' AND correlation_id=${input.requestId} LIMIT 2`);
      if(prior.rows.length){
        const saved=prior.rows[0] as Record<string,any>;
        if(prior.rows.length!==1||saved.actor_user_id!==user.id||saved.metadata_json?.contentHash!==input.expectedContentHash||saved.metadata_json?.expectedVersion!==input.expectedVersion||row.version!==input.expectedVersion+1||row.status!=='in_review')return null;
        return {...safeRow(row),submissionReceiptId:saved.id,requestId:input.requestId,replayed:true};
      }
      if(row.version!==input.expectedVersion||!['draft','rejected'].includes(row.status))return null;
      const updated=await tx.execute(sql`UPDATE snapproof_reports SET status='in_review',version=version+1,updated_at=NOW() WHERE tenant_id=${tenantId} AND case_id=${caseId} AND id=${reportId} AND version=${input.expectedVersion} AND content_hash=${input.expectedContentHash} AND status IN ('draft','rejected') RETURNING *`);
      const actual=updated.rows[0] as Record<string,any>|undefined;if(!actual)return null;
      const receipt=await appendActivityEvent({tenantId,moduleId:mod,actorUserId:user.id,objectType:'snapproof_report',objectId:reportId,eventType:'report_submitted',summary:'Exact report revision submitted for internal review',correlationId:input.requestId,metadata:{caseId,contentHash:input.expectedContentHash,expectedVersion:input.expectedVersion,previousStatus:row.status}},tx);
      return {...safeRow(actual),submissionReceiptId:receipt.id,requestId:input.requestId,replayed:false};
    });
    return result??conflict(reply,'Report snapshot or review state changed','SNAPPROOF_REPORT_STATE_CONFLICT');
  });
  // Manager workday: current frozen field reports only, with minimal job context.
  app.get(`${base}/report-review-work`,{preHandler:adminGuards},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');if((request as any).tenantContext.viaPlatformRole)return notFound(reply,'review work');
    if(Object.keys(request.query as Record<string,unknown>).length)return reply.code(400).send({error:'Load current report review work.'});
    const {tenantId}=(request as any).tenantContext as Context;
    const rows=await db.execute(sql`SELECT r.id,r.case_id,r.title,r.status,r.version,r.content_hash,r.updated_at,c.title AS job_title,c.reference AS job_reference,c.status AS proof_status,c.version AS case_version FROM snapproof_reports r JOIN snapproof_cases c ON c.id=r.case_id AND c.tenant_id=r.tenant_id AND c.deleted_at IS NULL WHERE r.tenant_id=${tenantId} AND r.status='in_review' AND c.status<>'archived' AND r.content->>'schema'='operatoros.snapproof.report.v2' ORDER BY r.updated_at,r.id LIMIT 101`);
    return {work:rows.rows.slice(0,100).map(row=>safeRow(row as Record<string,unknown>)),truncated:rows.rows.length>100};
  });
  const decisionUuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
  function publicReportDecision(row:Record<string,any>){const m=row.metadata_json;
    if(!m||!decisionUuid(row.id)||!decisionUuid(m.caseId)||!decisionUuid(m.reportId)||!decisionUuid(m.custodyEventId)||!Number.isSafeInteger(m.expectedVersion)||m.version!==m.expectedVersion+1||!Number.isSafeInteger(m.caseVersion)||!['approved','rejected'].includes(m.status)||typeof m.contentHash!=='string'||!/^[a-f0-9]{64}$/.test(m.contentHash)||typeof m.snapshotSha256!=='string'||!/^[a-f0-9]{64}$/.test(m.snapshotSha256)||typeof m.custodyEventHash!=='string'||!/^[a-f0-9]{64}$/.test(m.custodyEventHash)||!decisionUuid(row.correlation_id))return null;
    return {id:row.id,requestId:row.correlation_id,caseId:m.caseId,reportId:m.reportId,previousVersion:m.expectedVersion,version:m.version,caseVersion:m.caseVersion,contentHash:m.contentHash,snapshotSha256:m.snapshotSha256,status:m.status,custodyEventId:m.custodyEventId,custodyEventHash:m.custodyEventHash};
  }
  async function verifiedReportDecision(row:Record<string,any>,tenantId:string,userId:string,executor:Executor){
    const receipt=publicReportDecision(row);if(!receipt)return null;
    const found=await executor.execute(sql`SELECT event_type,event_hash,payload FROM snapproof_custody_events WHERE tenant_id=${tenantId} AND case_id=${receipt.caseId} AND id=${receipt.custodyEventId} AND actor_user_id=${userId} LIMIT 1`);
    const native=found.rows[0] as Record<string,any>|undefined,payload=native?.payload;
    if(!native||native.event_hash!==receipt.custodyEventHash||native.event_type!==(receipt.status==='approved'?'report_approved':'report_rejected')||payload?.reportId!==receipt.reportId||payload?.requestId!==receipt.requestId||payload?.contentHash!==receipt.contentHash||payload?.snapshotSha256!==receipt.snapshotSha256||payload?.previousReportVersion!==receipt.previousVersion||payload?.caseVersion!==receipt.caseVersion)return null;
    return receipt;
  }
  app.post(`${base}/reports/:id/decision`, { preHandler: adminGuards }, async (request, reply) => {
    reply.header('Cache-Control','private, no-store');
    let input;try { input = parseDecisionInput(request.body); } catch (error) { if (validation(reply, error)) return; throw error; }
    const raw=request.body as Record<string,unknown>,exact='requestId' in raw||'expectedContentHash' in raw||'expectedCaseVersion' in raw;
    if(exact&&(!decisionUuid((request.params as any).id)||!decisionUuid(raw.requestId)||typeof raw.expectedContentHash!=='string'||!/^[a-f0-9]{64}$/.test(raw.expectedContentHash)||typeof raw.expectedCaseVersion!=='number'||!Number.isSafeInteger(raw.expectedCaseVersion)||raw.expectedCaseVersion<1||raw.expectedCaseVersion>2147483647||typeof raw.expectedVersion!=='number'||!Number.isSafeInteger(raw.expectedVersion)||raw.expectedVersion<1||raw.expectedVersion>2147483647||Object.keys(raw).some(k=>!['requestId','expectedContentHash','expectedCaseVersion','expectedVersion','decision','reason'].includes(k))))return reply.code(400).send({error:'Choose an exact report and case edition and review request identity.'});
    if(exact&&(request as any).tenantContext.viaPlatformRole)return notFound(reply,'report');
    const { tenantId } = (request as any).tenantContext as Context;
    const user = (request as any).user as User,reportId = (request.params as any).id;
    const status = input.decision === 'approve' ? 'approved' : 'rejected',eventType = input.decision === 'approve' ? 'report_approved' : 'report_rejected';
    const commandSha256=exact?sha256Json({reportId,...input,expectedCaseVersion:raw.expectedCaseVersion,expectedContentHash:raw.expectedContentHash,requestId:raw.requestId}):'';
    const result = await db.transaction(async tx => {
      const caseState=await tx.execute(sql`SELECT c.id,c.status,c.version FROM snapproof_reports r JOIN snapproof_cases c ON c.tenant_id=r.tenant_id AND c.id=r.case_id WHERE r.tenant_id=${tenantId} AND r.id=${reportId} AND c.deleted_at IS NULL FOR UPDATE OF c`);
      const caseRow=caseState.rows[0] as Record<string,any>|undefined;if(!caseRow)return null;
      const mod=exact?await moduleId(tx):null;
      if(exact){
        const saved=await tx.execute(sql`SELECT id,actor_user_id,metadata_json,correlation_id FROM shared_activity_events WHERE tenant_id=${tenantId} AND module_id=${mod} AND object_type='snapproof_report' AND object_id=${reportId} AND event_type='report_decision_recorded' AND correlation_id=${raw.requestId} LIMIT 2`);
        if(saved.rows.length){const prior=saved.rows[0] as Record<string,any>,receipt=await verifiedReportDecision(prior,tenantId,user.id,tx);if(saved.rows.length!==1||prior.actor_user_id!==user.id||prior.metadata_json?.commandSha256!==commandSha256||!receipt||receipt.caseId!==caseRow.id||receipt.reportId!==reportId)return null;return {id:reportId,caseId:receipt.caseId,version:receipt.version,status:receipt.status,contentHash:receipt.contentHash,decisionReceipt:receipt,replayed:true};}
      }
      if((input.decision==='approve'&&caseRow.status!=='approved')||(exact&&(caseRow.version!==raw.expectedCaseVersion||caseRow.status==='archived')))return null;
      const checked=await tx.execute(sql`SELECT content,content_hash FROM snapproof_reports WHERE tenant_id=${tenantId} AND case_id=${caseRow.id} AND id=${reportId} AND status='in_review' AND version=${input.expectedVersion} ${exact?sql`AND content_hash=${raw.expectedContentHash}`:sql``} FOR UPDATE`);const content=checked.rows[0]?.content as Record<string,unknown>|undefined;if(!content)return null;const snapshotSha256=sha256Json(content);if(content.fingerprintEncoding==='canonical-json-v1'&&snapshotSha256!==checked.rows[0].content_hash)return null;
      const updated = await tx.execute(sql`
        UPDATE snapproof_reports SET status=${status},
          approved_by_user_id=CASE WHEN ${status}='approved' THEN ${user.id} ELSE NULL END,
          approved_at=CASE WHEN ${status}='approved' THEN NOW() ELSE NULL END,
          version=version+1,updated_at=NOW()
        WHERE tenant_id=${tenantId} AND id=${reportId} AND case_id=${caseRow.id} AND status='in_review' AND version=${input.expectedVersion}
          ${exact?sql`AND content_hash=${raw.expectedContentHash}`:sql``}
        RETURNING *
      `);
      const value = updated.rows[0] as Record<string, any> | undefined;if(!value)return null;
      const custody=await appendCustody({tenantId,caseId:String(value.case_id),actorUserId:user.id,eventType,payload:{reportId,contentHash:value.content_hash,reason:input.reason,...(exact?{requestId:raw.requestId,previousReportVersion:input.expectedVersion,caseVersion:caseRow.version,snapshotSha256}:{})}},tx);
      if(!exact)return safeRow(value);
      const event=await appendActivityEvent({tenantId,moduleId:mod!,actorUserId:user.id,objectType:'snapproof_report',objectId:reportId,eventType:'report_decision_recorded',summary:'Recorded exact report manager review decision',correlationId:String(raw.requestId),metadata:{reportId,caseId:caseRow.id,commandSha256,expectedVersion:input.expectedVersion,version:value.version,caseVersion:caseRow.version,contentHash:value.content_hash,snapshotSha256,status,custodyEventId:custody.id,custodyEventHash:custody.event_hash}},tx);
      const receipt=await verifiedReportDecision(event,tenantId,user.id,tx);if(!receipt)throw Error('Exact report decision receipt unavailable.');return {...safeRow(value),decisionReceipt:receipt,replayed:false};
    });
    return result??conflict(reply,'Report review state, case, exact content or original request changed');
  });
  app.get(`${base}/reports/:id/decision-receipts/:requestId`,{preHandler:adminGuards},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');const {tenantId}=(request as any).tenantContext as Context,user=(request as any).user as User,{id,requestId}=request.params as Record<string,string>;
    if((request as any).tenantContext.viaPlatformRole||!decisionUuid(id)||!decisionUuid(requestId)||Object.keys(request.query as Record<string,unknown>).length)return notFound(reply,'decision receipt');
    const rows=await db.execute(sql`SELECT a.id,a.metadata_json,a.correlation_id FROM shared_activity_events a JOIN modules m ON m.id=a.module_id AND m.slug='snapproofos' JOIN snapproof_reports r ON r.tenant_id=a.tenant_id AND r.id=a.object_id JOIN snapproof_cases c ON c.tenant_id=r.tenant_id AND c.id=r.case_id AND c.deleted_at IS NULL WHERE a.tenant_id=${tenantId} AND a.actor_user_id=${user.id} AND a.object_type='snapproof_report' AND a.object_id=${id} AND a.event_type='report_decision_recorded' AND a.correlation_id=${requestId} LIMIT 2`);
    const receipt=rows.rows.length===1?await verifiedReportDecision(rows.rows[0] as Record<string,any>,tenantId,user.id,db):null;if(!receipt||receipt.reportId!==id)return notFound(reply,'decision receipt');return {decisionReceipt:receipt};
  });

  app.get(`${base}/reports/:id/export`, { preHandler: readGuards }, async (request, reply) => {
    const format = (request.query as any)?.format;
    if (!['json', 'csv'].includes(format)) return reply.code(400).send({ error: 'format must be json or csv', code: 'SNAPPROOF_EXPORT_FORMAT_INVALID' });
    const { tenantId } = (request as any).tenantContext as Context;
    const user = (request as any).user as User;
    const reportId = (request.params as any).id;
    const result = await db.execute(sql`
      SELECT * FROM snapproof_reports WHERE tenant_id=${tenantId} AND id=${reportId} AND status='approved' LIMIT 1
    `);
    const report = result.rows[0] as Record<string, any> | undefined;
    if (!report) return notFound(reply, 'approved report');
    const custody = await db.execute(sql`
      SELECT sequence_number,event_type,event_hash,previous_hash,created_at
      FROM snapproof_custody_events WHERE tenant_id=${tenantId} AND case_id=${report.case_id}
      ORDER BY sequence_number
    `);
    const provenance = {
      schema: 'operatoros.snapproof.export-provenance.v1',
      tenantId,
      caseId: report.case_id,
      reportId,
      reportContentHash: report.content_hash,
      custodyHeadHash: custody.rows.at(-1)?.event_hash ?? null,
      custodyEventCount: custody.rows.length,
      generatedAt: new Date().toISOString(),
      generatedByUserId: user.id,
    };
    let content: string;
    let contentType: string;
    let filename: string;
    if (format === 'json') {
      content = JSON.stringify({ report: safeRow(report), provenance, custody: custody.rows.map(row => safeRow(row as Record<string, unknown>)) }, null, 2);
      contentType = 'application/json; charset=utf-8';
      filename = `snapproof-${reportId}.json`;
    } else {
      const lines = [
        ['field', 'value'].map(csvCell).join(','),
        ['report_id', reportId].map(csvCell).join(','),
        ['case_id', report.case_id].map(csvCell).join(','),
        ['title', report.title].map(csvCell).join(','),
        ['content_hash', report.content_hash].map(csvCell).join(','),
        ['custody_head_hash', provenance.custodyHeadHash].map(csvCell).join(','),
        ['custody_event_count', provenance.custodyEventCount].map(csvCell).join(','),
        ['generated_at', provenance.generatedAt].map(csvCell).join(','),
      ];
      content = `${lines.join('\r\n')}\r\n`;
      contentType = 'text/csv; charset=utf-8';
      filename = `snapproof-${reportId}.csv`;
    }
    const exportHash = sha256Json({ format, content });
    await db.transaction(async tx => {
      await tx.execute(sql`
        INSERT INTO snapproof_exports(tenant_id,case_id,report_id,created_by_user_id,format,export_hash,provenance)
        VALUES (${tenantId},${report.case_id},${reportId},${user.id},${format},${exportHash},${JSON.stringify(provenance)}::jsonb)
      `);
      await appendCustody({
        tenantId, caseId: String(report.case_id), actorUserId: user.id, eventType: 'export_generated',
        payload: { reportId, format, exportHash, reportContentHash: report.content_hash },
      }, tx);
    });
    reply.type(contentType).header('Content-Disposition', `attachment; filename="${filename}"`)
      .header('Cache-Control', 'private, no-store')
      .header('X-SnapProof-Export-SHA256', exportHash);
    return reply.send(content);
  });

  app.post(`${base}/migration/dry-run`, { preHandler: adminGuards, bodyLimit: 10_000_000 }, async (request, reply) => {
    try {
      return buildSnapProofMigrationPlan(request.body);
    } catch (error) {
      if (validation(reply, error)) return;
      throw error;
    }
  });
}
