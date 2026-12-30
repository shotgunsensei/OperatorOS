import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sql } from 'drizzle-orm';
import { db } from '../db.js';
import { getAiProvider } from '../lib/ai-provider.js';
import {
  requireSuperAdmin,
  requireTenantAdmin,
  requireTenantModuleAccess,
  requireTenantModuleWriteAccess,
} from '../lib/tenant-auth.js';
import { appendActivityEvent, recordUsageEvent } from '../lib/shared-usage-activity.js';
import { resolveStudyForgeAccess, consumeStudyForgeUsage } from '../lib/studyforge-access.js';
import {
  calendarDayInTimeZone,
  countdownDays,
  resolveStudyForgeCompleteGeneration,
  type GenerationMode,
  type StudyForgeCompleteMaterial,
} from '../lib/studyforge-phase33.js';
import { sha256 } from '../lib/studyforge.js';

const MODULE_SLUG = 'studyforge-ai';
const base = '/v1/modules/studyforge-ai';
const readGuards = [requireTenantModuleAccess(MODULE_SLUG)];
const writeGuards = [...readGuards, requireTenantModuleWriteAccess];
const adminGuards = [...writeGuards, requireTenantAdmin];
type Row = Record<string, any>;
type Executor = Pick<typeof db, 'execute'>;

class InputError extends Error {
  readonly code: string;
  readonly statusCode: number;
  constructor(message: string, code = 'STUDYFORGE_INPUT_INVALID', statusCode = 400) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

const tenant = (request: FastifyRequest) => String((request as any).tenantContext.tenantId);
const actor = (request: FastifyRequest) => String((request as any).user.id);
const params = (request: FastifyRequest) => request.params as Row;
const identifier = (request: FastifyRequest, key = 'id') => {
  const value = String(params(request)[key] ?? '');
  if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(value)) throw new InputError(`${key} is invalid`);
  return value;
};
const camelKey = (value: string) => value.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
const camel = (row: unknown) => Object.fromEntries(Object.entries(row as Row)
  .filter(([key]) => !['tenant_id', 'user_id', 'created_by_user_id', 'deleted_at'].includes(key))
  .map(([key, value]) => [camelKey(key), value]));

function body(request: FastifyRequest): Row {
  if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body)) {
    throw new InputError('A JSON object is required');
  }
  const value = request.body as Row;
  for (const field of ['tenantId', 'tenant_id', 'userId', 'user_id', 'plan', 'entitlement', 'role']) {
    if (field in value) throw new InputError(`${field} is resolved from the trusted OperatorOS session`);
  }
  return value;
}

function text(value: unknown, field: string, min = 1, max = 5000, optional = false): string | null {
  if (value === undefined || value === null || value === '') {
    if (optional) return null;
    throw new InputError(`${field} is required`);
  }
  if (typeof value !== 'string') throw new InputError(`${field} must be text`);
  const result = value.trim();
  if (result.length < min || result.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(result)) {
    throw new InputError(`${field} must be ${min}-${max} valid characters`);
  }
  return result;
}

function optionalId(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  const result = text(value, field, 36, 36)!;
  if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(result)) throw new InputError(`${field} is invalid`);
  return result;
}

function integer(value: unknown, field: string, min: number, max: number, fallback?: number): number {
  if (value === undefined && fallback !== undefined) return fallback;
  if (!Number.isSafeInteger(value) || Number(value) < min || Number(value) > max) {
    throw new InputError(`${field} must be an integer from ${min} to ${max}`);
  }
  return Number(value);
}

function date(value: unknown, field: string, optional = false): string | null {
  if (value === undefined || value === null || value === '') {
    if (optional) return null;
    throw new InputError(`${field} is required`);
  }
  const result = text(value, field, 10, 10)!;
  const parsed = new Date(`${result}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== result) {
    throw new InputError(`${field} must be a valid YYYY-MM-DD date`);
  }
  return result;
}

function idempotency(value: unknown): string {
  const result = text(value, 'idempotencyKey', 8, 160)!;
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,159}$/.test(result)) throw new InputError('idempotencyKey has invalid characters');
  return result;
}

type QuizAnswer = { questionId: string; selectedIndex: number };

// Bind retries to submitted intent, not question order or a later quiz revision.
// Project only graded fields so existing rows with extra answer properties remain usable.
function normalizeQuizAnswers(value: unknown): QuizAnswer[] {
  if (!Array.isArray(value) || !value.length || value.length > 100) throw new InputError('answers must contain 1-100 items');
  const seen = new Set<string>();
  return value.map((answer: unknown) => {
    if (!answer || typeof answer !== 'object' || Array.isArray(answer)) throw new InputError('Each answer must be an object');
    const { questionId, selectedIndex } = answer as Row;
    if (typeof questionId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(questionId)) throw new InputError('questionId is invalid');
    if (seen.has(questionId)) throw new InputError('Every quiz question must be answered exactly once');
    seen.add(questionId);
    return { questionId, selectedIndex: integer(selectedIndex, 'selectedIndex', 0, 5) };
  }).sort((left, right) => left.questionId < right.questionId ? -1 : left.questionId > right.questionId ? 1 : 0);
}

function quizReplayMatches(row: Row, quizId: string, answers: QuizAnswer[]): boolean {
  if (row.quiz_id !== quizId) return false;
  try {
    return JSON.stringify(normalizeQuizAnswers(row.answers)) === JSON.stringify(answers);
  } catch (error) {
    // Old malformed bindings cannot safely authorize a replay; never rewrite them.
    if (error instanceof InputError) return false;
    throw error;
  }
}

function idempotencyConflict(): InputError {
  return new InputError('Idempotency key was already used for a different request', 'STUDYFORGE_IDEMPOTENCY_CONFLICT', 409);
}

function failure(reply: FastifyReply, error: unknown) {
  const value = error as any;
  if (value?.code === 'AI_PROVIDER_DISABLED') {
    return reply.code(503).send({ error: 'AI generation is unavailable until the shared provider is configured', code: value.code });
  }
  if (value?.statusCode && value.statusCode >= 400 && value.statusCode < 500) {
    return reply.code(value.statusCode).send({ error: value.message, code: value.code ?? 'STUDYFORGE_REQUEST_FAILED' });
  }
  if (value instanceof InputError) return reply.code(value.statusCode).send({ error: value.message, code: value.code });
  throw error;
}

async function moduleId(executor: Executor = db): Promise<string> {
  const result = await executor.execute(sql`SELECT id FROM modules WHERE slug=${MODULE_SLUG} LIMIT 1`);
  if (!result.rows[0]) throw Object.assign(new Error('StudyForge module registry is unavailable'), { code: 'STUDYFORGE_MODULE_UNAVAILABLE' });
  return String((result.rows[0] as Row).id);
}

function createInput(value: Row) {
  const allowed = new Set(['title', 'course', 'subjectId', 'folderId', 'notes', 'difficulty', 'examDate', 'generationMode', 'idempotencyKey', 'sourceSetId']);
  const unknown = Object.keys(value).find((key) => !allowed.has(key));
  if (unknown) throw new InputError(`Unknown field: ${unknown}`);
  const difficulty = String(value.difficulty ?? 'medium');
  if (!['easy', 'medium', 'hard'].includes(difficulty)) throw new InputError('difficulty is invalid');
  const generationMode = String(value.generationMode ?? 'auto');
  if (!['auto', 'ai', 'deterministic'].includes(generationMode)) throw new InputError('generationMode is invalid');
  return {
    title: text(value.title, 'title', 1, 200)!,
    course: text(value.course, 'course', 1, 160, true),
    subjectId: optionalId(value.subjectId, 'subjectId'),
    folderId: optionalId(value.folderId, 'folderId'),
    notes: text(value.notes, 'notes', 8, 100_000)!,
    difficulty: difficulty as 'easy' | 'medium' | 'hard',
    examDate: date(value.examDate, 'examDate', true),
    generationMode: generationMode as GenerationMode,
    idempotencyKey: idempotency(value.idempotencyKey),
    sourceSetId: optionalId(value.sourceSetId, 'sourceSetId'),
  };
}

async function loadStudySet(tenantId: string, userId: string, id: string, executor: Executor = db, lock = false): Promise<Row> {
  const result = await executor.execute(sql`
    SELECT * FROM studyforge_study_sets
    WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${id} AND deleted_at IS NULL LIMIT 1
    ${lock ? sql`FOR SHARE` : sql``}
  `);
  if (!result.rows[0]) throw new InputError('Study set not found', 'STUDYFORGE_SET_NOT_FOUND', 404);
  return result.rows[0] as Row;
}

async function loadCompleteSet(tenantId: string, userId: string, id: string): Promise<Row> {
  const set = await loadStudySet(tenantId, userId, id);
  const [cards, questions, shortAnswers, planSessions, attempts, progress] = await Promise.all([
    db.execute(sql`SELECT * FROM studyforge_cards WHERE tenant_id=${tenantId} AND deck_id=${set.deck_id} AND deleted_at IS NULL ORDER BY position`),
    db.execute(sql`SELECT id,tenant_id,quiz_id,position,question,choices,explanation,source_excerpt,version,created_at,updated_at FROM studyforge_questions WHERE tenant_id=${tenantId} AND quiz_id=${set.quiz_id} AND deleted_at IS NULL ORDER BY position`),
    db.execute(sql`SELECT * FROM studyforge_short_answers WHERE tenant_id=${tenantId} AND study_set_id=${id} AND deleted_at IS NULL ORDER BY position`),
    db.execute(sql`SELECT * FROM studyforge_plan_sessions WHERE tenant_id=${tenantId} AND plan_id=${set.plan_id} ORDER BY position`),
    db.execute(sql`SELECT id,quiz_id,correct_count,total_count,score_percent,review_json,completed_at FROM studyforge_quiz_attempts WHERE tenant_id=${tenantId} AND user_id=${userId} AND quiz_id=${set.quiz_id} ORDER BY completed_at DESC LIMIT 100`),
    db.execute(sql`SELECT progress.* FROM studyforge_card_progress progress JOIN studyforge_cards card ON card.tenant_id=progress.tenant_id AND card.id=progress.card_id WHERE progress.tenant_id=${tenantId} AND progress.user_id=${userId} AND card.deck_id=${set.deck_id}`),
  ]);
  return {
    ...camel(set),
    cards: cards.rows.map(camel),
    questions: questions.rows.map(camel),
    shortAnswers: shortAnswers.rows.map(camel),
    studyPlan: planSessions.rows.map(camel),
    attempts: attempts.rows.map(camel),
    progress: progress.rows.map(camel),
  };
}

async function reserveCompleteGenerationCapacity(args: {
  tenantId: string;
  userId: string;
  idempotencyKey: string;
  access: Awaited<ReturnType<typeof resolveStudyForgeAccess>>;
}): Promise<Row | null> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${args.tenantId}:${args.userId}:active-sets`},0))`);
    await tx.execute(sql`
      WITH expired AS (
        DELETE FROM studyforge_generation_reservations
        WHERE tenant_id=${args.tenantId} AND user_id=${args.userId} AND expires_at<NOW()
        RETURNING period_start
      ), released AS (
        SELECT period_start,count(*)::int AS count FROM expired GROUP BY period_start
      )
      UPDATE studyforge_usage_counters counter
      SET generation_count=GREATEST(counter.generation_count-released.count,0),updated_at=NOW()
      FROM released
      WHERE counter.tenant_id=${args.tenantId} AND counter.user_id=${args.userId}
        AND counter.period_start=released.period_start
    `);
    const existing = await tx.execute(sql`
      SELECT 1 FROM studyforge_generation_reservations
      WHERE tenant_id=${args.tenantId} AND user_id=${args.userId}
        AND idempotency_key=${args.idempotencyKey} AND expires_at>=NOW()
    `);
    if (existing.rows[0]) {
      throw new InputError('Study set generation is already processing', 'STUDYFORGE_GENERATION_IN_PROGRESS', 409);
    }
    const replay = await tx.execute(sql`
      SELECT * FROM studyforge_study_sets
      WHERE tenant_id=${args.tenantId} AND user_id=${args.userId}
        AND idempotency_key=${args.idempotencyKey}
      LIMIT 1
    `);
    if (replay.rows[0]) return replay.rows[0] as Row;
    if (args.access.limits.activeSets !== null) {
      const capacity = await tx.execute(sql`
        SELECT
          (SELECT count(*) FROM studyforge_study_sets
            WHERE tenant_id=${args.tenantId} AND user_id=${args.userId}
              AND deleted_at IS NULL AND status='active')::int
          +
          (SELECT count(*) FROM studyforge_generation_reservations
            WHERE tenant_id=${args.tenantId} AND user_id=${args.userId}
              AND reserves_active_set=TRUE AND expires_at>=NOW())::int AS count
      `);
      if (Number((capacity.rows[0] as Row).count) >= args.access.limits.activeSets) {
        throw new InputError('Active study set limit reached for this OperatorOS entitlement', 'STUDYFORGE_SET_LIMIT_REACHED', 402);
      }
    }
    await consumeStudyForgeUsage({
      tenantId: args.tenantId,
      userId: args.userId,
      kind: 'generation',
      limit: args.access.limits.generationsPerMonth,
      executor: tx,
    });
    await tx.execute(sql`
      INSERT INTO studyforge_generation_reservations(
        tenant_id,user_id,idempotency_key,period_start,reserves_active_set,expires_at
      ) VALUES (
        ${args.tenantId},${args.userId},${args.idempotencyKey},
        date_trunc('month',CURRENT_DATE)::date,TRUE,NOW()+INTERVAL '30 minutes'
      )
    `);
    return null;
  });
}

async function releaseCompleteGenerationCapacity(tenantId: string, userId: string, idempotencyKey: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${tenantId}:${userId}:active-sets`},0))`);
    await tx.execute(sql`
      WITH released AS (
        DELETE FROM studyforge_generation_reservations
        WHERE tenant_id=${tenantId} AND user_id=${userId} AND idempotency_key=${idempotencyKey}
        RETURNING period_start
      )
      UPDATE studyforge_usage_counters counter
      SET generation_count=GREATEST(counter.generation_count-1,0),updated_at=NOW()
      FROM released
      WHERE counter.tenant_id=${tenantId} AND counter.user_id=${userId}
        AND counter.period_start=released.period_start
    `);
  });
}

async function persistCompleteSet(args: {
  request: FastifyRequest;
  input: ReturnType<typeof createInput>;
  material: StudyForgeCompleteMaterial;
  provenance: Awaited<ReturnType<typeof resolveStudyForgeCompleteGeneration>>['provenance'];
  access: Awaited<ReturnType<typeof resolveStudyForgeAccess>>;
}) {
  const tenantId = tenant(args.request);
  const userId = actor(args.request);
  const modId = await moduleId();
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${tenantId}:${userId}:${args.input.idempotencyKey}`},0))`);
    const replay = await tx.execute(sql`SELECT * FROM studyforge_study_sets WHERE tenant_id=${tenantId} AND user_id=${userId} AND idempotency_key=${args.input.idempotencyKey} LIMIT 1`);
    if (replay.rows[0]) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${tenantId}:${userId}:active-sets`},0))`);
      await tx.execute(sql`
        WITH released AS (
          DELETE FROM studyforge_generation_reservations
          WHERE tenant_id=${tenantId} AND user_id=${userId} AND idempotency_key=${args.input.idempotencyKey}
          RETURNING period_start
        )
        UPDATE studyforge_usage_counters counter
        SET generation_count=GREATEST(counter.generation_count-1,0),updated_at=NOW()
        FROM released
        WHERE counter.tenant_id=${tenantId} AND counter.user_id=${userId}
          AND counter.period_start=released.period_start
      `);
      return { row: replay.rows[0] as Row, replayed: true };
    }
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${tenantId}:${userId}:active-sets`},0))`);
    const reservation = await tx.execute(sql`
      SELECT 1 FROM studyforge_generation_reservations
      WHERE tenant_id=${tenantId} AND user_id=${userId}
        AND idempotency_key=${args.input.idempotencyKey} AND expires_at>=NOW()
      FOR UPDATE
    `);
    if (!reservation.rows[0]) {
      throw new InputError('Study set generation capacity reservation expired', 'STUDYFORGE_GENERATION_RESERVATION_EXPIRED', 409);
    }
    if (args.input.folderId) {
      const folder = await tx.execute(sql`SELECT 1 FROM studyforge_folders WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${args.input.folderId} AND deleted_at IS NULL`);
      if (!folder.rows[0]) throw new InputError('Folder not found', 'STUDYFORGE_FOLDER_NOT_FOUND', 404);
    }
    let subjectId = args.input.subjectId;
    if (subjectId) {
      const subject = await tx.execute(sql`SELECT 1 FROM studyforge_subjects WHERE tenant_id=${tenantId} AND id=${subjectId} AND deleted_at IS NULL`);
      if (!subject.rows[0]) throw new InputError('Subject not found', 'STUDYFORGE_SUBJECT_NOT_FOUND', 404);
    } else {
      const subjectName = args.input.course ?? args.input.title;
      const existing = await tx.execute(sql`SELECT id FROM studyforge_subjects WHERE tenant_id=${tenantId} AND lower(name)=lower(${subjectName}) AND deleted_at IS NULL LIMIT 1`);
      if (existing.rows[0]) subjectId = String((existing.rows[0] as Row).id);
      else {
        const created = await tx.execute(sql`INSERT INTO studyforge_subjects(tenant_id,created_by_user_id,name) VALUES (${tenantId},${userId},${subjectName}) RETURNING id`);
        subjectId = String((created.rows[0] as Row).id);
      }
    }
    const source = await tx.execute(sql`
      INSERT INTO studyforge_sources(tenant_id,created_by_user_id,subject_id,title,source_type,body,content_sha256)
      VALUES (${tenantId},${userId},${subjectId},${`${args.input.title} notes`},'note',${args.input.notes},${sha256(args.input.notes)}) RETURNING *
    `);
    const sourceId = String((source.rows[0] as Row).id);
    const generation = await tx.execute(sql`
      INSERT INTO studyforge_generations(tenant_id,user_id,source_id,generation_type,idempotency_key,input_sha256,output_json,source_references,provider,model,provider_version,token_count,duration_ms)
      VALUES (${tenantId},${userId},${sourceId},'complete_set',${args.input.idempotencyKey},${sha256(JSON.stringify(args.input))},${JSON.stringify(args.material)}::jsonb,${JSON.stringify([{ sourceId, contentSha256: sha256(args.input.notes) }])}::jsonb,${args.provenance.provider},${args.provenance.model},${args.provenance.providerVersion},${args.provenance.tokenCount},${args.provenance.durationMs}) RETURNING id
    `);
    const generationId = String((generation.rows[0] as Row).id);
    const deck = await tx.execute(sql`INSERT INTO studyforge_decks(tenant_id,created_by_user_id,subject_id,source_id,generation_id,title,description,status) VALUES (${tenantId},${userId},${subjectId},${sourceId},${generationId},${`${args.input.title} flashcards`},${args.material.summary},'published') RETURNING id`);
    const deckId = String((deck.rows[0] as Row).id);
    for (const [position, card] of args.material.flashcards.slice(0, args.access.limits.flashcardsPerSet).entries()) {
      await tx.execute(sql`INSERT INTO studyforge_cards(tenant_id,deck_id,source_id,position,question,answer,source_excerpt) VALUES (${tenantId},${deckId},${sourceId},${position},${card.front},${card.back},${card.sourceExcerpt})`);
    }
    const quiz = await tx.execute(sql`INSERT INTO studyforge_quizzes(tenant_id,created_by_user_id,subject_id,source_id,generation_id,title,status) VALUES (${tenantId},${userId},${subjectId},${sourceId},${generationId},${`${args.input.title} quiz`},'published') RETURNING id`);
    const quizId = String((quiz.rows[0] as Row).id);
    for (const [position, question] of args.material.mcqs.entries()) {
      await tx.execute(sql`INSERT INTO studyforge_questions(tenant_id,quiz_id,source_id,position,question,choices,correct_index,explanation,source_excerpt) VALUES (${tenantId},${quizId},${sourceId},${position},${question.question},${JSON.stringify(question.choices)}::jsonb,${question.correctIndex},${question.explanation},${question.sourceExcerpt})`);
    }
    const plan = await tx.execute(sql`INSERT INTO studyforge_plans(tenant_id,created_by_user_id,subject_id,source_id,generation_id,title,target_date,status) VALUES (${tenantId},${userId},${subjectId},${sourceId},${generationId},${`${args.input.title} plan`},${args.input.examDate},'published') RETURNING id`);
    const planId = String((plan.rows[0] as Row).id);
    for (const [position, session] of args.material.studyPlan.entries()) {
      await tx.execute(sql`INSERT INTO studyforge_plan_sessions(tenant_id,plan_id,position,title,focus,scheduled_for,estimated_minutes) VALUES (${tenantId},${planId},${position},${`${session.topic}: day ${session.day}`},${session.focus},${session.date},${session.estimatedMinutes})`);
    }
    const created = await tx.execute(sql`
      INSERT INTO studyforge_study_sets(tenant_id,user_id,folder_id,subject_id,source_id,generation_id,deck_id,quiz_id,plan_id,title,course,difficulty,exam_date,summary,key_terms,review_sheet,quality_score,generation_provenance,idempotency_key,source_set_id)
      VALUES (${tenantId},${userId},${args.input.folderId},${subjectId},${sourceId},${generationId},${deckId},${quizId},${planId},${args.input.title},${args.input.course},${args.input.difficulty},${args.input.examDate},${args.material.summary},${JSON.stringify(args.material.keyTerms)}::jsonb,${JSON.stringify(args.material.reviewSheet)}::jsonb,${args.material.qualityScore},${JSON.stringify(args.provenance)}::jsonb,${args.input.idempotencyKey},${args.input.sourceSetId}) RETURNING *
    `);
    const set = created.rows[0] as Row;
    for (const [position, question] of args.material.shortAnswers.entries()) {
      await tx.execute(sql`INSERT INTO studyforge_short_answers(tenant_id,study_set_id,source_id,position,question,answer,topic,source_excerpt) VALUES (${tenantId},${set.id},${sourceId},${position},${question.question},${question.answer},${question.topic},${question.sourceExcerpt})`);
    }
    await recordUsageEvent({ tenantId, moduleId: modId, userId, operation: 'studyforge.complete_generation', units: 1, unitKind: 'generation', idempotencyKey: args.input.idempotencyKey, externalReference: String(set.id), metadata: { effectiveMode: args.provenance.effectiveMode, provider: args.provenance.provider, tokenCount: args.provenance.tokenCount } }, tx);
    await appendActivityEvent({ tenantId, moduleId: modId, actorUserId: userId, objectType: 'studyforge_study_set', objectId: String(set.id), eventType: 'studyforge.set.created', summary: `Created complete study set ${args.input.title}`, metadata: { generationMode: args.provenance.effectiveMode, qualityScore: args.material.qualityScore }, correlationId: args.request.id }, tx);
    await tx.execute(sql`DELETE FROM studyforge_generation_reservations WHERE tenant_id=${tenantId} AND user_id=${userId} AND idempotency_key=${args.input.idempotencyKey}`);
    return { row: set, replayed: false };
  });
}

async function createSet(request: FastifyRequest, input: ReturnType<typeof createInput>) {
  const tenantId = tenant(request);
  const userId = actor(request);
  const replay = await db.execute(sql`SELECT * FROM studyforge_study_sets WHERE tenant_id=${tenantId} AND user_id=${userId} AND idempotency_key=${input.idempotencyKey} LIMIT 1`);
  if (replay.rows[0]) return { row: replay.rows[0] as Row, replayed: true };
  const access = await resolveStudyForgeAccess(userId, tenantId);
  if (input.folderId) {
    const folder = await db.execute(sql`SELECT 1 FROM studyforge_folders WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${input.folderId} AND deleted_at IS NULL`);
    if (!folder.rows[0]) throw new InputError('Folder not found', 'STUDYFORGE_FOLDER_NOT_FOUND', 404);
  }
  if (input.subjectId) {
    const subject = await db.execute(sql`SELECT 1 FROM studyforge_subjects WHERE tenant_id=${tenantId} AND id=${input.subjectId} AND deleted_at IS NULL`);
    if (!subject.rows[0]) throw new InputError('Subject not found', 'STUDYFORGE_SUBJECT_NOT_FOUND', 404);
  }
  const capacityReplay = await reserveCompleteGenerationCapacity({ tenantId, userId, idempotencyKey: input.idempotencyKey, access });
  if (capacityReplay) return { row: capacityReplay, replayed: true };
  const maxFlashcards = access.limits.flashcardsPerSet;
  const anchorDate = new Date().toISOString().slice(0, 10);
  try {
    const generated = await resolveStudyForgeCompleteGeneration({
      input: { notes: input.notes, title: input.title, subject: input.course ?? input.title, difficulty: input.difficulty, examDate: input.examDate, maxFlashcards, anchorDate },
      mode: input.generationMode,
      provider: getAiProvider(),
    });
    return await persistCompleteSet({ request, input, material: generated.material, provenance: generated.provenance, access });
  } catch (error) {
    await releaseCompleteGenerationCapacity(tenantId, userId, input.idempotencyKey).catch(() => undefined);
    throw error;
  }
}

function calculateStreak(rows: unknown[], today: string) {
  const days = new Set(rows.map((row) => String((row as Row).activity_date).slice(0, 10)));
  let current = 0;
  const cursor = new Date(`${today}T00:00:00.000Z`);
  while (days.has(cursor.toISOString().slice(0, 10))) {
    current += 1;
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  const ordered = [...days].sort();
  let longest = 0;
  let running = 0;
  let previous = '';
  for (const day of ordered) {
    const expected = previous ? new Date(`${previous}T00:00:00.000Z`) : null;
    if (expected) expected.setUTCDate(expected.getUTCDate() + 1);
    running = expected?.toISOString().slice(0, 10) === day ? running + 1 : 1;
    longest = Math.max(longest, running);
    previous = day;
  }
  return { current, longest };
}

async function preference(tenantId: string, userId: string, executor: Executor = db) {
  const result = await executor.execute(sql`SELECT * FROM studyforge_preferences WHERE tenant_id=${tenantId} AND user_id=${userId} LIMIT 1`);
  return (result.rows[0] as Row | undefined) ?? { time_zone: 'UTC', onboarding_complete: false, default_difficulty: 'medium', daily_goal_minutes: 30, version: 0 };
}

async function recordDaily(args: { tenantId: string; userId: string; executor: Executor; studySeconds?: number; cardsReviewed?: number; quizAttempts?: number; sessionsCompleted?: number }) {
  const settings = await preference(args.tenantId, args.userId, args.executor);
  const day = calendarDayInTimeZone(new Date(), String(settings.time_zone));
  await args.executor.execute(sql`
    INSERT INTO studyforge_daily_activity(tenant_id,user_id,activity_date,study_seconds,cards_reviewed,quiz_attempts,sessions_completed)
    VALUES (${args.tenantId},${args.userId},${day},${args.studySeconds ?? 0},${args.cardsReviewed ?? 0},${args.quizAttempts ?? 0},${args.sessionsCompleted ?? 0})
    ON CONFLICT (tenant_id,user_id,activity_date) DO UPDATE SET
      study_seconds=studyforge_daily_activity.study_seconds+EXCLUDED.study_seconds,
      cards_reviewed=studyforge_daily_activity.cards_reviewed+EXCLUDED.cards_reviewed,
      quiz_attempts=studyforge_daily_activity.quiz_attempts+EXCLUDED.quiz_attempts,
      sessions_completed=studyforge_daily_activity.sessions_completed+EXCLUDED.sessions_completed,
      updated_at=NOW()
  `);
}

function countdownView(row:unknown,now=new Date()){
  const r=row as Row;
  const examDay=String(r.exam_date).slice(0,10),today=calendarDayInTimeZone(now,String(r.time_zone));
  return {...camel(r),daysRemaining:countdownDays(examDay,today),examDayState:examDay<today?'past':examDay===today?'today':'upcoming'};
}

async function completeWorkspacePayload(request: FastifyRequest) {
  const tenantId = tenant(request), userId = actor(request);
  const settings = await preference(tenantId, userId);
  const today = calendarDayInTimeZone(new Date(), String(settings.time_zone));
  const [sets, folders, countdowns, activity, usage, attempts] = await Promise.all([
    db.execute(sql`SELECT id,title,course,folder_id,difficulty,exam_date,summary,quality_score,generation_provenance,status,version,created_at,updated_at FROM studyforge_study_sets WHERE tenant_id=${tenantId} AND user_id=${userId} AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 200`),
    db.execute(sql`SELECT * FROM studyforge_folders WHERE tenant_id=${tenantId} AND user_id=${userId} AND deleted_at IS NULL ORDER BY name`),
    db.execute(sql`SELECT * FROM studyforge_exam_countdowns WHERE tenant_id=${tenantId} AND user_id=${userId} AND deleted_at IS NULL ORDER BY exam_date LIMIT 100`),
    db.execute(sql`SELECT * FROM studyforge_daily_activity WHERE tenant_id=${tenantId} AND user_id=${userId} AND activity_date >= CURRENT_DATE-INTERVAL '365 days' ORDER BY activity_date`),
    db.execute(sql`SELECT * FROM studyforge_usage_counters WHERE tenant_id=${tenantId} AND user_id=${userId} AND period_start=date_trunc('month',CURRENT_DATE)::date`),
    db.execute(sql`SELECT score_percent,completed_at FROM studyforge_quiz_attempts WHERE tenant_id=${tenantId} AND user_id=${userId} ORDER BY completed_at DESC LIMIT 100`),
  ]);
  const access = await resolveStudyForgeAccess(userId, tenantId);
  const streak = calculateStreak(activity.rows, today);
  return {
    preferences: camel(settings), plan: access, usage: camel(usage.rows[0] ?? { generation_count: 0, quiz_attempt_count: 0 }),
    metrics: {
      activeSets: sets.rows.filter((row) => (row as Row).status === 'active').length,
      totalStudyMinutes: Math.round(activity.rows.reduce((total, row) => total + Number((row as Row).study_seconds), 0) / 60),
      cardsReviewed: activity.rows.reduce((total, row) => total + Number((row as Row).cards_reviewed), 0),
      averageQuizScore: attempts.rows.length ? Math.round(attempts.rows.reduce((total, row) => total + Number((row as Row).score_percent), 0) / attempts.rows.length) : null,
      currentStreak: streak.current, longestStreak: streak.longest,
    },
    folders: folders.rows.map(camel), sets: sets.rows.map(camel),
    countdowns: countdowns.rows.map(row=>countdownView(row)),
    activity: activity.rows.map(camel), quizTrend: attempts.rows.map(camel),
  };
}

export async function registerStudyForgePhase33Routes(app: FastifyInstance): Promise<void> {
  app.get(`${base}/complete-workspace`, { preHandler: readGuards }, completeWorkspacePayload);
  app.get(`${base}/dashboard`, { preHandler: readGuards }, completeWorkspacePayload);

  app.put(`${base}/preferences`, { preHandler: writeGuards }, async (request, reply) => {
    try {
      const input = body(request);
      const timeZone = text(input.timeZone ?? 'UTC', 'timeZone', 1, 100)!;
      calendarDayInTimeZone(new Date(), timeZone);
      const difficulty = String(input.defaultDifficulty ?? 'medium');
      if (!['easy', 'medium', 'hard'].includes(difficulty)) throw new InputError('defaultDifficulty is invalid');
      const complete = input.onboardingComplete === undefined ? true : Boolean(input.onboardingComplete);
      const result = await db.execute(sql`
        INSERT INTO studyforge_preferences(tenant_id,user_id,time_zone,onboarding_complete,default_difficulty,daily_goal_minutes)
        VALUES (${tenant(request)},${actor(request)},${timeZone},${complete},${difficulty},${integer(input.dailyGoalMinutes, 'dailyGoalMinutes', 5, 480, 30)})
        ON CONFLICT (tenant_id,user_id) DO UPDATE SET time_zone=EXCLUDED.time_zone,onboarding_complete=EXCLUDED.onboarding_complete,default_difficulty=EXCLUDED.default_difficulty,daily_goal_minutes=EXCLUDED.daily_goal_minutes,version=studyforge_preferences.version+1,updated_at=NOW()
        RETURNING *
      `);
      return camel(result.rows[0]);
    } catch (error) { return failure(reply, error); }
  });

  app.get(`${base}/templates`, { preHandler: readGuards }, async () => ({ templates: [
    { id: 'exam-review', name: 'Exam review', difficulty: 'medium', description: 'Balanced flashcards, questions, review sheet, and seven-day plan.' },
    { id: 'rapid-recall', name: 'Rapid recall', difficulty: 'easy', description: 'Concise recall practice for a short source.' },
    { id: 'deep-mastery', name: 'Deep mastery', difficulty: 'hard', description: 'Longer sessions and high-density question practice.' },
  ] }));

  app.get(`${base}/folders`, { preHandler: readGuards }, async (request) => {
    const result = await db.execute(sql`SELECT * FROM studyforge_folders WHERE tenant_id=${tenant(request)} AND user_id=${actor(request)} AND deleted_at IS NULL ORDER BY name`);
    return { folders: result.rows.map(camel) };
  });

  app.post(`${base}/folders`, { preHandler: writeGuards }, async (request, reply) => {
    try {
      const input = body(request);
      const result = await db.execute(sql`INSERT INTO studyforge_folders(tenant_id,user_id,name,color) VALUES (${tenant(request)},${actor(request)},${text(input.name, 'name', 1, 160)},${text(input.color ?? '#7c3aed', 'color', 7, 7)}) RETURNING *`);
      return reply.code(201).send(camel(result.rows[0]));
    } catch (error) { return failure(reply, error); }
  });

  app.get(`${base}/folders/:id`, { preHandler: readGuards }, async (request,reply) => {
    reply.header('Cache-Control','no-store');
    try {
      const result=await db.execute(sql`SELECT * FROM studyforge_folders WHERE tenant_id=${tenant(request)} AND user_id=${actor(request)} AND id=${identifier(request)} AND deleted_at IS NULL`);
      if(!result.rows[0])throw new InputError('Folder not found','STUDYFORGE_FOLDER_NOT_FOUND',404);
      return camel(result.rows[0]);
    }catch(error){return failure(reply,error);}
  });

  app.patch(`${base}/folders/:id`, { preHandler: writeGuards }, async (request, reply) => {
    reply.header('Cache-Control','no-store');
    try {
      const input=body(request),tenantId=tenant(request),userId=actor(request),id=identifier(request);
      if(Object.keys(input).some(key=>!['name','color','expectedVersion'].includes(key)))throw new InputError('Only folder name and color may be revised');
      const name=text(input.name,'name',1,160,true),color=text(input.color,'color',7,7,true);
      if(color!==null&&!/^#[0-9a-f]{6}$/i.test(color))throw new InputError('Folder color must be six-digit hexadecimal');
      if(name===null&&color===null)throw new InputError('A folder revision is required');
      const expectedVersion=integer(input.expectedVersion,'expectedVersion',1,2_147_483_646);
      const result=await db.transaction(async tx=>{
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${tenantId}:${userId}:active-sets`},0))`);
        return tx.execute(sql`UPDATE studyforge_folders SET name=COALESCE(${name},name),color=COALESCE(${color},color),version=version+1,updated_at=NOW()
          WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${id} AND deleted_at IS NULL AND version=${expectedVersion}
          AND (name IS DISTINCT FROM COALESCE(${name},name) OR color IS DISTINCT FROM COALESCE(${color},color)) RETURNING *`);
      });
      if(!result.rows[0])throw new InputError('Folder changed, was not found, or is unchanged','STUDYFORGE_FOLDER_CONFLICT',409);
      return camel(result.rows[0]);
    } catch (error) { return failure(reply,error); }
  });

  // Exact empty-folder retirement preserves every saved study set and history.
  app.post(`${base}/folders/:id/empty-retirement`, {preHandler:writeGuards},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    try{
      const input=body(request),tenantId=tenant(request),userId=actor(request),id=identifier(request);
      if(input.confirmEmptyRetirement!==true||Object.keys(input).some(key=>!['expectedVersion','confirmEmptyRetirement'].includes(key)))throw new InputError('Explicit empty-folder retirement confirmation is required');
      const expected=integer(input.expectedVersion,'expectedVersion',1,2_147_483_646);
      const saved=await db.transaction(async tx=>{
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${tenantId}:${userId}:active-sets`},0))`);
        const result=await tx.execute(sql`UPDATE studyforge_folders f SET deleted_at=NOW(),updated_at=NOW(),version=version+1
          WHERE f.tenant_id=${tenantId} AND f.user_id=${userId} AND f.id=${id} AND f.deleted_at IS NULL AND f.version=${expected}
          AND NOT EXISTS(SELECT 1 FROM studyforge_study_sets s WHERE s.tenant_id=f.tenant_id AND s.user_id=f.user_id AND s.folder_id=f.id)
          RETURNING id,version,name,color`);
        return result.rows[0];
      });
      if(!saved)throw new InputError('Folder contains saved sets, changed, or cannot be retired','STUDYFORGE_FOLDER_CONFLICT',409);
      return {...camel(saved),retiredEmpty:true};
    }catch(error){return failure(reply,error);}
  });
  app.get(`${base}/folders/:id/empty-retirement`,{preHandler:readGuards},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    try {
      const result=await db.execute(sql`SELECT f.id,f.version,f.name,f.color FROM studyforge_folders f
        WHERE f.tenant_id=${tenant(request)} AND f.user_id=${actor(request)} AND f.id=${identifier(request)} AND f.deleted_at IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM studyforge_study_sets s WHERE s.tenant_id=f.tenant_id AND s.user_id=f.user_id AND s.folder_id=f.id)`);
      if(!result.rows[0])throw new InputError('No empty retired folder found','STUDYFORGE_FOLDER_NOT_FOUND',404);
      return {...camel(result.rows[0]),retiredEmpty:true};
    }catch(error){return failure(reply,error);}
  });

  app.delete(`${base}/folders/:id`, { preHandler: writeGuards }, async (request, reply) => {
    const tenantId = tenant(request), userId = actor(request), id = identifier(request);
    const removed = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${tenantId}:${userId}:active-sets`},0))`);
      await tx.execute(sql`UPDATE studyforge_study_sets SET folder_id=NULL,version=version+1,updated_at=NOW() WHERE tenant_id=${tenantId} AND user_id=${userId} AND folder_id=${id}`);
      return tx.execute(sql`UPDATE studyforge_folders SET deleted_at=NOW(),updated_at=NOW() WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${id} AND deleted_at IS NULL RETURNING id`);
    });
    if (!removed.rows[0]) return reply.code(404).send({ error: 'Folder not found', code: 'STUDYFORGE_FOLDER_NOT_FOUND' });
    return reply.code(204).send();
  });

  app.get(`${base}/study-sets`, { preHandler: readGuards }, async (request) => {
    const query = (request.query ?? {}) as Row;
    const status = query.status === 'archived' ? 'archived' : query.status === 'all' ? null : 'active';
    const folderId = optionalId(query.folderId, 'folderId');
    const search = typeof query.search === 'string' && query.search.trim() ? `%${query.search.trim().slice(0, 160)}%` : null;
    const result = await db.execute(sql`SELECT id,title,course,folder_id,difficulty,exam_date,summary,quality_score,generation_provenance,status,version,created_at,updated_at FROM studyforge_study_sets WHERE tenant_id=${tenant(request)} AND user_id=${actor(request)} AND deleted_at IS NULL AND (${status}::text IS NULL OR status=${status}) AND (${folderId}::text IS NULL OR folder_id=${folderId}) AND (${search}::text IS NULL OR title ILIKE ${search} OR course ILIKE ${search}) ORDER BY updated_at DESC LIMIT 200`);
    return { sets: result.rows.map(camel) };
  });

  // Reorganizing personal material does not generate content, alter learning history or share a set.
  async function organizeStudySets(request:FastifyRequest,reply:FastifyReply,verify:boolean){
    reply.header('Cache-Control','no-store');
    try{
      const tenantId=tenant(request),userId=actor(request),input=body(request);
      if(Object.keys(input).some(k=>!['destinationFolderId','destinationVersion','entries'].includes(k))||
        !Object.hasOwn(input,'destinationFolderId')||!Object.hasOwn(input,'destinationVersion')||
        !Array.isArray(input.entries)||input.entries.length<1||input.entries.length>20)throw new InputError('Choose 1-20 exact study sets and a destination folder');
      const destinationFolderId=optionalId(input.destinationFolderId,'destinationFolderId');
      const destinationVersion=destinationFolderId?integer(input.destinationVersion,'destinationVersion',1,2147483647):null;
      if(!destinationFolderId&&input.destinationVersion!==null)throw new InputError('Unfiled destination must not have a version');
      const entries=(input.entries as unknown[]).map(raw=>{
        if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new InputError('Each selected set must be pinned');
        const e=raw as Row;
        if(Object.keys(e).some(k=>!['setId','expectedVersion','sourceFolderId'].includes(k))||!Object.hasOwn(e,'sourceFolderId'))throw new InputError('Each selected set must be pinned');
        const setId=optionalId(e.setId,'setId'),sourceFolderId=optionalId(e.sourceFolderId,'sourceFolderId');
        if(!setId||sourceFolderId===destinationFolderId)throw new InputError('Select a set outside the destination');
        return {setId,sourceFolderId,expectedVersion:integer(e.expectedVersion,'expectedVersion',1,2147483646)};
      });
      if(new Set(entries.map(e=>e.setId)).size!==entries.length)throw new InputError('Duplicate study sets');
      const conflict=()=>new InputError('Study set or folder changed; reopen the library','STUDYFORGE_ORGANIZE_CONFLICT',409);
      const result=await db.transaction(async tx=>{
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${tenantId}:${userId}:active-sets`},0))`);
        if(destinationFolderId){
          const folder=await tx.execute(sql`SELECT version FROM studyforge_folders WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${destinationFolderId} AND deleted_at IS NULL FOR SHARE`);
          if(!folder.rows[0]||Number(folder.rows[0].version)!==destinationVersion)throw conflict();
        }
        const records=new Map<string,Row>();
        for(const e of [...entries].sort((a,b)=>a.setId.localeCompare(b.setId))){
          const rows=await tx.execute(sql`SELECT id,folder_id,version FROM studyforge_study_sets WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${e.setId} AND deleted_at IS NULL FOR UPDATE`);
          const row=rows.rows[0] as Row|undefined;
          if(!row||Number(row.version)!==e.expectedVersion+(verify?1:0)||row.folder_id!==(verify?destinationFolderId:e.sourceFolderId))throw conflict();
          records.set(e.setId,row);
        }
        if(!verify)for(const e of entries){
          const updated=await tx.execute(sql`UPDATE studyforge_study_sets SET folder_id=${destinationFolderId},version=version+1,updated_at=NOW()
            WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${e.setId} AND version=${e.expectedVersion} AND deleted_at IS NULL RETURNING id,folder_id,version`);
          if(!updated.rows[0])throw conflict();
          records.set(e.setId,updated.rows[0] as Row);
        }
        return entries.map(e=>{const r=records.get(e.setId)!;return {setId:r.id,folderId:r.folder_id,version:Number(r.version)};});
      });
      return {destinationFolderId,destinationVersion,sets:result,verifiedCurrentPlacement:verify};
    }catch(error){return failure(reply,error);}
  }
  app.put(`${base}/study-sets/organize`,{preHandler:writeGuards},(request,reply)=>organizeStudySets(request,reply,false));
  app.post(`${base}/study-sets/organize/verify`,{preHandler:readGuards},(request,reply)=>organizeStudySets(request,reply,true));

  app.post(`${base}/study-sets`, { preHandler: writeGuards }, async (request, reply) => {
    try {
      const result = await createSet(request, createInput(body(request)));
      return reply.code(result.replayed ? 200 : 201).send({ set: camel(result.row), replayed: result.replayed });
    } catch (error) { return failure(reply, error); }
  });

  app.get(`${base}/study-sets/:id`, { preHandler: readGuards }, async (request, reply) => {
    try { return await loadCompleteSet(tenant(request), actor(request), identifier(request)); }
    catch (error) { return failure(reply, error); }
  });

  app.patch(`${base}/study-sets/:id`, { preHandler: writeGuards }, async (request, reply) => {
    try {
      const input = body(request);
      const folderId = input.folderId === undefined ? undefined : optionalId(input.folderId, 'folderId');
      const status = input.status === undefined ? undefined : String(input.status);
      if (status && !['active', 'archived'].includes(status)) throw new InputError('status is invalid');
      const difficulty = input.difficulty === undefined ? undefined : String(input.difficulty);
      if (difficulty && !['easy', 'medium', 'hard'].includes(difficulty)) throw new InputError('difficulty is invalid');
      const tenantId = tenant(request), userId = actor(request);
      const expectedVersion = integer(input.expectedVersion, 'expectedVersion', 1, 2_147_483_647);
      const access = status === 'active' ? await resolveStudyForgeAccess(userId, tenantId) : null;
      const result = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${tenantId}:${userId}:active-sets`},0))`);
        if(folderId){
          const folder=await tx.execute(sql`SELECT id FROM studyforge_folders WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${folderId} AND deleted_at IS NULL FOR SHARE`);
          if(!folder.rows[0])throw new InputError('Folder not found','STUDYFORGE_FOLDER_NOT_FOUND',404);
        }
        const current = await tx.execute(sql`
          SELECT status,version FROM studyforge_study_sets
          WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${identifier(request)}
            AND deleted_at IS NULL
          FOR UPDATE
        `);
        const currentRow = current.rows[0] as Row | undefined;
        if (!currentRow || Number(currentRow.version) !== expectedVersion) {
          throw new InputError('Study set changed or was not found', 'STUDYFORGE_SET_CONFLICT', 409);
        }
        if (status === 'active' && currentRow.status === 'archived' && access && access.limits.activeSets !== null) {
          const capacity = await tx.execute(sql`
            SELECT
              (SELECT count(*) FROM studyforge_study_sets
                WHERE tenant_id=${tenantId} AND user_id=${userId}
                  AND deleted_at IS NULL AND status='active')::int
              +
              (SELECT count(*) FROM studyforge_generation_reservations
                WHERE tenant_id=${tenantId} AND user_id=${userId}
                  AND reserves_active_set=TRUE AND expires_at>=NOW())::int AS count
          `);
          if (Number((capacity.rows[0] as Row).count) >= access.limits.activeSets) {
            throw new InputError('Active study set limit reached for this OperatorOS entitlement', 'STUDYFORGE_SET_LIMIT_REACHED', 402);
          }
        }
        return tx.execute(sql`UPDATE studyforge_study_sets SET title=COALESCE(${text(input.title, 'title', 1, 200, true)},title),course=CASE WHEN ${input.course === undefined} THEN course ELSE ${text(input.course, 'course', 1, 160, true)} END,folder_id=CASE WHEN ${input.folderId === undefined} THEN folder_id ELSE ${folderId ?? null} END,difficulty=COALESCE(${difficulty ?? null},difficulty),exam_date=CASE WHEN ${input.examDate === undefined} THEN exam_date ELSE ${date(input.examDate, 'examDate', true)} END,status=COALESCE(${status ?? null},status),archived_at=CASE WHEN ${status ?? null}='archived' THEN NOW() WHEN ${status ?? null}='active' THEN NULL ELSE archived_at END,version=version+1,updated_at=NOW() WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${identifier(request)} AND deleted_at IS NULL AND version=${expectedVersion} RETURNING *`);
      });
      if (!result.rows[0]) throw new InputError('Study set changed or was not found', 'STUDYFORGE_SET_CONFLICT', 409);
      return camel(result.rows[0]);
    } catch (error) { return failure(reply, error); }
  });

  app.delete(`${base}/study-sets/:id`, { preHandler: writeGuards }, async (request, reply) => {
    const tenantId = tenant(request), userId = actor(request), id = identifier(request);
    try {
      const set = await loadStudySet(tenantId, userId, id);
      await db.transaction(async (tx) => {
        await tx.execute(sql`UPDATE studyforge_short_answers SET deleted_at=NOW(),updated_at=NOW() WHERE tenant_id=${tenantId} AND study_set_id=${id}`);
        await tx.execute(sql`UPDATE studyforge_cards SET deleted_at=NOW(),updated_at=NOW() WHERE tenant_id=${tenantId} AND deck_id=${set.deck_id}`);
        await tx.execute(sql`UPDATE studyforge_questions SET deleted_at=NOW(),updated_at=NOW() WHERE tenant_id=${tenantId} AND quiz_id=${set.quiz_id}`);
        await tx.execute(sql`UPDATE studyforge_decks SET deleted_at=NOW(),updated_at=NOW() WHERE tenant_id=${tenantId} AND id=${set.deck_id}`);
        await tx.execute(sql`UPDATE studyforge_quizzes SET deleted_at=NOW(),updated_at=NOW() WHERE tenant_id=${tenantId} AND id=${set.quiz_id}`);
        await tx.execute(sql`UPDATE studyforge_plans SET deleted_at=NOW(),updated_at=NOW() WHERE tenant_id=${tenantId} AND id=${set.plan_id}`);
        await tx.execute(sql`UPDATE studyforge_sources SET deleted_at=NOW(),updated_at=NOW() WHERE tenant_id=${tenantId} AND id=${set.source_id}`);
        await tx.execute(sql`UPDATE studyforge_study_sets SET deleted_at=NOW(),updated_at=NOW() WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${id}`);
      });
      return reply.code(204).send();
    } catch (error) { return failure(reply, error); }
  });

  for (const action of ['duplicate', 'regenerate'] as const) {
    app.post(`${base}/study-sets/:id/${action}`, { preHandler: writeGuards }, async (request, reply) => {
      try {
        const original = await loadStudySet(tenant(request), actor(request), identifier(request));
        const source = await db.execute(sql`SELECT body FROM studyforge_sources WHERE tenant_id=${tenant(request)} AND id=${original.source_id} AND source_type='note' LIMIT 1`);
        if (!source.rows[0]) throw new InputError('The original note source is unavailable', 'STUDYFORGE_SOURCE_NOT_FOUND', 404);
        const inputBody = body(request);
        const result = await createSet(request, createInput({
          title: inputBody.title ?? `${original.title}${action === 'duplicate' ? ' copy' : ' regenerated'}`,
          course: original.course,
          subjectId: original.subject_id,
          folderId: original.folder_id,
          notes: (source.rows[0] as Row).body,
          difficulty: original.difficulty,
          examDate: original.exam_date ? String(original.exam_date).slice(0, 10) : null,
          generationMode: inputBody.generationMode ?? 'auto',
          idempotencyKey: inputBody.idempotencyKey,
          sourceSetId: original.id,
        }));
        if (action === 'regenerate' && !result.replayed) await db.execute(sql`UPDATE studyforge_study_sets SET status='archived',archived_at=NOW(),version=version+1,updated_at=NOW() WHERE tenant_id=${tenant(request)} AND user_id=${actor(request)} AND id=${original.id}`);
        return reply.code(result.replayed ? 200 : 201).send({ set: camel(result.row), replayed: result.replayed });
      } catch (error) { return failure(reply, error); }
    });
  }

  app.post(`${base}/study-sets/:id/quiz-attempts`, { preHandler: writeGuards }, async (request, reply) => {
    try {
      const tenantId = tenant(request), userId = actor(request), setId = identifier(request);
      const input = body(request), key = idempotency(input.idempotencyKey);
      const answers = normalizeQuizAnswers(input.answers);
      const access = await resolveStudyForgeAccess(userId, tenantId);
      const result = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${tenantId}:${userId}:quiz:${key}`},0))`);
        const set = await loadStudySet(tenantId, userId, setId, tx, true);
        const replay = await tx.execute(sql`SELECT * FROM studyforge_quiz_attempts WHERE tenant_id=${tenantId} AND user_id=${userId} AND idempotency_key=${key} LIMIT 1`);
        if (replay.rows[0]) {
          if (!quizReplayMatches(replay.rows[0] as Row, String(set.quiz_id), answers)) throw idempotencyConflict();
          return { row: replay.rows[0], replayed: true };
        }
        const questions = await tx.execute(sql`SELECT * FROM studyforge_questions WHERE tenant_id=${tenantId} AND quiz_id=${set.quiz_id} AND deleted_at IS NULL ORDER BY position`);
        if (answers.length !== questions.rows.length) throw new InputError('Every quiz question must be answered');
        const submitted = new Map(answers.map((answer) => [answer.questionId, answer.selectedIndex]));
        const review = questions.rows.map((value) => {
          const question = value as Row;
          if (!submitted.has(String(question.id))) throw new InputError('Every quiz question must be answered');
          const selectedIndex = submitted.get(String(question.id))!;
          if(!Array.isArray(question.choices)||selectedIndex>=question.choices.length)throw new InputError('An answer is outside the current question choices');
          return { questionId: question.id, selectedIndex, correctIndex: Number(question.correct_index), correct: selectedIndex === Number(question.correct_index), explanation: question.explanation, sourceExcerpt: question.source_excerpt };
        });
        await consumeStudyForgeUsage({ tenantId, userId, kind: 'quiz_attempt', limit: access.limits.quizAttemptsPerMonth, executor: tx });
        const correct = review.filter((item) => item.correct).length;
        const created = await tx.execute(sql`INSERT INTO studyforge_quiz_attempts(tenant_id,quiz_id,user_id,answers,correct_count,total_count,score_percent,idempotency_key,review_json) VALUES (${tenantId},${set.quiz_id},${userId},${JSON.stringify(input.answers)}::jsonb,${correct},${review.length},${Math.round(correct / review.length * 100)},${key},${JSON.stringify(review)}::jsonb) RETURNING *`);
        await recordDaily({ tenantId, userId, executor: tx, quizAttempts: 1, sessionsCompleted: 1 });
        const attemptId = String((created.rows[0] as Row).id);
        // Shared usage keys are tenant/module scoped, while request keys are
        // tenant/user scoped. Bind the event to the server-created attempt.
        await recordUsageEvent({ tenantId, moduleId: await moduleId(tx), userId, operation: 'studyforge.quiz_attempt', units: 1, unitKind: 'attempt', idempotencyKey: `studyforge.quiz_attempt:${attemptId}`, externalReference: attemptId }, tx);
        return { row: created.rows[0], replayed: false };
      });
      return reply.code(result.replayed ? 200 : 201).send({ attempt: camel(result.row), replayed: result.replayed });
    } catch (error) { return failure(reply, error); }
  });

  type RecordedQuizAnswer={questionId:string;correct:boolean;correctIndex:number;selectedIndex:number};
  function recordedQuizAnswers(attempt:Row,conflict:()=>InputError):RecordedQuizAnswer[]{
    const reviewed=attempt.review_json;
    if(!Array.isArray(reviewed)||reviewed.length<1||reviewed.length>50||reviewed.length!==Number(attempt.total_count)||
      new Set(reviewed.map(row=>row?.questionId)).size!==reviewed.length||reviewed.some(row=>!row||typeof row.questionId!=='string'||typeof row.correct!=='boolean'||
      !Number.isSafeInteger(row.correctIndex)||!Number.isSafeInteger(row.selectedIndex)||row.correct!==(row.correctIndex===row.selectedIndex))||
      reviewed.filter(row=>row.correct).length!==Number(attempt.correct_count))throw conflict();
    return reviewed;
  }
  async function remediationBasis(tx:Executor,tenantId:string,userId:string,setId:string,attemptId:string,set:Row,conflict:()=>InputError){
    const attempts=await tx.execute(sql`SELECT id,quiz_id,correct_count,total_count,review_json,completed_at FROM studyforge_quiz_attempts
      WHERE tenant_id=${tenantId} AND user_id=${userId} AND quiz_id=${set.quiz_id} AND id=${attemptId} FOR SHARE`);
    const attempt=attempts.rows[0] as Row|undefined;
    if(!attempt)throw new InputError('Quiz attempt receipt not found','STUDYFORGE_QUIZ_RECEIPT_NOT_FOUND',404);
    const reviewed=recordedQuizAnswers(attempt,conflict);
    const missed=reviewed.filter(row=>row.correct===false);
    if(!missed.length)throw conflict();
    const questions=(await tx.execute(sql`SELECT id,position,question,correct_index FROM studyforge_questions
      WHERE tenant_id=${tenantId} AND quiz_id=${set.quiz_id} AND deleted_at IS NULL AND updated_at<=${attempt.completed_at}
      ORDER BY position FOR SHARE`)).rows as Row[];
    if(reviewed.some(row=>!questions.some(q=>q.id===row.questionId&&Number(q.correct_index)===row.correctIndex)))throw conflict();
    const missedQuestions=questions.filter(q=>missed.some(row=>row.questionId===q.id));
    const indices=missedQuestions.map(q=>Number(q.position)+1);
    const title='Review missed quiz questions ('+missed.length+')';
    const sample=missedQuestions.slice(0,8).map(q=>'Question '+(Number(q.position)+1)+': '+String(q.question).slice(0,150)).join('\n');
    const focus='Recall and explain the missed questions from the saved quiz without looking at the solution. Original question numbers: '+indices.join(', ')+'.\n'+sample+(missed.length>8?'\nReview the remaining listed question numbers in the saved attempt.':'');
    const minutes=Math.max(15,Math.min(90,missed.length*5));
    const key=createHash('sha256').update(JSON.stringify(['studyforge-quiz-remediation-v1',tenantId,userId,setId,attemptId])).digest('hex');
    const sessionId=key.slice(0,8)+'-'+key.slice(8,12)+'-5'+key.slice(13,16)+'-a'+key.slice(17,20)+'-'+key.slice(20,32);
    return {reviewed,missed,questions,title,focus,minutes,sessionId};
  }
  // Turn actual missed questions from one exact stored quiz attempt into a
  // native unperformed plan session, without scoring or provider calls again.
  async function quizRemediation(request:FastifyRequest,reply:FastifyReply,write:boolean){
    reply.header('Cache-Control','no-store');
    try{
      const tenantId=tenant(request),userId=actor(request),setId=identifier(request,'setId'),attemptId=identifier(request,'attemptId');
      const input=write?body(request):null;
      if(input&&(input.confirmed!==true||Object.keys(input).some(k=>!['scheduledFor','confirmed'].includes(k))))throw new InputError('Review actual missed questions before adding practice');
      const scheduledFor=input?date(input.scheduledFor,'scheduledFor',true):null;
      const conflict=()=>new InputError('Exact quiz assessment or native learning plan is unavailable','STUDYFORGE_QUIZ_REMEDIATION_CONFLICT',409);
      const result=await db.transaction(async tx=>{
        const set=await loadStudySet(tenantId,userId,setId,tx,true);
        if(set.status!=='active')throw conflict();
        const {missed,title,focus,minutes,sessionId}=await remediationBasis(tx,tenantId,userId,setId,attemptId,set,conflict);
        const plan=await tx.execute(sql`SELECT id FROM studyforge_plans WHERE tenant_id=${tenantId} AND id=${set.plan_id} AND deleted_at IS NULL AND status<>'archived' FOR UPDATE`);
        if(!plan.rows[0])throw conflict();
        let session=(await tx.execute(sql`SELECT * FROM studyforge_plan_sessions WHERE tenant_id=${tenantId} AND plan_id=${set.plan_id} AND id=${sessionId} FOR UPDATE`)).rows[0] as Row|undefined;
        let created=false;
        if(session&&(session.title!==title||session.focus!==focus))throw conflict();
        if(write&&!session){
          const count=(await tx.execute(sql`SELECT count(*)::int AS total,COALESCE(MAX(position),-1)+1 AS position FROM studyforge_plan_sessions WHERE tenant_id=${tenantId} AND plan_id=${set.plan_id}`)).rows[0] as Row;
          if(Number(count.total)>=200)throw conflict();
          session=(await tx.execute(sql`INSERT INTO studyforge_plan_sessions(id,tenant_id,plan_id,position,title,focus,scheduled_for,estimated_minutes)
            VALUES(${sessionId},${tenantId},${set.plan_id},${Number(count.position)},${title},${focus},${scheduledFor},${minutes})
            ON CONFLICT DO NOTHING RETURNING *`)).rows[0] as Row|undefined;
          if(!session)throw conflict();created=true;
        }
        return {created,studySetId:setId,attemptId,sessionId,missedCount:missed.length,title,focus,estimatedMinutes:minutes,session:session?camel(session):null};
      });
      return reply.code(result.created?201:200).send(result);
    }catch(error){return failure(reply,error);}
  }
  app.get(`${base}/study-sets/:setId/quiz-attempts/:attemptId/remediation`,{preHandler:readGuards},(request,reply)=>quizRemediation(request,reply,false));
  app.put(`${base}/study-sets/:setId/quiz-attempts/:attemptId/remediation`,{preHandler:writeGuards},(request,reply)=>quizRemediation(request,reply,true));

  // Durable reassessment history is derived from two independently saved native
  // scores and an actually completed original practice session; no regrading,
  // score mutation or extra usage event occurs here.
  app.get(`${base}/study-sets/:setId/quiz-attempts/:attemptId/remediation/progress`,{preHandler:readGuards},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    try{
      const tenantId=tenant(request),userId=actor(request),setId=identifier(request,'setId'),attemptId=identifier(request,'attemptId');
      const conflict=()=>new InputError('Exact original or reassessment evidence is unavailable','STUDYFORGE_REASSESSMENT_CONFLICT',409);
      return await db.transaction(async tx=>{
        const set=await loadStudySet(tenantId,userId,setId,tx,true);
        const {reviewed,missed,questions,title,focus,sessionId}=await remediationBasis(tx,tenantId,userId,setId,attemptId,set,conflict);
        const original=(await tx.execute(sql`SELECT completed_at,score_percent FROM studyforge_quiz_attempts WHERE tenant_id=${tenantId} AND user_id=${userId} AND quiz_id=${set.quiz_id} AND id=${attemptId} FOR SHARE`)).rows[0] as Row;
        const practice=(await tx.execute(sql`SELECT * FROM studyforge_plan_sessions WHERE tenant_id=${tenantId} AND plan_id=${set.plan_id} AND id=${sessionId} FOR SHARE`)).rows[0] as Row|undefined;
        const base={studySetId:setId,attemptId,sessionId,originalScorePercent:Number(original.score_percent),originalMissedCount:missed.length};
        if(!practice)return {...base,state:'practice-not-planned',practiceCompletedAt:null,assessments:[],more:false};
        if(practice.title!==title||practice.focus!==focus)throw conflict();
        if(!practice.completed_at||!practice.activity_counted_at||practice.completed_by_user_id!==userId)
          return {...base,state:'practice-not-completed',practiceCompletedAt:null,assessments:[],more:false};
        if(new Date(practice.completed_at)<=new Date(original.completed_at))throw conflict();
        const candidates=(await tx.execute(sql`SELECT id,correct_count,total_count,score_percent,review_json,completed_at FROM studyforge_quiz_attempts
          WHERE tenant_id=${tenantId} AND user_id=${userId} AND quiz_id=${set.quiz_id} AND id<>${attemptId}
            AND completed_at>${practice.completed_at} ORDER BY completed_at DESC,id LIMIT 21 FOR SHARE`)).rows as Row[];
        const assessments=[];
        for(const candidate of candidates.slice(0,20)){
          const later=recordedQuizAnswers(candidate,conflict);
          if(later.length!==reviewed.length||reviewed.some(answer=>!later.some(assessment=>assessment.questionId===answer.questionId&&assessment.correctIndex===answer.correctIndex)))throw conflict();
          const newlyCorrect=missed.filter(answer=>later.some(r=>r.questionId===answer.questionId&&r.correct)).map(answer=>answer.questionId);
          const stillMissed=missed.filter(answer=>!newlyCorrect.includes(answer.questionId)).map(answer=>answer.questionId);
          const regressed=reviewed.filter(answer=>answer.correct&&later.some(r=>r.questionId===answer.questionId&&!r.correct)).map(answer=>answer.questionId);
          const numbers=(ids:string[])=>questions.filter(q=>ids.includes(String(q.id))).map(q=>Number(q.position)+1);
          assessments.push({attemptId:candidate.id,completedAt:candidate.completed_at,scorePercent:Number(candidate.score_percent),
            recoveredQuestionNumbers:numbers(newlyCorrect),remainingQuestionNumbers:numbers(stillMissed),newlyMissedQuestionNumbers:numbers(regressed)});
        }
        return {...base,state:assessments.length?'reassessment-recorded':'awaiting-reassessment',practiceCompletedAt:practice.completed_at,assessments,more:candidates.length>20};
      });
    }catch(error){return failure(reply,error);}
  });

  app.get(`${base}/study-sets/:id/quiz-attempts/receipt`, { preHandler: readGuards }, async (request, reply) => {
    try {
      const tenantId=tenant(request),userId=actor(request),setId=identifier(request);
      const key=idempotency((request.query as Record<string,unknown>).idempotencyKey);
      const set=await loadStudySet(tenantId,userId,setId);
      const result=await db.execute(sql`SELECT id,tenant_id,user_id,quiz_id,idempotency_key,correct_count,total_count,score_percent,review_json,completed_at
        FROM studyforge_quiz_attempts WHERE tenant_id=${tenantId} AND user_id=${userId} AND quiz_id=${set.quiz_id} AND idempotency_key=${key} LIMIT 1`);
      if(!result.rows[0])throw new InputError('Quiz attempt receipt not found','STUDYFORGE_QUIZ_RECEIPT_NOT_FOUND',404);
      return reply.header('Cache-Control','no-store').send({studySetId:setId,attempt:camel(result.rows[0])});
    }catch(error){return failure(reply,error);}
  });
  app.get(`${base}/quiz-attempts`, { preHandler: readGuards }, async (request) => {
    const result = await db.execute(sql`SELECT attempt.id,attempt.quiz_id,attempt.correct_count,attempt.total_count,attempt.score_percent,attempt.review_json,attempt.completed_at,set.id AS study_set_id,set.title FROM studyforge_quiz_attempts attempt LEFT JOIN studyforge_study_sets set ON set.tenant_id=attempt.tenant_id AND set.quiz_id=attempt.quiz_id AND set.user_id=attempt.user_id WHERE attempt.tenant_id=${tenant(request)} AND attempt.user_id=${actor(request)} ORDER BY attempt.completed_at DESC LIMIT 200`);
    return { attempts: result.rows.map(camel) };
  });

  // These exact self-scoped session receipts carry identity for cross-device client verification.
  const flashcardSessionReceipt=(row:unknown)=>({...camel(row),tenantId:(row as Row).tenant_id,userId:(row as Row).user_id});
  // Current learner's native interrupted sessions are recoverable on another device.
  app.get(`${base}/study-sets/:id/flashcard-sessions/open`,{preHandler:readGuards},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    try{
      const tenantId=tenant(request),userId=actor(request),setId=identifier(request);
      const result=await db.transaction(async tx=>{
        await loadStudySet(tenantId,userId,setId,tx,true);
        const found=await tx.execute(sql`SELECT id,tenant_id,user_id,study_set_id,session_type,client_mutation_id,started_at,completed_at,cards_seen,cards_known,cards_learning,duration_seconds
          FROM studyforge_learning_sessions WHERE tenant_id=${tenantId} AND user_id=${userId} AND study_set_id=${setId}
          AND session_type='flashcards' AND completed_at IS NULL ORDER BY started_at DESC,id LIMIT 21 FOR SHARE`);
        return {studySetId:setId,sessions:found.rows.slice(0,20).map(flashcardSessionReceipt),more:found.rows.length>20};
      });
      return result;
    }catch(error){return failure(reply,error);}
  });

  // A completed self-rated round can produce actual next practice work. This
  // does not turn the learner's rating into a quiz score or repeat activity.
  app.get(`${base}/study-sets/:id/flashcard-sessions/completed`,{preHandler:readGuards},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    try{
      const tenantId=tenant(request),userId=actor(request),setId=identifier(request);
      const result=await db.transaction(async tx=>{
        await loadStudySet(tenantId,userId,setId,tx,true);
        const found=await tx.execute(sql`SELECT id,tenant_id,user_id,study_set_id,session_type,client_mutation_id,started_at,completed_at,cards_seen,cards_known,cards_learning,duration_seconds
          FROM studyforge_learning_sessions WHERE tenant_id=${tenantId} AND user_id=${userId} AND study_set_id=${setId}
          AND session_type='flashcards' AND completed_at IS NOT NULL AND activity_counted_at IS NOT NULL AND cards_seen>0 ORDER BY completed_at DESC,id LIMIT 21 FOR SHARE`);
        return {studySetId:setId,sessions:found.rows.slice(0,20).map(flashcardSessionReceipt),more:found.rows.length>20};
      });
      return result;
    }catch(error){return failure(reply,error);}
  });
  async function flashcardReviewPlan(request:FastifyRequest,reply:FastifyReply,write:boolean){
    reply.header('Cache-Control','no-store');
    try{
      const tenantId=tenant(request),userId=actor(request),setId=identifier(request,'setId'),roundId=identifier(request,'roundId');
      const input=write?body(request):null;
      if(input&&(input.confirmed!==true||typeof input.expectedDigest!=='string'||!/^[a-f0-9]{64}$/.test(input.expectedDigest)||Object.keys(input).some(k=>!['confirmed','expectedDigest','scheduledFor'].includes(k))))throw new InputError('Review exact self-rated round before adding practice');
      const scheduledFor=input?date(input.scheduledFor,'scheduledFor',true):null;
      const conflict=()=>new InputError('Exact completed round, unchanged flashcards or native study plan unavailable','STUDYFORGE_FLASHCARD_REVIEW_CONFLICT',409);
      const result=await db.transaction(async tx=>{
        const set=await loadStudySet(tenantId,userId,setId,tx,true);
        const round=(await tx.execute(sql`SELECT * FROM studyforge_learning_sessions WHERE tenant_id=${tenantId} AND user_id=${userId} AND study_set_id=${setId} AND id=${roundId} AND session_type='flashcards' FOR SHARE`)).rows[0] as Row|undefined;
        if(!round)throw new InputError('Flashcard round not found','STUDYFORGE_SESSION_NOT_FOUND',404);
        if(set.status!=='active'||!round.completed_at||!round.activity_counted_at)throw conflict();
        const reviews=(await tx.execute(sql`SELECT id,card_id,learning_state,created_at FROM studyforge_session_card_reviews WHERE tenant_id=${tenantId} AND user_id=${userId} AND session_id=${roundId} ORDER BY created_at,id LIMIT 1001 FOR SHARE`)).rows as Row[];
        if(!reviews.length||reviews.length>1000||reviews.length!==Number(round.cards_seen)||reviews.filter(r=>r.learning_state==='learning').length!==Number(round.cards_learning)||reviews.filter(r=>r.learning_state==='known').length!==Number(round.cards_known))throw conflict();
        const ids=[...new Set(reviews.filter(r=>r.learning_state==='learning').map(r=>String(r.card_id)))];
        if(ids.length>50)throw conflict();
        const originalCards=(await tx.execute(sql`SELECT id,position,question,version FROM studyforge_cards WHERE tenant_id=${tenantId} AND deck_id=${set.deck_id} AND deleted_at IS NULL AND updated_at<=${round.started_at} ORDER BY position FOR SHARE`)).rows as Row[];
        const targets=originalCards.filter(c=>ids.includes(c.id));if(targets.length!==ids.length)throw conflict();
        const cards=targets.map(c=>({id:c.id,number:Number(c.position)+1,question:String(c.question),version:Number(c.version),alsoMarkedKnown:reviews.some(r=>r.card_id===c.id&&r.learning_state==='known')}));
        const digest=createHash('sha256').update(JSON.stringify(['studyforge-flashcard-review-v1',tenantId,userId,setId,roundId,round.completed_at,reviews.map(r=>[r.id,r.card_id,r.learning_state]),cards.map(c=>[c.id,c.version,c.number,c.question])])).digest('hex');
        if(input&&input.expectedDigest!==digest)throw conflict();
        if(!cards.length){if(write)throw conflict();return {studySetId:setId,roundId,completedAt:round.completed_at,cards,digest,sessionId:null,session:null,estimatedMinutes:0};}
        const title='Revisit self-rated flashcards ('+cards.length+')';
        const focus='Revisit the saved cards marked learning at least once in your completed flashcard round, not an independent grade. Card numbers: '+cards.map(c=>c.number).join(', ')+'.\n'+cards.slice(0,8).map(c=>'Card '+c.number+': '+c.question.slice(0,150)).join('\n')+(cards.length>8?'\nReview remaining listed card numbers in the same current deck.':'');
        const minutes=Math.max(10,Math.min(90,cards.length*3));
        const key=createHash('sha256').update(JSON.stringify(['studyforge-flashcard-review-plan-v1',tenantId,userId,setId,roundId])).digest('hex');
        const sessionId=key.slice(0,8)+'-'+key.slice(8,12)+'-5'+key.slice(13,16)+'-a'+key.slice(17,20)+'-'+key.slice(20,32);
        const plan=await tx.execute(sql`SELECT id FROM studyforge_plans WHERE tenant_id=${tenantId} AND id=${set.plan_id} AND deleted_at IS NULL AND status<>'archived' FOR UPDATE`);
        if(!plan.rows[0])throw conflict();
        let session=(await tx.execute(sql`SELECT * FROM studyforge_plan_sessions WHERE tenant_id=${tenantId} AND plan_id=${set.plan_id} AND id=${sessionId} FOR UPDATE`)).rows[0] as Row|undefined;
        if(session&&(session.title!==title||session.focus!==focus))throw conflict();
        if(write&&!session){
          const count=(await tx.execute(sql`SELECT count(*)::int AS total,COALESCE(MAX(position),-1)+1 AS position FROM studyforge_plan_sessions WHERE tenant_id=${tenantId} AND plan_id=${set.plan_id}`)).rows[0] as Row;
          if(Number(count.total)>=200)throw conflict();
          session=(await tx.execute(sql`INSERT INTO studyforge_plan_sessions(id,tenant_id,plan_id,position,title,focus,scheduled_for,estimated_minutes) VALUES(${sessionId},${tenantId},${set.plan_id},${Number(count.position)},${title},${focus},${scheduledFor},${minutes}) ON CONFLICT DO NOTHING RETURNING *`)).rows[0] as Row|undefined;
          if(!session)throw conflict();
        }
        return {studySetId:setId,roundId,completedAt:round.completed_at,cards,digest,sessionId,session:session?camel(session):null,estimatedMinutes:minutes};
      });
      return result;
    }catch(error){return failure(reply,error);}
  }
  app.get(`${base}/study-sets/:setId/flashcard-sessions/:roundId/review-plan`,{preHandler:readGuards},(request,reply)=>flashcardReviewPlan(request,reply,false));
  app.put(`${base}/study-sets/:setId/flashcard-sessions/:roundId/review-plan`,{preHandler:writeGuards},(request,reply)=>flashcardReviewPlan(request,reply,true));

  app.post(`${base}/study-sets/:id/flashcard-sessions`, { preHandler: writeGuards }, async (request, reply) => {
    try {
      const tenantId = tenant(request), userId = actor(request), setId = identifier(request);
      const key = idempotency(body(request).idempotencyKey);
      const result = await db.transaction(async (tx) => {
        const set = await loadStudySet(tenantId, userId, setId, tx, true);
        const inserted = await tx.execute(sql`
          INSERT INTO studyforge_learning_sessions(tenant_id,user_id,study_set_id,session_type,client_mutation_id)
          VALUES (${tenantId},${userId},${set.id},'flashcards',${key})
          ON CONFLICT (tenant_id,user_id,client_mutation_id) DO UPDATE SET client_mutation_id=EXCLUDED.client_mutation_id
          WHERE studyforge_learning_sessions.study_set_id=EXCLUDED.study_set_id
            AND studyforge_learning_sessions.session_type=EXCLUDED.session_type
          RETURNING *
        `);
        if (!inserted.rows[0]) throw idempotencyConflict();
        return inserted;
      });
      return reply.code(201).send(flashcardSessionReceipt(result.rows[0]));
    } catch (error) { return failure(reply, error); }
  });

  app.patch(`${base}/flashcards/:id/status`, { preHandler: writeGuards }, async (request, reply) => {
    try {
      const tenantId = tenant(request), userId = actor(request), cardId = identifier(request);
      const state = String(body(request).state);
      if (!['learning', 'known'].includes(state)) throw new InputError('state is invalid');
      const access = await resolveStudyForgeAccess(userId, tenantId);
      const valid = await db.execute(sql`SELECT card.id FROM studyforge_cards card JOIN studyforge_study_sets set ON set.tenant_id=card.tenant_id AND set.deck_id=card.deck_id WHERE card.tenant_id=${tenantId} AND card.id=${cardId} AND card.deleted_at IS NULL AND set.user_id=${userId} AND set.deleted_at IS NULL LIMIT 1`);
      if (!valid.rows[0]) throw new InputError('Flashcard not found', 'STUDYFORGE_CARD_NOT_FOUND', 404);
      const interval = access.limits.spacedRepetition ? state === 'known' ? 3 : 1 : 0;
      const result = await db.execute(sql`INSERT INTO studyforge_card_progress(tenant_id,card_id,user_id,repetitions,lapses,interval_days,due_at,last_rating,learning_state) VALUES (${tenantId},${cardId},${userId},${state === 'known' ? 1 : 0},${state === 'learning' ? 1 : 0},${interval},NOW()+(${interval} || ' days')::interval,${state === 'known' ? 'good' : 'again'},${state}) ON CONFLICT (tenant_id,user_id,card_id) DO UPDATE SET repetitions=studyforge_card_progress.repetitions+${state === 'known' ? 1 : 0},lapses=studyforge_card_progress.lapses+${state === 'learning' ? 1 : 0},interval_days=${interval},due_at=NOW()+(${interval} || ' days')::interval,last_rating=${state === 'known' ? 'good' : 'again'},learning_state=${state},version=studyforge_card_progress.version+1,updated_at=NOW() RETURNING *`);
      return { progress: camel(result.rows[0]) };
    } catch (error) { return failure(reply, error); }
  });

  app.get(`${base}/flashcard-sessions/:id`, { preHandler: readGuards }, async (request, reply) => {
    try {
      const tenantId=tenant(request),userId=actor(request),id=identifier(request);
      const result=await db.transaction(async tx=>{
        const owned=await tx.execute(sql`SELECT session.* FROM studyforge_learning_sessions session JOIN studyforge_study_sets set ON set.tenant_id=session.tenant_id AND set.id=session.study_set_id
          WHERE session.tenant_id=${tenantId} AND session.user_id=${userId} AND session.id=${id} AND session.session_type='flashcards' AND set.user_id=${userId} AND set.deleted_at IS NULL FOR SHARE OF session,set`);
        if(!owned.rows[0])throw new InputError('Flashcard session not found','STUDYFORGE_SESSION_NOT_FOUND',404);
        const reviews=await tx.execute(sql`SELECT id,session_id,card_id,learning_state,client_mutation_id,created_at FROM studyforge_session_card_reviews WHERE tenant_id=${tenantId} AND user_id=${userId} AND session_id=${id} ORDER BY created_at,id LIMIT 1001`);
        if(reviews.rows.length>1000)throw new InputError('Session review history exceeds the current review limit','STUDYFORGE_SESSION_HISTORY_LIMIT',409);
        return {session:flashcardSessionReceipt(owned.rows[0]),reviews:reviews.rows.map(camel)};
      });
      return reply.header('Cache-Control','no-store').send(result);
    }catch(error){return failure(reply,error);}
  });
  app.post(`${base}/flashcard-sessions/:sessionId/cards/:cardId`, { preHandler: writeGuards }, async (request, reply) => {
    try {
      const tenantId = tenant(request), userId = actor(request), sessionId = identifier(request, 'sessionId'), cardId = identifier(request, 'cardId');
      const input = body(request), state = String(input.state);
      if (!['learning', 'known'].includes(state)) throw new InputError('state is invalid');
      const key = idempotency(input.clientMutationId);
      const access = await resolveStudyForgeAccess(userId, tenantId);
      const result = await db.transaction(async (tx) => {
        // Session creation locks the parent before its session upsert. Keep that
        // order here too, including when a parent deletion/update is waiting.
        const ownedSet = await tx.execute(sql`SELECT set.id FROM studyforge_learning_sessions session JOIN studyforge_study_sets set ON set.tenant_id=session.tenant_id AND set.id=session.study_set_id WHERE session.tenant_id=${tenantId} AND session.user_id=${userId} AND session.id=${sessionId} AND session.completed_at IS NULL AND set.user_id=${userId} AND set.deleted_at IS NULL FOR SHARE OF set`);
        if (!ownedSet.rows[0]) throw new InputError('Session or card not found', 'STUDYFORGE_SESSION_CARD_NOT_FOUND', 404);
        const valid = await tx.execute(sql`SELECT session.id FROM studyforge_learning_sessions session JOIN studyforge_study_sets set ON set.tenant_id=session.tenant_id AND set.id=session.study_set_id JOIN studyforge_cards card ON card.tenant_id=set.tenant_id AND card.deck_id=set.deck_id WHERE session.tenant_id=${tenantId} AND session.user_id=${userId} AND session.id=${sessionId} AND session.completed_at IS NULL AND set.user_id=${userId} AND set.deleted_at IS NULL AND set.id=${(ownedSet.rows[0] as Row).id} AND card.id=${cardId} AND card.deleted_at IS NULL FOR UPDATE OF session`);
        if (!valid.rows[0]) throw new InputError('Session or card not found', 'STUDYFORGE_SESSION_CARD_NOT_FOUND', 404);
        const inserted = await tx.execute(sql`INSERT INTO studyforge_session_card_reviews(tenant_id,user_id,session_id,card_id,learning_state,client_mutation_id) VALUES (${tenantId},${userId},${sessionId},${cardId},${state},${key}) ON CONFLICT (tenant_id,user_id,client_mutation_id) DO NOTHING RETURNING id`);
        if (!inserted.rows[0]) {
          // A separate statement sees the committed conflict winner under READ
          // COMMITTED, including an insert that was concurrent with this request.
          const replay = await tx.execute(sql`SELECT session_id,card_id,learning_state FROM studyforge_session_card_reviews WHERE tenant_id=${tenantId} AND user_id=${userId} AND client_mutation_id=${key} LIMIT 1`);
          const row = replay.rows[0] as Row | undefined;
          if (!row || row.session_id !== sessionId || row.card_id !== cardId || row.learning_state !== state) throw idempotencyConflict();
          return { replayed: true };
        }
        const interval = access.limits.spacedRepetition ? state === 'known' ? 3 : 1 : 0;
        await tx.execute(sql`INSERT INTO studyforge_card_progress(tenant_id,card_id,user_id,repetitions,lapses,interval_days,due_at,last_rating,learning_state) VALUES (${tenantId},${cardId},${userId},${state === 'known' ? 1 : 0},${state === 'learning' ? 1 : 0},${interval},NOW()+(${interval} || ' days')::interval,${state === 'known' ? 'good' : 'again'},${state}) ON CONFLICT (tenant_id,user_id,card_id) DO UPDATE SET repetitions=studyforge_card_progress.repetitions+${state === 'known' ? 1 : 0},lapses=studyforge_card_progress.lapses+${state === 'learning' ? 1 : 0},interval_days=${interval},due_at=NOW()+(${interval} || ' days')::interval,last_rating=${state === 'known' ? 'good' : 'again'},learning_state=${state},version=studyforge_card_progress.version+1,updated_at=NOW()`);
        await tx.execute(sql`UPDATE studyforge_learning_sessions SET cards_seen=cards_seen+1,cards_known=cards_known+${state === 'known' ? 1 : 0},cards_learning=cards_learning+${state === 'learning' ? 1 : 0} WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${sessionId}`);
        return { replayed: false };
      });
      return reply.send(result);
    } catch (error) { return failure(reply, error); }
  });

  app.patch(`${base}/flashcard-sessions/:id/complete`, { preHandler: writeGuards }, async (request, reply) => {
    try {
      const input = body(request), duration = integer(input.durationSeconds, 'durationSeconds', 0, 86_400);
      const tenantId = tenant(request), userId = actor(request), id = identifier(request);
      const result = await db.transaction(async (tx) => {
        const locked = await tx.execute(sql`SELECT * FROM studyforge_learning_sessions WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${id} FOR UPDATE`);
        if (!locked.rows[0]) throw new InputError('Session not found', 'STUDYFORGE_SESSION_NOT_FOUND', 404);
        const current = locked.rows[0] as Row;
        const countActivity = current.activity_counted_at === null;
        const completed = await tx.execute(sql`UPDATE studyforge_learning_sessions SET completed_at=COALESCE(completed_at,NOW()),duration_seconds=CASE WHEN completed_at IS NULL THEN ${duration} ELSE duration_seconds END,activity_counted_at=CASE WHEN activity_counted_at IS NULL THEN NOW() ELSE activity_counted_at END WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${id} RETURNING *`);
        const row = completed.rows[0] as Row;
        if (countActivity) await recordDaily({ tenantId, userId, executor: tx, studySeconds: duration, cardsReviewed: Number(row.cards_seen), sessionsCompleted: 1 });
        return row;
      });
      return camel(result);
    } catch (error) { return failure(reply, error); }
  });

  // Replan multiple already scheduled, unperformed sessions atomically.
  // This shifts dates only; completion, time, content, order and credits do not change.
  async function shiftPlanSessions(request:FastifyRequest,reply:FastifyReply,verify:boolean){
    reply.header('Cache-Control','no-store');
    try{
      const tenantId=tenant(request),userId=actor(request),setId=identifier(request,'setId'),input=body(request);
      if(input.confirmed!==true||Object.keys(input).some(k=>!['entries','confirmed'].includes(k))||!Array.isArray(input.entries)||input.entries.length<2||input.entries.length>20)
        throw new InputError('Review 2-20 exact unperformed scheduled sessions');
      const entries=(input.entries as unknown[]).map(raw=>{
        if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new InputError('Each session needs exact dates and revision');
        const e=raw as Row;
        if(Object.keys(e).some(k=>!['sessionId','expectedVersion','originalDate','nextDate'].includes(k)))throw new InputError('Only exact scheduled dates may change');
        const id=optionalId(e.sessionId,'sessionId'),original=date(e.originalDate,'originalDate'),next=date(e.nextDate,'nextDate');
        if(!id||!original||!next||original===next)throw new InputError('Select a different scheduled date');
        return {id,original,next,version:integer(e.expectedVersion,'expectedVersion',1,2147483646)};
      });
      if(new Set(entries.map(e=>e.id)).size!==entries.length)throw new InputError('Duplicate planned session');
      const conflict=()=>new InputError('A selected session or plan changed. Review all dates again.','STUDYFORGE_PLAN_SESSION_CONFLICT',409);
      const rows=await db.transaction(async tx=>{
        const set=await loadStudySet(tenantId,userId,setId,tx,true);
        if(set.status!=='active')throw conflict();
        const plan=await tx.execute(sql`SELECT id FROM studyforge_plans WHERE tenant_id=${tenantId} AND id=${set.plan_id} AND deleted_at IS NULL AND status<>'archived' FOR UPDATE`);
        if(!plan.rows[0])throw conflict();
        const pinned=new Map<string,Row>();
        for(const e of [...entries].sort((a,b)=>a.id.localeCompare(b.id))){
          const current=await tx.execute(sql`SELECT *,scheduled_for::text AS scheduled_for FROM studyforge_plan_sessions WHERE tenant_id=${tenantId} AND plan_id=${set.plan_id} AND id=${e.id} FOR UPDATE`);
          const row=current.rows[0] as Row|undefined;
          if(!row||row.completed_at||row.activity_counted_at||Number(row.version)!==e.version+(verify?1:0)||row.scheduled_for!==(verify?e.next:e.original))throw conflict();
          pinned.set(e.id,row);
        }
        if(!verify)for(const e of entries){
          const result=await tx.execute(sql`UPDATE studyforge_plan_sessions SET scheduled_for=${e.next}::date,version=version+1,updated_at=NOW()
            WHERE tenant_id=${tenantId} AND plan_id=${set.plan_id} AND id=${e.id} AND version=${e.version} AND completed_at IS NULL AND activity_counted_at IS NULL RETURNING *,scheduled_for::text AS scheduled_for`);
          if(!result.rows[0])throw conflict();pinned.set(e.id,result.rows[0] as Row);
        }
        return entries.map(e=>camel(pinned.get(e.id)!));
      });
      return {studySetId:setId,sessions:rows,verifiedCurrentDates:verify};
    }catch(error){return failure(reply,error);}
  }
  app.put(`${base}/study-sets/:setId/plan-sessions/reschedule-batch`,{preHandler:writeGuards},(request,reply)=>shiftPlanSessions(request,reply,false));
  app.post(`${base}/study-sets/:setId/plan-sessions/reschedule-batch/verify`,{preHandler:readGuards},(request,reply)=>shiftPlanSessions(request,reply,true));

  app.get(`${base}/study-sets/:setId/plan-sessions/:sessionId`, { preHandler: readGuards }, async (request, reply) => {
    try {
      reply.header('Cache-Control','no-store');
      const tenantId=tenant(request),userId=actor(request),set=await loadStudySet(tenantId,userId,identifier(request,'setId'));
      const rows=await db.execute(sql`SELECT * FROM studyforge_plan_sessions WHERE tenant_id=${tenantId} AND plan_id=${set.plan_id} AND id=${identifier(request,'sessionId')}`);
      if(!rows.rows[0])throw new InputError('Plan session not found','STUDYFORGE_PLAN_SESSION_NOT_FOUND',404);
      return {studySetId:set.id,session:camel(rows.rows[0])};
    }catch(error){return failure(reply,error);}
  });
  app.put(`${base}/study-sets/:setId/plan-sessions/:sessionId/planned`,{preHandler:writeGuards},async(request,reply)=>{
    try{
      const tenantId=tenant(request),userId=actor(request),setId=identifier(request,'setId'),sessionId=identifier(request,'sessionId'),input=body(request);
      if(Object.keys(input).some(k=>!['title','focus','scheduledFor','estimatedMinutes'].includes(k)))throw new InputError('Only planned session fields are accepted');
      const title=text(input.title,'title',1,200),focus=text(input.focus,'focus',1,2000),scheduledFor=date(input.scheduledFor,'scheduledFor',true),minutes=integer(input.estimatedMinutes,'estimatedMinutes',5,480);
      const result=await db.transaction(async tx=>{
        const set=await loadStudySet(tenantId,userId,setId,tx,true);
        if(set.status!=='active')throw new InputError('Study set is not active','STUDYFORGE_PLAN_SESSION_CONFLICT',409);
        const plan=await tx.execute(sql`SELECT id FROM studyforge_plans WHERE tenant_id=${tenantId} AND id=${set.plan_id} AND deleted_at IS NULL AND status<>'archived' FOR UPDATE`);
        if(!plan.rows[0])throw new InputError('Study plan is unavailable','STUDYFORGE_PLAN_SESSION_CONFLICT',409);
        const prior=await tx.execute(sql`SELECT * FROM studyforge_plan_sessions WHERE tenant_id=${tenantId} AND plan_id=${set.plan_id} AND id=${sessionId} FOR UPDATE`);
        const row=prior.rows[0] as Row|undefined;
        if(row){
          if(row.title!==title||row.focus!==focus||String(row.scheduled_for??'').slice(0,10)!==(scheduledFor??'')||Number(row.estimated_minutes)!==minutes||Number(row.version)!==1||row.completed_at||row.activity_counted_at)throw new InputError('Session identifier already used','STUDYFORGE_PLAN_SESSION_CONFLICT',409);
          return {created:false,session:row};
        }
        const count=await tx.execute(sql`SELECT count(*)::int AS total,COALESCE(MAX(position),-1)+1 AS position FROM studyforge_plan_sessions WHERE tenant_id=${tenantId} AND plan_id=${set.plan_id}`);
        const next=count.rows[0] as Row;
        if(Number(next.total)>=200)throw new InputError('Study plan session limit reached','STUDYFORGE_PLAN_SESSION_CONFLICT',409);
        const inserted=await tx.execute(sql`INSERT INTO studyforge_plan_sessions(id,tenant_id,plan_id,position,title,focus,scheduled_for,estimated_minutes) VALUES(${sessionId},${tenantId},${set.plan_id},${Number(next.position)},${title},${focus},${scheduledFor},${minutes}) ON CONFLICT DO NOTHING RETURNING *`);
        if(!inserted.rows[0])throw new InputError('Session identifier unavailable','STUDYFORGE_PLAN_SESSION_CONFLICT',409);
        return {created:true,session:inserted.rows[0]};
      });
      return reply.header('Cache-Control','no-store').code(result.created?201:200).send({studySetId:setId,session:camel(result.session)});
    }catch(error){return failure(reply,error);}
  });
  app.patch(`${base}/study-sets/:setId/plan-sessions/:sessionId/schedule`,{preHandler:writeGuards},async(request,reply)=>{
    try{
      const tenantId=tenant(request),userId=actor(request),setId=identifier(request,'setId'),sessionId=identifier(request,'sessionId'),input=body(request);
      if(Object.keys(input).some(k=>!['expectedVersion','title','focus','scheduledFor','estimatedMinutes'].includes(k)))throw new InputError('Only planned session fields are accepted');
      const expected=integer(input.expectedVersion,'expectedVersion',1,2147483646),title=text(input.title,'title',1,200),focus=text(input.focus,'focus',1,2000),scheduledFor=date(input.scheduledFor,'scheduledFor',true),minutes=integer(input.estimatedMinutes,'estimatedMinutes',5,480);
      const result=await db.transaction(async tx=>{
        const set=await loadStudySet(tenantId,userId,setId,tx,true);
        if(set.status!=='active')throw new InputError('Study set is not active','STUDYFORGE_PLAN_SESSION_CONFLICT',409);
        const changed=await tx.execute(sql`UPDATE studyforge_plan_sessions SET title=${title},focus=${focus},scheduled_for=${scheduledFor},estimated_minutes=${minutes},updated_at=NOW(),version=version+1
          WHERE tenant_id=${tenantId} AND plan_id=${set.plan_id} AND id=${sessionId} AND version=${expected} AND completed_at IS NULL AND activity_counted_at IS NULL RETURNING *`);
        if(!changed.rows[0])throw new InputError('Plan session changed or already has recorded activity','STUDYFORGE_PLAN_SESSION_CONFLICT',409);
        return changed.rows[0];
      });
      return reply.header('Cache-Control','no-store').send({studySetId:setId,session:camel(result)});
    }catch(error){return failure(reply,error);}
  });
  app.patch(`${base}/study-sets/:setId/plan-sessions/:sessionId/complete`, { preHandler: writeGuards }, async (request, reply) => {
    try {
      const tenantId = tenant(request), userId = actor(request), setId=identifier(request,'setId');
      const sessionId = identifier(request, 'sessionId'), input = body(request), completed = input.completed !== false;
      const expected=input.expectedVersion===undefined?undefined:integer(input.expectedVersion,'expectedVersion',1,2147483646);
      if(expected!==undefined&&typeof input.completed!=='boolean')throw new InputError('An explicit completion decision is required');
      const result = await db.transaction(async (tx) => {
        const set=await loadStudySet(tenantId,userId,setId,tx,true);
        const locked = await tx.execute(sql`SELECT * FROM studyforge_plan_sessions WHERE tenant_id=${tenantId} AND plan_id=${set.plan_id} AND id=${sessionId} FOR UPDATE`);
        if (!locked.rows[0]) throw new InputError('Plan session not found', 'STUDYFORGE_PLAN_SESSION_NOT_FOUND', 404);
        const prior=locked.rows[0] as Row;
        if(expected!==undefined){
          if(Number(prior.version)!==expected)throw new InputError('Plan session changed. Review the current session.','STUDYFORGE_PLAN_SESSION_CONFLICT',409);
          if(Boolean(prior.completed_at)===completed)return prior;
        }
        const countActivity = completed && prior.activity_counted_at === null;
        const changed = await tx.execute(sql`UPDATE studyforge_plan_sessions SET completed_at=CASE WHEN ${completed} THEN COALESCE(completed_at,NOW()) ELSE NULL END,completed_by_user_id=CASE WHEN ${completed} THEN ${userId} ELSE NULL END,activity_counted_at=CASE WHEN ${countActivity} THEN NOW() ELSE activity_counted_at END,version=version+1,updated_at=NOW() WHERE tenant_id=${tenantId} AND plan_id=${set.plan_id} AND id=${sessionId} RETURNING *`);
        if (countActivity) await recordDaily({ tenantId, userId, executor: tx, studySeconds: Number((changed.rows[0] as Row).estimated_minutes) * 60, sessionsCompleted: 1 });
        return changed.rows[0];
      });
      return camel(result);
    } catch (error) { return failure(reply, error); }
  });

  app.get(`${base}/exam-countdowns`, { preHandler: readGuards }, async (request) => {
    const tenantId = tenant(request), userId = actor(request);
    const rows = await db.execute(sql`SELECT * FROM studyforge_exam_countdowns WHERE tenant_id=${tenantId} AND user_id=${userId} AND deleted_at IS NULL ORDER BY exam_date`);
    return { countdowns: rows.rows.map(row=>countdownView(row)) };
  });

  app.post(`${base}/exam-countdowns`, { preHandler: writeGuards }, async (request, reply) => {
    try {
      const tenantId = tenant(request), userId = actor(request), access = await resolveStudyForgeAccess(userId, tenantId);
      if (!access.limits.examCountdowns) throw new InputError('Exam countdowns require a Pro or Tutor OperatorOS entitlement', 'STUDYFORGE_FEATURE_NOT_ENTITLED', 403);
      const input = body(request), settings = await preference(tenantId, userId);
      const timeZone = text(input.timeZone ?? settings.time_zone, 'timeZone', 1, 100)!;
      calendarDayInTimeZone(new Date(), timeZone);
      const setId = optionalId(input.studySetId, 'studySetId');
      if (setId) await loadStudySet(tenantId, userId, setId);
      const result = await db.execute(sql`INSERT INTO studyforge_exam_countdowns(tenant_id,user_id,study_set_id,title,exam_date,time_zone) VALUES (${tenantId},${userId},${setId},${text(input.title, 'title', 1, 200)},${date(input.examDate, 'examDate')},${timeZone}) RETURNING *`);
      return reply.code(201).send(camel(result.rows[0]));
    } catch (error) { return failure(reply, error); }
  });

  app.get(`${base}/exam-countdowns/:id`,{preHandler:readGuards},async(request,reply)=>{
    try{
      const result=await db.execute(sql`SELECT * FROM studyforge_exam_countdowns WHERE tenant_id=${tenant(request)} AND user_id=${actor(request)} AND id=${identifier(request)} AND deleted_at IS NULL`);
      if(!result.rows[0])return reply.code(404).send({error:'Countdown not found',code:'STUDYFORGE_COUNTDOWN_NOT_FOUND'});
      return reply.header('Cache-Control','no-store').send(countdownView(result.rows[0]));
    }catch(error){return failure(reply,error);}
  });
  app.patch(`${base}/exam-countdowns/:id`,{preHandler:writeGuards},async(request,reply)=>{
    try{
      const tenantId=tenant(request),userId=actor(request),access=await resolveStudyForgeAccess(userId,tenantId);
      if(!access.limits.examCountdowns)throw new InputError('Exam countdowns require a Pro or Tutor OperatorOS entitlement','STUDYFORGE_FEATURE_NOT_ENTITLED',403);
      const input=body(request);
      if(Object.keys(input).some(k=>!['expectedVersion','title','examDate','timeZone','studySetId'].includes(k))||!Object.hasOwn(input,'studySetId'))throw new InputError('Exact countdown fields are required');
      const expected=integer(input.expectedVersion,'expectedVersion',1,2147483646),title=text(input.title,'title',1,200),examDate=date(input.examDate,'examDate'),timeZone=text(input.timeZone,'timeZone',1,100)!;
      calendarDayInTimeZone(new Date(),timeZone);
      const setId=optionalId(input.studySetId,'studySetId'),id=identifier(request);
      const changed=await db.transaction(async tx=>{
        const prior=await tx.execute(sql`SELECT * FROM studyforge_exam_countdowns WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${id} AND deleted_at IS NULL FOR UPDATE`);
        if(!prior.rows[0])throw new InputError('Countdown not found','STUDYFORGE_COUNTDOWN_NOT_FOUND',404);
        if(Number((prior.rows[0] as Row).version)!==expected)throw new InputError('Countdown changed. Reopen the current countdown.','STUDYFORGE_VERSION_CONFLICT',409);
        if(setId)await loadStudySet(tenantId,userId,setId,tx,true);
        const result=await tx.execute(sql`UPDATE studyforge_exam_countdowns SET title=${title},exam_date=${examDate},time_zone=${timeZone},study_set_id=${setId},version=version+1,updated_at=NOW() WHERE tenant_id=${tenantId} AND user_id=${userId} AND id=${id} AND version=${expected} AND deleted_at IS NULL RETURNING *`);
        if(!result.rows[0])throw new InputError('Countdown changed','STUDYFORGE_VERSION_CONFLICT',409);
        return result.rows[0];
      });
      return reply.header('Cache-Control','no-store').send(countdownView(changed));
    }catch(error){return failure(reply,error);}
  });
  app.delete(`${base}/exam-countdowns/:id`, { preHandler: writeGuards }, async (request, reply) => {
    const result = await db.execute(sql`UPDATE studyforge_exam_countdowns SET deleted_at=NOW(),updated_at=NOW() WHERE tenant_id=${tenant(request)} AND user_id=${actor(request)} AND id=${identifier(request)} AND deleted_at IS NULL RETURNING id`);
    if (!result.rows[0]) return reply.code(404).send({ error: 'Countdown not found', code: 'STUDYFORGE_COUNTDOWN_NOT_FOUND' });
    return reply.code(204).send();
  });

  app.get(`${base}/study-sets/:id/export`, { preHandler: readGuards }, async (request, reply) => {
    try {
      const data = await loadCompleteSet(tenant(request), actor(request), identifier(request));
      const format = String(((request.query ?? {}) as Row).format ?? 'json');
      const access = await resolveStudyForgeAccess(actor(request), tenant(request));
      if (format === 'csv' && !access.limits.advancedExport) throw new InputError('CSV export requires a Pro or Tutor OperatorOS entitlement', 'STUDYFORGE_FEATURE_NOT_ENTITLED', 403);
      if (['worksheet','answer-key','review-sheet'].includes(format)) {
        if(!access.limits.advancedExport)throw new InputError('Printable study materials require a Pro or Tutor OperatorOS entitlement','STUDYFORGE_FEATURE_NOT_ENTITLED',403);
        const expected=String(((request.query??{}) as Row).expectedVersion??'');
        if(!/^[1-9]\d{0,8}$/.test(expected))throw new InputError('An exact saved set version is required');
        if(Number(expected)!==Number(data.version))throw new InputError('Study set changed. Reopen the current saved set.','STUDYFORGE_VERSION_CONFLICT',409);
        const escape=(value:unknown)=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
        const heading=format==='worksheet'?'Short-answer practice worksheet':format==='answer-key'?'Short-answer answer key':'Personal review sheet';
        const review=data.reviewSheet as Row;
        const sections=format==='review-sheet'?
          [...(Array.isArray(review?.sections)?review.sections:[]),{heading:'Last-minute cram section',bullets:review?.cramSection??[]}].map((section:Row)=>
            `<section><h2>${escape(section.heading)}</h2><ul>${(Array.isArray(section.bullets)?section.bullets:[]).map((b:unknown)=>`<li>${escape(b)}</li>`).join('')}</ul></section>`).join(''):
          data.shortAnswers.map((q:Row,index:number)=>`<section><h2>${index+1}. ${escape(q.question)}</h2>${format==='answer-key'?
            `<p><strong>Saved answer:</strong> ${escape(q.answer)}</p>${q.sourceExcerpt?`<p class="source">Source excerpt: ${escape(q.sourceExcerpt)}</p>`:''}`:
            '<div class="writing" aria-label="Blank writing space"></div>'}</section>`).join('');
        const html=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>${escape(heading)} | ${escape(data.title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;color:#17223a;max-width:800px;margin:24px auto;padding:0 16px;overflow-wrap:anywhere}header{border-bottom:5px solid #5145a6;padding-bottom:12px}header small{font-weight:700;letter-spacing:.14em}h1{font-size:28px;margin:8px 0}h2{font-size:18px}section{border-bottom:1px solid #bfc6d4;padding:10px 0;break-inside:avoid}.writing{height:88px;background:repeating-linear-gradient(transparent,transparent 21px,#c9cfdb 22px,#c9cfdb 23px)}.source{font-size:14px;color:#475569}footer{margin-top:18px;font-size:12px}@media print{body{max-width:none;margin:0;padding:0}.writing{border-bottom:1px solid #999;print-color-adjust:exact;-webkit-print-color-adjust:exact}section{break-inside:avoid}}</style></head><body><header><small>STUDYFORGE AI / PERSONAL STUDY MATERIAL</small><h1>${escape(heading)}</h1><strong>${escape(data.title)}</strong><p>Saved set version ${escape(data.version)}${data.course?' / '+escape(data.course):''}</p></header>${sections}<footer>Private personal learning material. No grade, completion or activity recorded by this export.</footer></body></html>`;
        return reply.header('Cache-Control','no-store').header('X-Content-Type-Options','nosniff').header('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'").header('Content-Type','text/html; charset=utf-8').header('Content-Disposition',`attachment; filename="studyforge-${data.id}-v${data.version}-${format}.html"`).send(html);
      }
      if (format === 'json') return reply.header('content-type', 'application/json').header('content-disposition', `attachment; filename="studyforge-${data.id}.json"`).send(JSON.stringify({ schemaVersion: 2, exportedAt: new Date().toISOString(), set: data }, null, 2));
      if (format !== 'csv') throw new InputError('format must be json, csv, worksheet, answer-key or review-sheet');
      const quote = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;
      const rows = [['artifact', 'prompt', 'answer', 'sourceExcerpt'], ...data.cards.map((item: Row) => ['flashcard', item.question, item.answer, item.sourceExcerpt]), ...data.questions.map((item: Row) => ['mcq', item.question, JSON.stringify(item.choices), item.sourceExcerpt]), ...data.shortAnswers.map((item: Row) => ['short_answer', item.question, item.answer, item.sourceExcerpt])];
      return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="studyforge-${data.id}.csv"`).send(rows.map((row: unknown[]) => row.map(quote).join(',')).join('\r\n'));
    } catch (error) { return failure(reply, error); }
  });

  app.get(`${base}/account`, { preHandler: readGuards }, async (request) => {
    const access = await resolveStudyForgeAccess(actor(request), tenant(request));
    const usage = await db.execute(sql`SELECT generation_count,quiz_attempt_count,period_start FROM studyforge_usage_counters WHERE tenant_id=${tenant(request)} AND user_id=${actor(request)} AND period_start=date_trunc('month',CURRENT_DATE)::date`);
    return { plan: access, usage: camel(usage.rows[0] ?? { generation_count: 0, quiz_attempt_count: 0, period_start: new Date().toISOString().slice(0, 7) + '-01' }), billingAuthority: 'OperatorOS', childCheckoutAvailable: false };
  });

  app.get(`${base}/admin/stats`, { preHandler: adminGuards }, async (request) => {
    const result = await db.execute(sql`SELECT count(DISTINCT user_id)::int AS learners,count(*) FILTER (WHERE deleted_at IS NULL)::int AS study_sets,count(*) FILTER (WHERE status='active' AND deleted_at IS NULL)::int AS active_sets,COALESCE(avg(quality_score) FILTER (WHERE deleted_at IS NULL),0)::numeric(5,1) AS average_quality FROM studyforge_study_sets WHERE tenant_id=${tenant(request)}`);
    const activity = await db.execute(sql`SELECT COALESCE(sum(study_seconds),0)::int AS study_seconds,COALESCE(sum(cards_reviewed),0)::int AS cards_reviewed,COALESCE(sum(quiz_attempts),0)::int AS quiz_attempts FROM studyforge_daily_activity WHERE tenant_id=${tenant(request)}`);
    return { ...camel(result.rows[0]), ...camel(activity.rows[0]), authority: 'OperatorOS tenant admin' };
  });

  app.get(`${base}/platform/admin/stats`, { preHandler: [requireSuperAdmin] }, async () => {
    const result = await db.execute(sql`SELECT count(DISTINCT tenant_id)::int AS tenants,count(DISTINCT user_id)::int AS learners,count(*) FILTER (WHERE deleted_at IS NULL)::int AS study_sets FROM studyforge_study_sets`);
    return { ...camel(result.rows[0]), authority: 'OperatorOS platform admin' };
  });
}
