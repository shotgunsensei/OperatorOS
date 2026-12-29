process.env.SESSION_SECRET ||= 'operatoros-studyforge-phase33-db-test-v1';
process.env.NODE_ENV = 'test';
process.env.APP_ENV = 'test';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import { modules, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { ensureStudyForgeTables } from '../src/lib/studyforge-db-init.js';
import { ensureStudyForgePhase33Tables } from '../src/lib/studyforge-phase33-db-init.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

let app: ReturnType<typeof Fastify>;
let ownerA: Awaited<ReturnType<typeof createTestUser>>;
let ownerB: Awaited<ReturnType<typeof createTestUser>>;
let viewer: Awaited<ReturnType<typeof createTestUser>>;
let moduleRow: typeof modules.$inferSelect;
let createdModule = false;
let signToken: typeof import('../src/lib/auth.js').signToken;
let setId = '';
let detail: Record<string, any>;

function headers(user: typeof ownerA, tenantId: string) {
  return {
    authorization: `Bearer ${signToken({ userId: user.id, email: user.email, role: user.role, tokenVersion: user.tokenVersion, sessionType: 'platform' })}`,
    'x-tenant-id': tenantId,
  };
}

async function makeApp() {
  const instance = Fastify();
  await instance.register(cookie);
  const { registerStudyForgeRoutes } = await import('../src/routes/studyforge-routes.js');
  const { registerStudyForgePhase33Routes } = await import('../src/routes/studyforge-phase33-routes.js');
  await registerStudyForgeRoutes(instance);
  await registerStudyForgePhase33Routes(instance);
  await instance.ready();
  return instance;
}

async function cleanTenant(tenantId: string) {
  await db.execute(sql`DELETE FROM studyforge_session_card_reviews WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM studyforge_learning_sessions WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM studyforge_exam_countdowns WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM studyforge_short_answers WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM studyforge_daily_activity WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM studyforge_generation_reservations WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM studyforge_usage_counters WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM studyforge_card_progress WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM studyforge_quiz_attempts WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM studyforge_study_sets WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM studyforge_cards WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM studyforge_questions WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM studyforge_plan_sessions WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM studyforge_decks WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM studyforge_quizzes WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM studyforge_plans WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM studyforge_generations WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM studyforge_sources WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM studyforge_subjects WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM studyforge_folders WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM studyforge_preferences WHERE tenant_id=${tenantId}`);
  await db.execute(sql`DELETE FROM shared_usage_events WHERE tenant_id=${tenantId} AND module_id=${moduleRow.id}`);
  await db.execute(sql`DELETE FROM shared_activity_events WHERE tenant_id=${tenantId} AND module_id=${moduleRow.id}`);
  await db.execute(sql`DELETE FROM shared_idempotency_keys WHERE tenant_id=${tenantId} AND module_id=${moduleRow.id}`);
}

function setPayload(title: string, key: string) {
  return {
    title,
    course: 'BIO-201',
    notes: 'Mitochondria generate ATP through oxidative phosphorylation. Cells use ATP as an energy carrier. Glycolysis occurs in the cytoplasm and produces pyruvate. Oxygen accepts electrons at the end of the transport chain.',
    difficulty: 'medium',
    examDate: '2026-09-01',
    generationMode: 'deterministic',
    idempotencyKey: key,
  };
}

async function withUnavailableAiProvider<T>(action: () => Promise<T>): Promise<T> {
  const previousNodeEnv = process.env.NODE_ENV;
  const previousAppEnv = process.env.APP_ENV;
  const previousApiKey = process.env.OPENAI_API_KEY;
  const previousDeterministicProviderMode = process.env.OPERATOROS_DETERMINISTIC_PROVIDER_MODE;
  process.env.NODE_ENV = 'production';
  process.env.APP_ENV = 'production';
  delete process.env.OPENAI_API_KEY;
  delete process.env.OPERATOROS_DETERMINISTIC_PROVIDER_MODE;
  try {
    return await action();
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previousNodeEnv;
    if (previousAppEnv === undefined) delete process.env.APP_ENV; else process.env.APP_ENV = previousAppEnv;
    if (previousApiKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previousApiKey;
    if (previousDeterministicProviderMode === undefined) delete process.env.OPERATOROS_DETERMINISTIC_PROVIDER_MODE; else process.env.OPERATOROS_DETERMINISTIC_PROVIDER_MODE = previousDeterministicProviderMode;
  }
}

before(async () => {
  await ensureSchemaReady();
  await ensureStudyForgeTables();
  await ensureStudyForgePhase33Tables();
  ({ signToken } = await import('../src/lib/auth.js'));
  ownerA = await createTestUser();
  ownerB = await createTestUser();
  viewer = await createTestUser();
  const [existing] = await db.select().from(modules).where(eq(modules.slug, 'studyforge-ai')).limit(1);
  moduleRow = existing ?? await createTestModule('studyforge-ai');
  createdModule = !existing;
  await db.insert(tenantModules).values([
    { tenantId: ownerA.currentTenantId, moduleId: moduleRow.id, status: 'enabled', source: 'admin', allowAllMembers: true, metadata: { features: { studyforgePlan: 'pro', studyforgeMonthlyGenerations: 100 } } },
    { tenantId: ownerB.currentTenantId, moduleId: moduleRow.id, status: 'enabled', source: 'admin', allowAllMembers: true, metadata: { features: { studyforgePlan: 'free' } } },
  ]);
  await db.insert(tenantUsers).values({ tenantId: ownerA.currentTenantId, userId: viewer.id, role: 'member' });
  await db.insert(tenantUserModuleAccess).values({ tenantId: ownerA.currentTenantId, userId: viewer.id, moduleId: moduleRow.id, accessLevel: 'viewer' });
  app = await makeApp();
});

after(async () => {
  if (app) await app.close();
  if (ownerA && moduleRow) await cleanTenant(ownerA.currentTenantId);
  if (ownerB && moduleRow) await cleanTenant(ownerB.currentTenantId);
  if (moduleRow) {
    await db.delete(tenantUserModuleAccess).where(eq(tenantUserModuleAccess.moduleId, moduleRow.id));
    await db.delete(tenantModules).where(eq(tenantModules.moduleId, moduleRow.id));
  }
  for (const user of [viewer, ownerA, ownerB]) if (user) await cleanupUser(user.id);
  if (createdModule && moduleRow) await cleanupModule(moduleRow.id);
});

test('Phase 33 requires OperatorOS authentication, trusted tenant scope, and write authority', async () => {
  const anonymous = await app.inject({ method: 'GET', url: '/v1/modules/studyforge-ai/dashboard' });
  assert.equal(anonymous.statusCode, 401, anonymous.body);
  const override = await app.inject({ method: 'POST', url: '/v1/modules/studyforge-ai/study-sets', headers: headers(ownerA, ownerA.currentTenantId), payload: { ...setPayload('Rejected', 'phase33-rejected-tenant-0001'), tenantId: ownerB.currentTenantId } });
  assert.equal(override.statusCode, 400, override.body);
  const setId = randomUUID();
  const folderId = randomUUID();
  const sessionId = randomUUID();
  const cardId = randomUUID();
  const planSessionId = randomUUID();
  const countdownId = randomUUID();
  for (const request of [
    { method: 'PUT', url: '/v1/modules/studyforge-ai/preferences', payload: {} },
    { method: 'POST', url: '/v1/modules/studyforge-ai/folders', payload: {} },
    { method: 'PATCH', url: `/v1/modules/studyforge-ai/folders/${folderId}`, payload: {} },
    { method: 'DELETE', url: `/v1/modules/studyforge-ai/folders/${folderId}`, payload: undefined },
    { method: 'POST', url: '/v1/modules/studyforge-ai/study-sets', payload: setPayload('Viewer rejected', 'phase33-viewer-rejected-0001') },
    { method: 'PATCH', url: `/v1/modules/studyforge-ai/study-sets/${setId}`, payload: { expectedVersion: 1, status: 'archived' } },
    { method: 'DELETE', url: `/v1/modules/studyforge-ai/study-sets/${setId}`, payload: undefined },
    { method: 'POST', url: `/v1/modules/studyforge-ai/study-sets/${setId}/quiz-attempts`, payload: { answers: [], idempotencyKey: 'phase33-viewer-quiz-0001' } },
    { method: 'POST', url: `/v1/modules/studyforge-ai/study-sets/${setId}/flashcard-sessions`, payload: { idempotencyKey: 'phase33-viewer-session-0001' } },
    { method: 'PATCH', url: `/v1/modules/studyforge-ai/flashcards/${cardId}/status`, payload: { status: 'known' } },
    { method: 'POST', url: `/v1/modules/studyforge-ai/flashcard-sessions/${sessionId}/cards/${cardId}`, payload: { state: 'known', clientMutationId: 'phase33-viewer-review-0001' } },
    { method: 'PATCH', url: `/v1/modules/studyforge-ai/flashcard-sessions/${sessionId}/complete`, payload: { durationSeconds: 60 } },
    { method: 'PATCH', url: `/v1/modules/studyforge-ai/study-sets/${setId}/plan-sessions/${planSessionId}/complete`, payload: { completed: true } },
    { method: 'POST', url: '/v1/modules/studyforge-ai/exam-countdowns', payload: {} },
    { method: 'DELETE', url: `/v1/modules/studyforge-ai/exam-countdowns/${countdownId}`, payload: undefined },
  ]) {
    const response = await app.inject({ method: request.method, url: request.url, headers: headers(viewer, ownerA.currentTenantId), ...(request.payload === undefined ? {} : { payload: request.payload }) });
    assert.equal(response.statusCode, 403, response.body);
  }
});

test('notes create every persisted artifact atomically and idempotent replay reuses the business row', async () => {
  const payload = setPayload('Cell Energy Mastery', 'phase33-complete-set-0001');
  const created = await app.inject({ method: 'POST', url: '/v1/modules/studyforge-ai/study-sets', headers: headers(ownerA, ownerA.currentTenantId), payload });
  assert.equal(created.statusCode, 201, created.body);
  setId = created.json().set.id;
  const replay = await app.inject({ method: 'POST', url: '/v1/modules/studyforge-ai/study-sets', headers: headers(ownerA, ownerA.currentTenantId), payload });
  assert.equal(replay.statusCode, 200, replay.body);
  assert.equal(replay.json().replayed, true);
  assert.equal(replay.json().set.id, setId);

  const stored = await db.execute(sql`SELECT
    (SELECT count(*) FROM studyforge_study_sets WHERE tenant_id=${ownerA.currentTenantId})::int AS sets,
    (SELECT count(*) FROM studyforge_generations WHERE tenant_id=${ownerA.currentTenantId} AND generation_type='complete_set')::int AS generations,
    (SELECT count(*) FROM studyforge_decks WHERE tenant_id=${ownerA.currentTenantId})::int AS decks,
    (SELECT count(*) FROM studyforge_quizzes WHERE tenant_id=${ownerA.currentTenantId})::int AS quizzes,
    (SELECT count(*) FROM studyforge_plans WHERE tenant_id=${ownerA.currentTenantId})::int AS plans,
    (SELECT count(*) FROM shared_usage_events WHERE tenant_id=${ownerA.currentTenantId} AND module_id=${moduleRow.id} AND operation='studyforge.complete_generation')::int AS usage_events`);
  assert.deepEqual({
    sets: Number(stored.rows[0].sets), generations: Number(stored.rows[0].generations),
    decks: Number(stored.rows[0].decks), quizzes: Number(stored.rows[0].quizzes),
    plans: Number(stored.rows[0].plans), usageEvents: Number(stored.rows[0].usage_events),
  }, { sets: 1, generations: 1, decks: 1, quizzes: 1, plans: 1, usageEvents: 1 });

  const response = await app.inject({ method: 'GET', url: `/v1/modules/studyforge-ai/study-sets/${setId}`, headers: headers(ownerA, ownerA.currentTenantId) });
  assert.equal(response.statusCode, 200, response.body);
  detail = response.json();
  assert.ok(detail.summary.includes('Mitochondria'));
  assert.ok(detail.keyTerms.length > 0);
  assert.ok(detail.cards.length > 0);
  assert.ok(detail.questions.length > 0);
  assert.ok(detail.shortAnswers.length > 0);
  assert.ok(detail.reviewSheet.sections.length > 0);
  assert.ok(detail.studyPlan.length > 0);
  assert.equal(detail.generationProvenance.effectiveMode, 'deterministic');
});

test('quiz, flashcard, and plan sessions persist review/history exactly once', async () => {
  const answers = detail.questions.map((question: Record<string, any>) => ({ questionId: question.id, selectedIndex: 0 }));
  const quizPayload = { answers, idempotencyKey: 'phase33-quiz-attempt-0001' };
  const quiz = await app.inject({ method: 'POST', url: `/v1/modules/studyforge-ai/study-sets/${setId}/quiz-attempts`, headers: headers(ownerA, ownerA.currentTenantId), payload: quizPayload });
  assert.equal(quiz.statusCode, 201, quiz.body);
  assert.equal(quiz.json().attempt.reviewJson.length, detail.questions.length);
  const quizReplay = await app.inject({ method: 'POST', url: `/v1/modules/studyforge-ai/study-sets/${setId}/quiz-attempts`, headers: headers(ownerA, ownerA.currentTenantId), payload: quizPayload });
  assert.equal(quizReplay.statusCode, 200, quizReplay.body);
  assert.equal(quizReplay.json().replayed, true);
  const receiptUrl=`/v1/modules/studyforge-ai/study-sets/${setId}/quiz-attempts/receipt?idempotencyKey=${quizPayload.idempotencyKey}`;
  const quizReceipt=await app.inject({method:'GET',url:receiptUrl,headers:headers(ownerA,ownerA.currentTenantId)});
  assert.equal(quizReceipt.statusCode,200,quizReceipt.body);assert.equal(quizReceipt.headers['cache-control'],'no-store');
  assert.equal(quizReceipt.json().studySetId,setId);assert.equal(quizReceipt.json().attempt.id,quiz.json().attempt.id);
  assert.deepEqual(quizReceipt.json().attempt.reviewJson,quiz.json().attempt.reviewJson);
  assert.equal((await app.inject({method:'GET',url:receiptUrl.replace(quizPayload.idempotencyKey,'phase33-quiz-receipt-absent'),headers:headers(ownerA,ownerA.currentTenantId)})).statusCode,404);
  assert.equal((await app.inject({method:'GET',url:receiptUrl,headers:headers(viewer,ownerA.currentTenantId)})).statusCode,404);
  assert.equal((await app.inject({method:'GET',url:receiptUrl,headers:headers(ownerB,ownerB.currentTenantId)})).statusCode,404);


  const remediationUrl=`/v1/modules/studyforge-ai/study-sets/${setId}/quiz-attempts/${quizReceipt.json().attempt.id}/remediation`;
  const remediation=await app.inject({method:'GET',url:remediationUrl,headers:headers(ownerA,ownerA.currentTenantId)});
  assert.equal(remediation.statusCode,200,remediation.body);assert.equal(remediation.json().session,null);
  assert.equal(remediation.json().missedCount,quizReceipt.json().attempt.totalCount-quizReceipt.json().attempt.correctCount);
  assert.equal((await app.inject({method:'GET',url:remediationUrl,headers:headers(ownerB,ownerB.currentTenantId)})).statusCode,404);
  assert.equal((await app.inject({method:'PUT',url:remediationUrl,headers:headers(viewer,ownerA.currentTenantId),payload:{confirmed:true,scheduledFor:'2028-01-20'}})).statusCode,403);
  const remediationCommand={confirmed:true,scheduledFor:'2028-01-20'};
  const createPractice=()=>app.inject({method:'PUT',url:remediationUrl,headers:headers(ownerA,ownerA.currentTenantId),payload:remediationCommand});
  const plannedPractice=await Promise.all([createPractice(),createPractice()]);
  assert.deepEqual(plannedPractice.map(r=>r.statusCode).sort(),[200,201],plannedPractice.map(r=>r.body).join(' '));
  assert.equal(plannedPractice[0].json().session.id,plannedPractice[1].json().session.id);
  assert.equal(plannedPractice[0].json().session.completedAt,null);
  const readPractice=await app.inject({method:'GET',url:remediationUrl,headers:headers(ownerA,ownerA.currentTenantId)});
  assert.deepEqual(readPractice.json().session,plannedPractice[0].json().session);
  assert.match(readPractice.json().session.focus,/Recall and explain the missed questions/);
  const retryOtherDate=await app.inject({method:'PUT',url:remediationUrl,headers:headers(ownerA,ownerA.currentTenantId),payload:{...remediationCommand,scheduledFor:'2028-02-01'}});
  assert.equal(retryOtherDate.statusCode,200);assert.deepEqual(retryOtherDate.json().session,readPractice.json().session);
  const countRemediation=await db.execute(sql`SELECT count(*)::int AS n FROM studyforge_plan_sessions WHERE tenant_id=${ownerA.currentTenantId} AND id=${readPractice.json().sessionId}`);
  assert.equal(Number(countRemediation.rows[0].n),1);

  const started = await app.inject({ method: 'POST', url: `/v1/modules/studyforge-ai/study-sets/${setId}/flashcard-sessions`, headers: headers(ownerA, ownerA.currentTenantId), payload: { idempotencyKey: 'phase33-flash-session-0001' } });
  assert.equal(started.statusCode, 201, started.body);
  const sessionId = started.json().id;
  const reviewPayload = { state: 'known', clientMutationId: 'phase33-flash-review-0001' };
  const reviewed = await app.inject({ method: 'POST', url: `/v1/modules/studyforge-ai/flashcard-sessions/${sessionId}/cards/${detail.cards[0].id}`, headers: headers(ownerA, ownerA.currentTenantId), payload: reviewPayload });
  assert.equal(reviewed.statusCode, 200, reviewed.body);
  const reviewReplay = await app.inject({ method: 'POST', url: `/v1/modules/studyforge-ai/flashcard-sessions/${sessionId}/cards/${detail.cards[0].id}`, headers: headers(ownerA, ownerA.currentTenantId), payload: reviewPayload });
  assert.equal(reviewReplay.statusCode, 200, reviewReplay.body);
  assert.equal(reviewReplay.json().replayed, true);
  const readSession=await app.inject({method:'GET',url:`/v1/modules/studyforge-ai/flashcard-sessions/${sessionId}`,headers:headers(ownerA,ownerA.currentTenantId)});
  assert.equal(readSession.statusCode,200,readSession.body);
  assert.equal(readSession.headers['cache-control'],'no-store');
  assert.equal(readSession.json().session.cardsSeen,1);
  assert.equal(readSession.json().session.clientMutationId,'phase33-flash-session-0001');
  assert.equal(readSession.json().reviews.length,1);
  assert.equal(readSession.json().reviews[0].clientMutationId,reviewPayload.clientMutationId);
  assert.equal(readSession.json().reviews[0].cardId,detail.cards[0].id);
  assert.equal((await app.inject({method:'GET',url:`/v1/modules/studyforge-ai/flashcard-sessions/${sessionId}`,headers:headers(viewer,ownerA.currentTenantId)})).statusCode,404);
  assert.equal((await app.inject({method:'GET',url:`/v1/modules/studyforge-ai/flashcard-sessions/${sessionId}`,headers:headers(ownerB,ownerB.currentTenantId)})).statusCode,404);

  const openSessionUrl=`/v1/modules/studyforge-ai/study-sets/${setId}/flashcard-sessions/open`;
  const remoteResume=await app.inject({method:'GET',url:openSessionUrl,headers:headers(ownerA,ownerA.currentTenantId)});
  assert.equal(remoteResume.statusCode,200,remoteResume.body);assert.equal(remoteResume.headers['cache-control'],'no-store');
  assert.equal(remoteResume.json().studySetId,setId);assert.equal(remoteResume.json().sessions.length,1);
  assert.equal(remoteResume.json().sessions[0].id,sessionId);assert.equal(remoteResume.json().sessions[0].cardsSeen,1);
  assert.equal(remoteResume.json().sessions[0].tenantId,ownerA.currentTenantId);assert.equal(remoteResume.json().sessions[0].userId,ownerA.id);
  assert.equal((await app.inject({method:'GET',url:openSessionUrl,headers:headers(viewer,ownerA.currentTenantId)})).statusCode,404);
  assert.equal((await app.inject({method:'GET',url:openSessionUrl,headers:headers(ownerB,ownerB.currentTenantId)})).statusCode,404);
  for (let replay = 0; replay < 2; replay += 1) {
    const completed = await app.inject({ method: 'PATCH', url: `/v1/modules/studyforge-ai/flashcard-sessions/${sessionId}/complete`, headers: headers(ownerA, ownerA.currentTenantId), payload: { durationSeconds: 120 } });
    assert.equal(completed.statusCode, 200, completed.body);
  }
  for (let replay = 0; replay < 2; replay += 1) {
    const completed = await app.inject({ method: 'PATCH', url: `/v1/modules/studyforge-ai/study-sets/${setId}/plan-sessions/${detail.studyPlan[0].id}/complete`, headers: headers(ownerA, ownerA.currentTenantId), payload: { completed: true } });
    assert.equal(completed.statusCode, 200, completed.body);
  }
  const closedSession=await app.inject({method:'GET',url:`/v1/modules/studyforge-ai/flashcard-sessions/${sessionId}`,headers:headers(ownerA,ownerA.currentTenantId)});
  assert.equal(closedSession.statusCode,200,closedSession.body);assert.ok(closedSession.json().session.completedAt);assert.equal(closedSession.json().session.durationSeconds,120);assert.equal(closedSession.json().reviews.length,1);
  assert.deepEqual((await app.inject({method:'GET',url:openSessionUrl,headers:headers(ownerA,ownerA.currentTenantId)})).json().sessions,[]);
  const daily = await db.execute(sql`SELECT study_seconds,cards_reviewed,quiz_attempts,sessions_completed FROM studyforge_daily_activity WHERE tenant_id=${ownerA.currentTenantId} AND user_id=${ownerA.id}`);
  assert.equal(daily.rows.length, 1);
  assert.equal(Number(daily.rows[0].cards_reviewed), 1);
  assert.equal(Number(daily.rows[0].quiz_attempts), 1);
  assert.equal(Number(daily.rows[0].sessions_completed), 3);
  assert.equal(Number(daily.rows[0].study_seconds), 120 + Number(detail.studyPlan[0].estimatedMinutes) * 60);
  const planPath=`/v1/modules/studyforge-ai/study-sets/${setId}/plan-sessions/${detail.studyPlan[0].id}`,own=headers(ownerA,ownerA.currentTenantId);
  const planRead=await app.inject({method:'GET',url:planPath,headers:own});
  assert.equal(planRead.statusCode,200,planRead.body);assert.equal(planRead.headers['cache-control'],'no-store');
  const saved=planRead.json().session;assert.equal(planRead.json().studySetId,setId);assert.equal(saved.completedByUserId,ownerA.id);
  assert.equal((await app.inject({method:'GET',url:planPath,headers:headers(ownerB,ownerB.currentTenantId)})).statusCode,404);
  assert.equal((await app.inject({method:'PATCH',url:planPath+'/complete',headers:own,payload:{completed:false,expectedVersion:saved.version-1}})).statusCode,409);
  const reopened=await app.inject({method:'PATCH',url:planPath+'/complete',headers:own,payload:{completed:false,expectedVersion:saved.version}});
  assert.equal(reopened.statusCode,200,reopened.body);assert.equal(reopened.json().completedAt,null);assert.equal(reopened.json().version,saved.version+1);
  assert.equal((await app.inject({method:'PATCH',url:planPath+'/complete',headers:own,payload:{completed:true,expectedVersion:saved.version}})).statusCode,409);
  const reclosed=await app.inject({method:'PATCH',url:planPath+'/complete',headers:own,payload:{completed:true,expectedVersion:saved.version+1}});
  assert.equal(reclosed.statusCode,200,reclosed.body);assert.equal(reclosed.json().version,saved.version+2);
  const same=await db.execute(sql`SELECT study_seconds,sessions_completed FROM studyforge_daily_activity WHERE tenant_id=${ownerA.currentTenantId} AND user_id=${ownerA.id}`);
  assert.equal(Number(same.rows[0].study_seconds),Number(daily.rows[0].study_seconds));assert.equal(Number(same.rows[0].sessions_completed),3);
  const personalId=randomUUID(),personalPath=`/v1/modules/studyforge-ai/study-sets/${setId}/plan-sessions/${personalId}`;
  const planned={title:'Practice final recall',focus:'Work through the actual saved notes without looking at the answer key.',scheduledFor:'2028-01-15',estimatedMinutes:25};
  const plannedResult=await app.inject({method:'PUT',url:personalPath+'/planned',headers:own,payload:planned});
  assert.equal(plannedResult.statusCode,201,plannedResult.body);
  assert.equal(plannedResult.json().session.completedAt,null);
  assert.ok(plannedResult.json().session.position>detail.studyPlan.at(-1).position);
  const replayPlanned=await app.inject({method:'PUT',url:personalPath+'/planned',headers:own,payload:planned});
  assert.equal(replayPlanned.statusCode,200,replayPlanned.body);assert.deepEqual(replayPlanned.json(),plannedResult.json());
  const invalidReplay=await app.inject({method:'PUT',url:personalPath+'/planned',headers:own,payload:{...planned,estimatedMinutes:30}});
  assert.equal(invalidReplay.statusCode,409);
  const revisedPersonal={...planned,expectedVersion:1,estimatedMinutes:35,scheduledFor:null};
  const schedule=await app.inject({method:'PATCH',url:personalPath+'/schedule',headers:own,payload:revisedPersonal});
  assert.equal(schedule.statusCode,200,schedule.body);
  assert.equal(schedule.json().session.estimatedMinutes,35);assert.equal(schedule.json().session.scheduledFor,null);
  assert.equal((await app.inject({method:'PATCH',url:personalPath+'/schedule',headers:own,payload:revisedPersonal})).statusCode,409);
  assert.equal((await app.inject({method:'PUT',url:personalPath+'/planned',headers:headers(viewer,ownerA.currentTenantId),payload:planned})).statusCode,403);
  assert.equal((await app.inject({method:'PUT',url:personalPath+'/planned',headers:headers(ownerB,ownerB.currentTenantId),payload:planned})).statusCode,404);
  const batchBase=`/v1/modules/studyforge-ai/study-sets/${setId}/plan-sessions`,batchPath=batchBase+'/reschedule-batch';
  const added=[];
  for(const n of [1,2]){
    const id=randomUUID(),res=await app.inject({method:'PUT',url:batchBase+'/'+id+'/planned',headers:own,payload:{...planned,title:'Synthetic cohort '+n,scheduledFor:'2028-01-1'+n}});
    assert.equal(res.statusCode,201,res.body);added.push(res.json().session);
  }
  const entries=added.map((r:any,i:number)=>({sessionId:r.id,expectedVersion:r.version,originalDate:String(r.scheduledFor).slice(0,10),nextDate:'2028-01-2'+(i+1)}));
  const payload={confirmed:true,entries};
  assert.equal((await app.inject({method:'PUT',url:batchPath,headers:headers(viewer,ownerA.currentTenantId),payload})).statusCode,403);
  assert.equal((await app.inject({method:'PUT',url:batchPath,headers:headers(ownerB,ownerB.currentTenantId),payload})).statusCode,404);
  assert.equal((await app.inject({method:'PUT',url:batchPath,headers:own,payload:{...payload,entries:[entries[0],{...entries[1],expectedVersion:99}]}})).statusCode,409);
  const unchangedBatch=await app.inject({method:'GET',url:batchBase+'/'+entries[0].sessionId,headers:own});assert.equal(unchangedBatch.json().session.version,entries[0].expectedVersion);
  const shifted=await app.inject({method:'PUT',url:batchPath,headers:own,payload});assert.equal(shifted.statusCode,200,shifted.body);
  for(const [i,row] of shifted.json().sessions.entries()){
    assert.equal(row.scheduledFor,entries[i].nextDate);assert.equal(row.version,entries[i].expectedVersion+1);
    assert.equal(row.title,added[i].title);assert.equal(row.focus,added[i].focus);assert.equal(row.estimatedMinutes,added[i].estimatedMinutes);assert.equal(row.position,added[i].position);
  }
  assert.equal((await app.inject({method:'PUT',url:batchPath,headers:own,payload})).statusCode,409);
  const verifiedBatch=await app.inject({method:'POST',url:batchPath+'/verify',headers:own,payload});assert.equal(verifiedBatch.statusCode,200,verifiedBatch.body);assert.deepEqual(verifiedBatch.json().sessions,shifted.json().sessions);assert.equal(verifiedBatch.json().verifiedCurrentDates,true);
  const unchangedActivity=await db.execute(sql`SELECT study_seconds,sessions_completed FROM studyforge_daily_activity WHERE tenant_id=${ownerA.currentTenantId} AND user_id=${ownerA.id}`);
  assert.equal(Number(unchangedActivity.rows[0].study_seconds),Number(daily.rows[0].study_seconds));assert.equal(Number(unchangedActivity.rows[0].sessions_completed),3);
  assert.equal((await app.inject({method:'PATCH',url:planPath+'/schedule',headers:own,payload:{...planned,expectedVersion:reclosed.json().version}})).statusCode,409);
  const personalCompletion=await app.inject({method:'PATCH',url:personalPath+'/complete',headers:own,payload:{completed:true,expectedVersion:2}});
  assert.equal(personalCompletion.statusCode,200,personalCompletion.body);
  const afterPractice=await db.execute(sql`SELECT study_seconds,sessions_completed FROM studyforge_daily_activity WHERE tenant_id=${ownerA.currentTenantId} AND user_id=${ownerA.id}`);
  assert.equal(Number(afterPractice.rows[0].study_seconds),Number(daily.rows[0].study_seconds)+35*60);assert.equal(Number(afterPractice.rows[0].sessions_completed),4);
  assert.equal((await app.inject({method:'PATCH',url:personalPath+'/schedule',headers:own,payload:{...revisedPersonal,expectedVersion:3}})).statusCode,409);
  const progressUrl=remediationUrl+'/progress';
  assert.equal((await app.inject({method:'GET',url:progressUrl,headers:headers(ownerB,ownerB.currentTenantId)})).statusCode,404);
  assert.equal((await app.inject({method:'GET',url:progressUrl,headers:own})).json().state,'practice-not-completed');
  const roundBase=`/v1/modules/studyforge-ai/study-sets/${setId}/flashcard-sessions`;
  const nextRound=await app.inject({method:'POST',url:roundBase,headers:own,payload:{idempotencyKey:'phase33-flashcard-review-round-0001'}});
  assert.equal(nextRound.statusCode,201,nextRound.body);const roundId=nextRound.json().id;
  const reviewPlan=roundBase+'/'+roundId+'/review-plan',roundApi=`/v1/modules/studyforge-ai/flashcard-sessions/${roundId}`;
  assert.equal((await app.inject({method:'GET',url:reviewPlan,headers:own})).statusCode,409);
  for(const [i,state] of ['learning','known'].entries()){
    const rating=await app.inject({method:'POST',url:roundApi+'/cards/'+detail.cards[0].id,headers:own,payload:{state,clientMutationId:'phase33-flash-review-plan-'+i+'-0001'}});
    assert.equal(rating.statusCode,200,rating.body);
  }
  const completedRound=await app.inject({method:'PATCH',url:roundApi+'/complete',headers:own,payload:{durationSeconds:25}});
  assert.equal(completedRound.statusCode,200,completedRound.body);
  const completedList=await app.inject({method:'GET',url:roundBase+'/completed',headers:own});assert.equal(completedList.statusCode,200,completedList.body);
  assert.ok(completedList.json().sessions.some((r:any)=>r.id===roundId&&r.cardsLearning===1&&r.cardsKnown===1));
  const activityBeforePlan=await db.execute(sql`SELECT study_seconds,cards_reviewed,quiz_attempts,sessions_completed FROM studyforge_daily_activity WHERE tenant_id=${ownerA.currentTenantId} AND user_id=${ownerA.id}`);
  const preview=await app.inject({method:'GET',url:reviewPlan,headers:own});assert.equal(preview.statusCode,200,preview.body);
  assert.equal(preview.json().cards.length,1);assert.equal(preview.json().cards[0].id,detail.cards[0].id);assert.equal(preview.json().cards[0].alsoMarkedKnown,true);assert.equal(preview.json().session,null);
  assert.equal((await app.inject({method:'GET',url:reviewPlan,headers:headers(ownerB,ownerB.currentTenantId)})).statusCode,404);
  const createFollowup={confirmed:true,expectedDigest:preview.json().digest,scheduledFor:'2028-04-01'};
  assert.equal((await app.inject({method:'PUT',url:reviewPlan,headers:headers(viewer,ownerA.currentTenantId),payload:createFollowup})).statusCode,403);
  assert.equal((await app.inject({method:'PUT',url:reviewPlan,headers:own,payload:{...createFollowup,expectedDigest:'0'.repeat(64)}})).statusCode,409);
  const reviewPlanned=await Promise.all([0,1].map(()=>app.inject({method:'PUT',url:reviewPlan,headers:own,payload:createFollowup})));
  assert.ok(reviewPlanned.every(r=>r.statusCode===200),reviewPlanned.map(r=>r.body).join('\n'));
  assert.deepEqual(reviewPlanned[0].json().session,reviewPlanned[1].json().session);assert.equal(reviewPlanned[0].json().session.completedAt,null);assert.match(reviewPlanned[0].json().session.focus,/marked learning at least once/);
  assert.deepEqual((await app.inject({method:'GET',url:reviewPlan,headers:own})).json().session,reviewPlanned[0].json().session);
  assert.deepEqual((await db.execute(sql`SELECT study_seconds,cards_reviewed,quiz_attempts,sessions_completed FROM studyforge_daily_activity WHERE tenant_id=${ownerA.currentTenantId} AND user_id=${ownerA.id}`)).rows,activityBeforePlan.rows);

  const remediationCompletion=`/v1/modules/studyforge-ai/study-sets/${setId}/plan-sessions/${readPractice.json().sessionId}/complete`;
  const recordedPractice=await app.inject({method:'PATCH',url:remediationCompletion,headers:own,payload:{completed:true,expectedVersion:1}});
  assert.equal(recordedPractice.statusCode,200,recordedPractice.body);
  const awaiting=await app.inject({method:'GET',url:progressUrl,headers:own});assert.equal(awaiting.statusCode,200,awaiting.body);assert.equal(awaiting.json().state,'awaiting-reassessment');
  const laterAnswers=quizReceipt.json().attempt.reviewJson.map((r:any)=>({questionId:r.questionId,selectedIndex:r.correctIndex}));
  const subsequent=await app.inject({method:'POST',url:`/v1/modules/studyforge-ai/study-sets/${setId}/quiz-attempts`,headers:own,payload:{answers:laterAnswers,idempotencyKey:'phase33-reassessment-0001'}});
  assert.equal(subsequent.statusCode,201,subsequent.body);
  const activityBeforeComparison=await db.execute(sql`SELECT study_seconds,quiz_attempts,sessions_completed FROM studyforge_daily_activity WHERE tenant_id=${ownerA.currentTenantId} AND user_id=${ownerA.id}`);
  const progress=await app.inject({method:'GET',url:progressUrl,headers:own});assert.equal(progress.statusCode,200,progress.body);
  const comparison=progress.json();assert.equal(comparison.state,'reassessment-recorded');
  assert.equal(comparison.assessments[0].attemptId,subsequent.json().attempt.id);
  assert.equal(comparison.assessments[0].scorePercent,100);assert.equal(comparison.assessments[0].recoveredQuestionNumbers.length,comparison.originalMissedCount);assert.deepEqual(comparison.assessments[0].remainingQuestionNumbers,[]);
  assert.equal(comparison.originalScorePercent,quizReceipt.json().attempt.scorePercent);
  assert.deepEqual((await app.inject({method:'GET',url:receiptUrl,headers:own})).json().attempt,quizReceipt.json().attempt);
  const activityAfterComparison=await db.execute(sql`SELECT study_seconds,quiz_attempts,sessions_completed FROM studyforge_daily_activity WHERE tenant_id=${ownerA.currentTenantId} AND user_id=${ownerA.id}`);
  assert.deepEqual(activityAfterComparison.rows,activityBeforeComparison.rows);
  assert.equal((await app.inject({method:'PATCH',url:remediationCompletion,headers:own,payload:{completed:false,expectedVersion:2}})).statusCode,200);
  assert.equal((await app.inject({method:'GET',url:progressUrl,headers:own})).json().state,'practice-not-completed');



});

test('user/tenant isolation, plan projection, countdown, and export gates are enforced', async () => {
  const viewerRead = await app.inject({ method: 'GET', url: `/v1/modules/studyforge-ai/study-sets/${setId}`, headers: headers(viewer, ownerA.currentTenantId) });
  assert.equal(viewerRead.statusCode, 404, viewerRead.body);
  const tenantRead = await app.inject({ method: 'GET', url: `/v1/modules/studyforge-ai/study-sets/${setId}`, headers: headers(ownerB, ownerB.currentTenantId) });
  assert.equal(tenantRead.statusCode, 404, tenantRead.body);
  const account = await app.inject({ method: 'GET', url: '/v1/modules/studyforge-ai/account', headers: headers(ownerA, ownerA.currentTenantId) });
  assert.equal(account.statusCode, 200, account.body);
  assert.equal(account.json().plan.plan, 'pro');
  assert.equal(account.json().billingAuthority, 'OperatorOS');
  const countdown = await app.inject({ method: 'POST', url: '/v1/modules/studyforge-ai/exam-countdowns', headers: headers(ownerA, ownerA.currentTenantId), payload: { title: 'Certification', examDate: '2026-09-01', timeZone: 'America/New_York', studySetId: setId } });
  assert.equal(countdown.statusCode, 201, countdown.body);
  const countdownPath='/v1/modules/studyforge-ai/exam-countdowns/'+countdown.json().id;
  const ownCountdownHeaders=headers(ownerA,ownerA.currentTenantId);
  const currentCountdown=await app.inject({method:'GET',url:countdownPath,headers:ownCountdownHeaders});
  assert.equal(currentCountdown.statusCode,200,currentCountdown.body);
  assert.equal(currentCountdown.headers['cache-control'],'no-store');
  const {calendarDayInTimeZone}=await import('../src/lib/studyforge-phase33.js');
  const revisedCountdown={expectedVersion:currentCountdown.json().version,title:'Rescheduled certification',examDate:calendarDayInTimeZone(new Date(),'Pacific/Kiritimati'),timeZone:'Pacific/Kiritimati',studySetId:null};
  const changedCountdown=await app.inject({method:'PATCH',url:countdownPath,headers:ownCountdownHeaders,payload:revisedCountdown});
  assert.equal(changedCountdown.statusCode,200,changedCountdown.body);
  assert.equal(changedCountdown.json().daysRemaining,0);
  assert.equal(changedCountdown.json().studySetId,null);
  const listedCountdown=await app.inject({method:'GET',url:'/v1/modules/studyforge-ai/exam-countdowns',headers:ownCountdownHeaders});
  assert.equal(listedCountdown.json().countdowns.find((r:any)=>r.id===countdown.json().id).daysRemaining,0);
  assert.equal((await app.inject({method:'PATCH',url:countdownPath,headers:ownCountdownHeaders,payload:revisedCountdown})).statusCode,409);
  const linkedCountdown=await app.inject({method:'PATCH',url:countdownPath,headers:ownCountdownHeaders,payload:{...revisedCountdown,expectedVersion:changedCountdown.json().version,studySetId:setId}});
  assert.equal(linkedCountdown.statusCode,200,linkedCountdown.body);
  assert.equal(linkedCountdown.json().studySetId,setId);
  assert.equal((await app.inject({method:'GET',url:countdownPath,headers:headers(viewer,ownerA.currentTenantId)})).statusCode,404);
  assert.equal((await app.inject({method:'PATCH',url:countdownPath,headers:headers(viewer,ownerA.currentTenantId),payload:revisedCountdown})).statusCode,403);
  assert.equal((await app.inject({method:'PATCH',url:countdownPath,headers:headers(ownerB,ownerB.currentTenantId),payload:revisedCountdown})).statusCode,403);
  const csv = await app.inject({ method: 'GET', url: `/v1/modules/studyforge-ai/study-sets/${setId}/export?format=csv`, headers: headers(ownerA, ownerA.currentTenantId) });
  assert.equal(csv.statusCode, 200, csv.body);
  assert.match(csv.body, /short_answer/);
  const exportPath=`/v1/modules/studyforge-ai/study-sets/${setId}/export`,own=headers(ownerA,ownerA.currentTenantId);
  const current=(await app.inject({method:'GET',url:`/v1/modules/studyforge-ai/study-sets/${setId}`,headers:own})).json();
  const suffix='&expectedVersion='+current.version;
  const worksheet=await app.inject({method:'GET',url:exportPath+'?format=worksheet'+suffix,headers:own});
  assert.equal(worksheet.statusCode,200,worksheet.body);assert.match(String(worksheet.headers['content-disposition']),/worksheet[.]html/);assert.equal(worksheet.headers['cache-control'],'no-store');
  assert.match(worksheet.body,/Blank writing space/);assert.doesNotMatch(worksheet.body,/Saved answer:|Source excerpt:/);
  const key=await app.inject({method:'GET',url:exportPath+'?format=answer-key'+suffix,headers:own});assert.equal(key.statusCode,200,key.body);assert.match(key.body,/Saved answer:/);
  const sheet=await app.inject({method:'GET',url:exportPath+'?format=review-sheet'+suffix,headers:own});assert.equal(sheet.statusCode,200,sheet.body);assert.match(sheet.body,/Last-minute cram section/);
  assert.equal((await app.inject({method:'GET',url:exportPath+'?format=worksheet',headers:own})).statusCode,400);
  assert.equal((await app.inject({method:'GET',url:exportPath+'?format=worksheet&expectedVersion='+(current.version+1),headers:own})).statusCode,409);
  assert.equal((await app.inject({method:'GET',url:exportPath+'?format=answer-key'+suffix,headers:headers(ownerB,ownerB.currentTenantId)})).statusCode,404);

  const freeCountdown = await app.inject({ method: 'POST', url: '/v1/modules/studyforge-ai/exam-countdowns', headers: headers(ownerB, ownerB.currentTenantId), payload: { title: 'Blocked', examDate: '2026-09-01', timeZone: 'UTC' } });
  assert.equal(freeCountdown.statusCode, 403, freeCountdown.body);
});

test('free and concurrent generation limits fail closed without partial orphan rows', async () => {
  const freeSets: Record<string, any>[] = [];
  for (let index = 1; index <= 3; index += 1) {
    const response = await app.inject({ method: 'POST', url: '/v1/modules/studyforge-ai/study-sets', headers: headers(ownerB, ownerB.currentTenantId), payload: setPayload(`Free set ${index}`, `phase33-free-set-000${index}`) });
    assert.equal(response.statusCode, 201, response.body);
    freeSets.push(response.json().set);
  }
  const freeExport=await app.inject({method:'GET',url:`/v1/modules/studyforge-ai/study-sets/${freeSets[0].id}/export?format=worksheet&expectedVersion=${freeSets[0].version}`,headers:headers(ownerB,ownerB.currentTenantId)});assert.equal(freeExport.statusCode,403,freeExport.body);
  const blocked = await app.inject({ method: 'POST', url: '/v1/modules/studyforge-ai/study-sets', headers: headers(ownerB, ownerB.currentTenantId), payload: setPayload('Free set 4', 'phase33-free-set-0004') });
  assert.equal(blocked.statusCode, 402, blocked.body);
  const freeCounts = await db.execute(sql`SELECT (SELECT count(*) FROM studyforge_study_sets WHERE tenant_id=${ownerB.currentTenantId})::int AS sets,(SELECT count(*) FROM studyforge_generations WHERE tenant_id=${ownerB.currentTenantId})::int AS generations,(SELECT generation_count FROM studyforge_usage_counters WHERE tenant_id=${ownerB.currentTenantId} AND user_id=${ownerB.id})::int AS usage`);
  assert.deepEqual({ sets: Number(freeCounts.rows[0].sets), generations: Number(freeCounts.rows[0].generations), usage: Number(freeCounts.rows[0].usage) }, { sets: 3, generations: 3, usage: 3 });

  await db.update(tenantModules).set({ metadata: { features: { studyforgePlan: 'pro', studyforgeMonthlyGenerations: 2 } }, updatedAt: new Date() }).where(eq(tenantModules.tenantId, ownerA.currentTenantId));
  await db.execute(sql`UPDATE studyforge_usage_counters SET generation_count=1 WHERE tenant_id=${ownerA.currentTenantId} AND user_id=${ownerA.id}`);
  const concurrent = await Promise.all([
    app.inject({ method: 'POST', url: '/v1/modules/studyforge-ai/study-sets', headers: headers(ownerA, ownerA.currentTenantId), payload: setPayload('Concurrent A', 'phase33-concurrent-set-0001') }),
    app.inject({ method: 'POST', url: '/v1/modules/studyforge-ai/study-sets', headers: headers(ownerA, ownerA.currentTenantId), payload: setPayload('Concurrent B', 'phase33-concurrent-set-0002') }),
  ]);
  assert.deepEqual(concurrent.map((response) => response.statusCode).sort(), [201, 402]);
  const usage = await db.execute(sql`SELECT generation_count FROM studyforge_usage_counters WHERE tenant_id=${ownerA.currentTenantId} AND user_id=${ownerA.id}`);
  assert.equal(Number(usage.rows[0].generation_count), 2);

  await db.update(tenantModules).set({ metadata: { features: { studyforgePlan: 'free', studyforgeMonthlyGenerations: 100 } }, updatedAt: new Date() }).where(eq(tenantModules.tenantId, ownerB.currentTenantId));
  const archived = await app.inject({ method: 'PATCH', url: `/v1/modules/studyforge-ai/study-sets/${freeSets[0].id}`, headers: headers(ownerB, ownerB.currentTenantId), payload: { status: 'archived', expectedVersion: freeSets[0].version } });
  assert.equal(archived.statusCode, 200, archived.body);
  const replacement = await app.inject({ method: 'POST', url: '/v1/modules/studyforge-ai/study-sets', headers: headers(ownerB, ownerB.currentTenantId), payload: setPayload('Free replacement', 'phase33-free-replacement-0001') });
  assert.equal(replacement.statusCode, 201, replacement.body);
  const restoreBlocked = await app.inject({ method: 'PATCH', url: `/v1/modules/studyforge-ai/study-sets/${freeSets[0].id}`, headers: headers(ownerB, ownerB.currentTenantId), payload: { status: 'active', expectedVersion: archived.json().version } });
  assert.equal(restoreBlocked.statusCode, 402, restoreBlocked.body);
  assert.equal(restoreBlocked.json().code, 'STUDYFORGE_SET_LIMIT_REACHED');
  const removeArchived = await app.inject({ method: 'DELETE', url: `/v1/modules/studyforge-ai/study-sets/${freeSets[0].id}`, headers: headers(ownerB, ownerB.currentTenantId) });
  assert.equal(removeArchived.statusCode, 204, removeArchived.body);

  await db.update(tenantModules).set({ metadata: { features: { studyforgePlan: 'pro', studyforgeMonthlyGenerations: 10 } }, updatedAt: new Date() }).where(eq(tenantModules.tenantId, ownerA.currentTenantId));
  const beforeProviderFailure = await db.execute(sql`SELECT generation_count FROM studyforge_usage_counters WHERE tenant_id=${ownerA.currentTenantId} AND user_id=${ownerA.id}`);
  const unavailable = await withUnavailableAiProvider(() => app.inject({ method: 'POST', url: '/v1/modules/studyforge-ai/study-sets', headers: headers(ownerA, ownerA.currentTenantId), payload: { ...setPayload('Provider unavailable', 'phase33-provider-failure-0001'), generationMode: 'ai' } }));
  assert.equal(unavailable.statusCode, 503, unavailable.body);
  const afterProviderFailure = await db.execute(sql`SELECT generation_count FROM studyforge_usage_counters WHERE tenant_id=${ownerA.currentTenantId} AND user_id=${ownerA.id}`);
  assert.equal(Number(afterProviderFailure.rows[0].generation_count), Number(beforeProviderFailure.rows[0].generation_count));
  const leakedReservation = await db.execute(sql`SELECT count(*)::int AS count FROM studyforge_generation_reservations WHERE tenant_id=${ownerA.currentTenantId} AND user_id=${ownerA.id}`);
  assert.equal(Number(leakedReservation.rows[0].count), 0);

  await db.update(tenantModules).set({ metadata: { features: { studyforgePlan: 'pro', studyforgeMonthlyGenerations: 0 } }, updatedAt: new Date() }).where(eq(tenantModules.tenantId, ownerA.currentTenantId));
  await db.execute(sql`DELETE FROM studyforge_usage_counters WHERE tenant_id=${ownerA.currentTenantId} AND user_id=${ownerA.id}`);
  const zeroLimit = await withUnavailableAiProvider(() => app.inject({ method: 'POST', url: '/v1/modules/studyforge-ai/study-sets', headers: headers(ownerA, ownerA.currentTenantId), payload: { ...setPayload('Zero limit', 'phase33-zero-limit-0001'), generationMode: 'ai' } }));
  assert.equal(zeroLimit.statusCode, 402, zeroLimit.body);
  assert.equal(zeroLimit.json().code, 'STUDYFORGE_GENERATION_LIMIT_REACHED');
  const zeroRows = await db.execute(sql`SELECT (SELECT count(*) FROM studyforge_usage_counters WHERE tenant_id=${ownerA.currentTenantId} AND user_id=${ownerA.id})::int AS counters,(SELECT count(*) FROM studyforge_generation_reservations WHERE tenant_id=${ownerA.currentTenantId} AND user_id=${ownerA.id})::int AS reservations`);
  assert.deepEqual({ counters: Number(zeroRows.rows[0].counters), reservations: Number(zeroRows.rows[0].reservations) }, { counters: 0, reservations: 0 });
  await db.update(tenantModules).set({ metadata: { features: { studyforgePlan: 'pro', studyforgeMonthlyGenerations: 100 } }, updatedAt: new Date() }).where(eq(tenantModules.tenantId, ownerA.currentTenantId));
});

test('v42 seeds current-period generation counters from shared OperatorOS usage', async () => {
  await db.execute(sql`DELETE FROM studyforge_usage_counters WHERE tenant_id=${ownerA.currentTenantId} AND user_id=${ownerA.id}`);
  await db.execute(sql`INSERT INTO shared_usage_events(tenant_id,module_id,user_id,operation,units,unit_kind,idempotency_key,occurred_at) VALUES (${ownerA.currentTenantId},${moduleRow.id},${ownerA.id},'studyforge.ai_generation',2,'generation','phase33-backfill-fixture-0001',NOW())`);
  const expected = await db.execute(sql`SELECT COALESCE(sum(units),0)::int AS count FROM shared_usage_events WHERE tenant_id=${ownerA.currentTenantId} AND module_id=${moduleRow.id} AND user_id=${ownerA.id} AND operation IN ('studyforge.ai_generation','studyforge.complete_generation') AND occurred_at>=date_trunc('month',CURRENT_DATE)`);
  await ensureStudyForgePhase33Tables();
  const counter = await db.execute(sql`SELECT generation_count FROM studyforge_usage_counters WHERE tenant_id=${ownerA.currentTenantId} AND user_id=${ownerA.id} AND period_start=date_trunc('month',CURRENT_DATE)::date`);
  assert.equal(Number(counter.rows[0].generation_count), Number(expected.rows[0].count));
});

test('archive/restore and soft-delete cascade remove active generated outcomes without affecting another user', async () => {
  const current = await app.inject({ method: 'GET', url: `/v1/modules/studyforge-ai/study-sets/${setId}`, headers: headers(ownerA, ownerA.currentTenantId) });
  const archived = await app.inject({ method: 'PATCH', url: `/v1/modules/studyforge-ai/study-sets/${setId}`, headers: headers(ownerA, ownerA.currentTenantId), payload: { status: 'archived', expectedVersion: current.json().version } });
  assert.equal(archived.statusCode, 200, archived.body);
  const restored = await app.inject({ method: 'PATCH', url: `/v1/modules/studyforge-ai/study-sets/${setId}`, headers: headers(ownerA, ownerA.currentTenantId), payload: { status: 'active', expectedVersion: archived.json().version } });
  assert.equal(restored.statusCode, 200, restored.body);
  const own=headers(ownerA,ownerA.currentTenantId),folderRoot='/v1/modules/studyforge-ai/folders',organize='/v1/modules/studyforge-ai/study-sets/organize';
  const folder=await app.inject({method:'POST',url:folderRoot,headers:own,payload:{name:'Project review'}});
  assert.equal(folder.statusCode,201,folder.body);
  const library=(await app.inject({method:'GET',url:'/v1/modules/studyforge-ai/study-sets?status=all',headers:own})).json().sets;
  const chosen=[library.find((r:any)=>r.id===setId),library.find((r:any)=>r.id!==setId&&r.folderId===null)];
  assert.ok(chosen.every(Boolean));
  const command={destinationFolderId:folder.json().id,destinationVersion:folder.json().version,entries:chosen.map((r:any)=>({setId:r.id,sourceFolderId:r.folderId,expectedVersion:r.version}))};
  const noUsageBefore=await db.execute(sql`SELECT count(*)::int AS n FROM shared_usage_events WHERE tenant_id=${ownerA.currentTenantId} AND user_id=${ownerA.id}`);
  const original=await app.inject({method:'GET',url:`/v1/modules/studyforge-ai/study-sets/${setId}`,headers:own});
  assert.equal((await app.inject({method:'PUT',url:organize,headers:headers(viewer,ownerA.currentTenantId),payload:command})).statusCode,403);
  assert.equal((await app.inject({method:'PUT',url:organize,headers:headers(ownerB,ownerB.currentTenantId),payload:command})).statusCode,409);
  assert.equal((await app.inject({method:'POST',url:organize+'/verify',headers:own,payload:command})).statusCode,409);
  assert.equal((await app.inject({method:'PUT',url:organize,headers:own,payload:{...command,destinationVersion:folder.json().version+1}})).statusCode,409);
  assert.equal((await app.inject({method:'PUT',url:organize,headers:own,payload:{...command,entries:[command.entries[0],{...command.entries[1],expectedVersion:command.entries[1].expectedVersion+1}]}})).statusCode,409);
  const retained=(await app.inject({method:'GET',url:'/v1/modules/studyforge-ai/study-sets?status=all',headers:own})).json().sets;
  for(const row of chosen){const r=retained.find((i:any)=>i.id===row.id);assert.equal(r.version,row.version);assert.equal(r.folderId,row.folderId);}
  const moved=await app.inject({method:'PUT',url:organize,headers:own,payload:command});
  assert.equal(moved.statusCode,200,moved.body);assert.equal(moved.headers['cache-control'],'no-store');
  assert.equal(moved.json().verifiedCurrentPlacement,false);
  assert.deepEqual(moved.json().sets,command.entries.map((r:any)=>({setId:r.setId,folderId:command.destinationFolderId,version:r.expectedVersion+1})));
  assert.equal((await app.inject({method:'PUT',url:organize,headers:own,payload:command})).statusCode,409);
  const verified=await app.inject({method:'POST',url:organize+'/verify',headers:own,payload:command});
  assert.equal(verified.statusCode,200,verified.body);assert.equal(verified.json().verifiedCurrentPlacement,true);assert.deepEqual(verified.json().sets,moved.json().sets);
  const folderPath=folderRoot+'/'+folder.json().id;
  const updateFolder={name:'Revised private exam project',color:'#12ab34',expectedVersion:folder.json().version};
  const revise=(payload:any,auth=own)=>app.inject({method:'PATCH',url:folderPath,headers:auth,payload});
  assert.equal((await revise(updateFolder,headers(viewer,ownerA.currentTenantId))).statusCode,403);
  assert.equal((await revise(updateFolder,headers(ownerB,ownerB.currentTenantId))).statusCode,409);
  assert.equal((await app.inject({method:'GET',url:folderPath,headers:headers(ownerB,ownerB.currentTenantId)})).statusCode,404);
  assert.equal((await revise({...updateFolder,color:'url(XX)'})).statusCode,400);
  assert.equal((await revise({...updateFolder,folderId:setId})).statusCode,400);
  assert.equal((await revise({...updateFolder,expectedVersion:updateFolder.expectedVersion+1})).statusCode,409);
  const revised=await revise(updateFolder);assert.equal(revised.statusCode,200,revised.body);assert.equal(revised.headers['cache-control'],'no-store');
  assert.equal(revised.json().name,updateFolder.name);assert.equal(revised.json().color,updateFolder.color);assert.equal(revised.json().version,updateFolder.expectedVersion+1);
  const savedFolder=await app.inject({method:'GET',url:folderPath,headers:own});assert.equal(savedFolder.headers['cache-control'],'no-store');assert.deepEqual(savedFolder.json(),revised.json());
  assert.equal((await revise(updateFolder)).statusCode,409);
  assert.equal((await revise({...updateFolder,expectedVersion:updateFolder.expectedVersion+1})).statusCode,409);
  const afterFolder=(await app.inject({method:'GET',url:'/v1/modules/studyforge-ai/study-sets?status=all',headers:own})).json().sets;
  for(const entry of moved.json().sets){const row=afterFolder.find((r:any)=>r.id===entry.setId);assert.equal(row.folderId,entry.folderId);assert.equal(row.version,entry.version);}
  const afterMove=(await app.inject({method:'GET',url:`/v1/modules/studyforge-ai/study-sets/${setId}`,headers:own})).json();
  for(const key of ['cards','questions','shortAnswers','studyPlan','progress','attempts','generationProvenance'])assert.deepEqual(afterMove[key],original.json()[key]);
  assert.equal(Number((await db.execute(sql`SELECT count(*)::int AS n FROM shared_usage_events WHERE tenant_id=${ownerA.currentTenantId} AND user_id=${ownerA.id}`)).rows[0].n),Number(noUsageBefore.rows[0].n));
  const retirement=folderPath+'/empty-retirement';
  const retirePayload={expectedVersion:revised.json().version,confirmEmptyRetirement:true};
  assert.equal((await app.inject({method:'POST',url:retirement,headers:own,payload:retirePayload})).statusCode,409);
  const vacant=await app.inject({method:'POST',url:folderRoot,headers:own,payload:{name:'Vacant synthetic folder'}});
  assert.equal(vacant.statusCode,201);
  const path=folderRoot+'/'+vacant.json().id+'/empty-retirement';
  const commandEmpty={expectedVersion:vacant.json().version,confirmEmptyRetirement:true};
  assert.equal((await app.inject({method:'POST',url:path,headers:own,payload:{...commandEmpty,expectedVersion:commandEmpty.expectedVersion+1}})).statusCode,409);
  assert.equal((await app.inject({method:'POST',url:path,headers:headers(ownerB,ownerB.currentTenantId),payload:commandEmpty})).statusCode,409);
  const retired=await app.inject({method:'POST',url:path,headers:own,payload:commandEmpty});
  assert.equal(retired.statusCode,200,retired.body);
  assert.equal(retired.json().version,commandEmpty.expectedVersion+1);
  assert.equal(retired.json().retiredEmpty,true);
  assert.equal((await app.inject({method:'POST',url:path,headers:own,payload:commandEmpty})).statusCode,409);
  assert.deepEqual((await app.inject({method:'GET',url:path,headers:own})).json(),retired.json());
  assert.equal((await app.inject({method:'GET',url:path,headers:headers(ownerB,ownerB.currentTenantId)})).statusCode,404);
  assert.equal((await app.inject({method:'DELETE',url:folderRoot+'/'+folder.json().id,headers:own})).statusCode,204);
  assert.equal((await app.inject({method:'POST',url:organize+'/verify',headers:own,payload:command})).statusCode,409);
  const removed = await app.inject({ method: 'DELETE', url: `/v1/modules/studyforge-ai/study-sets/${setId}`, headers: headers(ownerA, ownerA.currentTenantId) });
  assert.equal(removed.statusCode, 204, removed.body);
  const gone = await app.inject({ method: 'GET', url: `/v1/modules/studyforge-ai/study-sets/${setId}`, headers: headers(ownerA, ownerA.currentTenantId) });
  assert.equal(gone.statusCode, 404, gone.body);
  const activeChildren = await db.execute(sql`SELECT
    (SELECT count(*) FROM studyforge_cards card JOIN studyforge_study_sets set ON set.tenant_id=card.tenant_id AND set.deck_id=card.deck_id WHERE set.id=${setId} AND card.deleted_at IS NULL)::int AS cards,
    (SELECT count(*) FROM studyforge_questions question JOIN studyforge_study_sets set ON set.tenant_id=question.tenant_id AND set.quiz_id=question.quiz_id WHERE set.id=${setId} AND question.deleted_at IS NULL)::int AS questions,
    (SELECT count(*) FROM studyforge_short_answers WHERE study_set_id=${setId} AND deleted_at IS NULL)::int AS short_answers`);
  assert.deepEqual({ cards: Number(activeChildren.rows[0].cards), questions: Number(activeChildren.rows[0].questions), shortAnswers: Number(activeChildren.rows[0].short_answers) }, { cards: 0, questions: 0, shortAnswers: 0 });
  const otherTenant = await db.execute(sql`SELECT count(*)::int AS count FROM studyforge_study_sets WHERE tenant_id=${ownerB.currentTenantId} AND deleted_at IS NULL`);
  assert.equal(Number(otherTenant.rows[0].count), 3);
});
