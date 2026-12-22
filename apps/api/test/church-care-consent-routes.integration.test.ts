import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import { eq } from 'drizzle-orm';
import { closeDatabasePool, databasePool, db } from '../src/db.js';
import { signToken } from '../src/lib/auth.js';
import { SESSION_COOKIE_NAME } from '../../../packages/auth/index.js';
import { tenantModules, tenantUserModuleAccess, tenantUsers, users } from '../src/schema.js';
import { registerChurchCareConsentRoutes } from '../src/routes/church-care-consent-routes.js';
import { createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

test('signed Church care consent is subject-only, reviewable by the assignee, and disabled by default', {
  skip: process.env.CHURCH_CARE_SIGNED_FIXTURE !== '1' && 'Requires a fresh disposable signed pilot fixture.',
}, async () => {
  const url = new URL(databasePool.options.connectionString ?? '');
  assert.ok(process.env.NODE_ENV === 'test' && url.protocol === 'postgresql:' &&
    url.hostname === '127.0.0.1' && url.username === 'church_fixture' &&
    url.pathname === '/operatoros_church_care_test');
  const app = fastify();
  const standard = fastify();
  try {
    await ensureSchemaReady();
    await databasePool.query(await readFile(new URL('./fixtures/church-care-consent-schema.sql', import.meta.url), 'utf8'));
    const [subject, worker, admin, outsider, noModule, viewer, platform] = await Promise.all(
      Array.from({ length: 7 }, () => createTestUser()),
    );
    await db.update(users).set({ platformRole: 'super_admin' }).where(eq(users.id, platform.id));
    const tenant = subject.currentTenantId;
    await db.update(users).set({ name: 'Assigned Care Worker' }).where(eq(users.id, worker.id));
    const module = await createTestModule('church-ops');
    await db.insert(tenantUsers).values([worker, admin, noModule, viewer, platform].map(user => ({
      userId: user.id, tenantId: tenant, role: user === admin ? 'admin' as const : 'member' as const,
    })));
    await db.insert(tenantModules).values([tenant, outsider.currentTenantId].map(tenantId => ({
      tenantId, moduleId: module.id, source: 'admin' as const, status: 'enabled' as const, allowAllMembers: false,
    })));
    await db.insert(tenantUserModuleAccess).values([subject, worker, admin, outsider, viewer, platform].map(user => ({
      tenantId: user === outsider ? user.currentTenantId : tenant, userId: user.id, moduleId: module.id,
      accessLevel: user === viewer ? 'viewer' as const : 'user' as const,
    })));
    const entry = '/v1/modules/church-ops/industry-operations/private-care';
    let caseId: string;
    let assignmentId: string;
    const path = () => entry + '/' + caseId;
    const token = (user: typeof subject) => signToken({
      userId: user.id, email: user.email, role: user.role, tokenVersion: user.tokenVersion, sessionType: 'platform',
    });
    const headers = (user: typeof subject, tenantId: string) => ({
      authorization: 'Bearer ' + token(user), 'x-tenant-id': tenantId,
    });
    await app.register(cookie);
    registerChurchCareConsentRoutes(standard);
    registerChurchCareConsentRoutes(app, { tenantId: tenant, pool: databasePool });
    await app.ready();
    await standard.ready();
    const get = (user: typeof subject, tenantId = tenant) => app.inject({ url: path(), headers: headers(user, tenantId) });
    const preview = (user: typeof subject, tenantId = tenant) => app.inject({
      url: path() + '/consent', headers: headers(user, tenantId),
    });
    const post = (user: typeof subject, payload: object) => app.inject({
      method: 'POST', url: path() + '/consent', headers: headers(user, tenant), payload,
    });

    const moduleRequest = (moduleId: string, tenantId: string, requestedTenantId?: string) => app.inject({
      url: path(),
      cookies: { [SESSION_COOKIE_NAME]: signToken({
        userId: worker.id, email: worker.email, role: worker.role, tokenVersion: worker.tokenVersion,
        sessionType: 'module', tenantId, moduleId,
      }) },
      headers: requestedTenantId ? { 'x-tenant-id': requestedTenantId } : {},
    });

    const status = async (input: PromiseLike<{statusCode: number; body: string; json: () => any}>, expected: number) => {
      const reply = await input;
      assert.equal(reply.statusCode, expected, reply.body);
      return reply.json();
    };
    const create = (user: typeof subject, payload: object, tenantId = tenant) => app.inject({
      method: 'POST', url: entry, headers: headers(user, tenantId), payload,
    });
    const intake = { requestId: randomUUID(), confirmed: true };
    assert.equal(standard.hasRoute({ method: 'POST', url: entry }), false);
    await status(create(outsider, intake, outsider.currentTenantId), 404);
    await status(create(viewer, intake), 403);
    await status(create(subject, { ...intake, subjectId: worker.id }), 400);
    await status(create(subject, { ...intake, note: 'Synthetic sensitive text' }), 400);
    const attempts = await Promise.all([create(subject, intake), create(subject, intake)]);
    assert.deepEqual(attempts.map(reply => reply.statusCode).sort(), [200, 201]);
    for (const attempt of attempts) assert.equal(attempt.headers['cache-control'], 'private, no-store');
    assert.deepEqual(attempts[0].json(), attempts[1].json());
    const opened = attempts[0].json().receipt;
    caseId = opened.caseId;
    assert.equal(opened.requestId, intake.requestId);
    assert.ok(Date.parse(opened.retentionUntil) > Date.now());
    assert.deepEqual(await status(get(subject), 200), { access: 'subject' });
    await status(get(worker), 404);
    await status(preview(subject), 404);
    await status(post(subject, { caseVersion: 1, assignmentId: randomUUID(), assignmentVersion: 1,
      expectedAssigneeId: worker.id, requestId: randomUUID(), action: 'grant', confirmed: true }), 404);
    assert.equal((await databasePool.query('select count(*)::int as n from church_care_pilot.cases')).rows[0]?.n, 1);
    assert.equal((await databasePool.query('select count(*)::int as n from church_care_pilot.consent_events')).rows[0]?.n, 0);
    const options = (user: typeof subject) => app.inject({
      url: path() + '/recipients', headers: headers(user, tenant),
    });
    const appoint = (user: typeof subject, payload: object) => app.inject({
      method: 'POST', url: path() + '/recipient', headers: headers(user, tenant), payload,
    });
    const choice = { caseVersion: 1, rosterId: randomUUID(), expectedAssigneeId: worker.id,
      requestId: randomUUID(), confirmed: true };
    assert.deepEqual(await status(options(subject), 200), { recipients: [] });
    await status(appoint(subject, choice), 404);
    await databasePool.query(`insert into church_care_pilot.recipients
      (tenant_id,id,recipient_id,valid_until) values ($1,$2,$3,clock_timestamp()+interval '8 minutes')`,
      [tenant, choice.rosterId, worker.id]);
    const roster = await status(options(subject), 200);
    assert.deepEqual(roster, { recipients: [{ rosterId: choice.rosterId, caseVersion: 1,
      recipientId: worker.id, displayName: 'Assigned Care Worker', availableUntil: roster.recipients[0].availableUntil }] });
    assert.equal((await options(subject)).headers['cache-control'], 'private, no-store');
    await status(options(worker), 404);
    await status(appoint(admin, choice), 404);
    await status(appoint(subject, { ...choice, expectedAssigneeId: admin.id }), 404);
    const choices = await Promise.all([appoint(subject, choice), appoint(subject, choice)]);
    assert.deepEqual(choices.map(reply => reply.statusCode).sort(), [200, 201]);
    assert.deepEqual(choices[0].json(), choices[1].json());
    assignmentId = choices[0].json().receipt.assignmentId;
    assert.equal(choices[0].json().receipt.requestId, choice.requestId);
    await status(appoint(subject, { ...choice, requestId: randomUUID() }), 404);
    await status(get(worker), 404);
    const grant = { caseVersion: 1, assignmentId, assignmentVersion: 1, expectedAssigneeId: worker.id,
      requestId: randomUUID(), action: 'grant', confirmed: true };
    const revoke = { ...grant, action: 'revoke', requestId: randomUUID() };

    assert.equal(standard.hasRoute({ method: 'GET', url: '/v1/modules/church-ops/industry-operations/private-care/:caseId' }), false);
    await status(app.inject({ url: path() }), 401);
    await status(get(outsider, outsider.currentTenantId), 404);
    await status(get(outsider), 404);
    await status(get(admin), 404);
    await status(get(platform), 404);
    await status(get(noModule), 403);
    await status(get(worker), 404);
    assert.deepEqual(await status(get(subject), 200), { access: 'subject' });
    assert.equal((await get(subject)).headers['cache-control'], 'private, no-store');
    await status(preview(worker), 404);
    await status(preview(admin), 404);
    await status(preview(platform), 404);
    await status(preview(outsider, outsider.currentTenantId), 404);
    const unshared = await status(preview(subject), 200);
    assert.deepEqual(unshared, { preview: {
      caseVersion: 1, assignmentId, assignmentVersion: 1, expectedAssigneeId: worker.id,
      recipientDisplayName: 'Assigned Care Worker', state: 'not-shared', expiresAt: unshared.preview.expiresAt,
    } });
    assert.ok(Date.parse(unshared.preview.expiresAt) > Date.now());
    assert.equal((await preview(subject)).headers['cache-control'], 'private, no-store');
    await databasePool.query('UPDATE church_care_pilot.cases SET assignee_id=$1 WHERE tenant_id=$2 AND id=$3',
      [admin.id, tenant, caseId]);
    await status(post(subject, grant), 404);
    await databasePool.query('UPDATE church_care_pilot.cases SET assignee_id=$1 WHERE tenant_id=$2 AND id=$3',
      [worker.id, tenant, caseId]);
    await db.update(users).set({ status: 'suspended' }).where(eq(users.id, worker.id));
    await status(preview(subject), 404);
    await db.update(users).set({ status: 'active' }).where(eq(users.id, worker.id));
    await status(post(worker, grant), 404);
    await status(post(admin, grant), 404);
    await status(post(viewer, grant), 403);
    await status(post(subject, { ...grant, confirmed: false }), 400);
    await status(post(subject, { ...grant, subjectId: admin.id }), 400);
    const recorded = await status(post(subject, grant), 200);
    assert.equal(recorded.receipt.requestId, grant.requestId);
    assert.deepEqual(await status(post(subject, grant), 200), recorded);
    assert.equal((await status(preview(subject), 200)).preview.state, 'shared');
    await status(preview(worker), 404);
    assert.deepEqual(await status(get(worker), 200), { access: 'assigned-care' });
    assert.deepEqual(await status(moduleRequest('church-ops', tenant), 200), { access: 'assigned-care' });
    await status(moduleRequest('tradeflowkit', tenant), 403);
    await status(moduleRequest('church-ops', tenant, worker.currentTenantId), 403);
    await databasePool.query('update church_care_pilot.recipients set active=false where tenant_id=$1 and id=$2',
      [tenant, choice.rosterId]);
    await status(get(worker), 404);
    await status(post(worker, revoke), 404);
    await status(post(subject, revoke), 200);
    await status(preview(subject), 404);
    assert.equal((await databasePool.query(`select action from church_care_pilot.consent_events order by ordinal desc limit 1`)).rows[0]?.action, 'revoke');
    await status(get(worker), 404);
    await status(moduleRequest('church-ops', tenant), 404);
    await status(post(subject, grant), 404);
    assert.equal((await databasePool.query('select count(*)::int as n from church_care_pilot.consent_events')).rows[0]?.n, 2);
  } finally {
    await app.close();
    await standard.close();
    await closeDatabasePool();
  }
});
