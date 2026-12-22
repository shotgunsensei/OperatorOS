import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Pool } from 'pg';
import { churchCareAccess, recordChurchCareConsent } from '../src/lib/industry/church-care-consent-store.ts';

test('CH-16 subject grant and revocation survive reconnect; replacement and replay never reshare', {
  skip: !process.env.CHURCH_CARE_FIXTURE_DATABASE_URL && 'Requires an explicitly provisioned disposable PostgreSQL instance.',
}, async () => {
  const raw = process.env.CHURCH_CARE_FIXTURE_DATABASE_URL;
  const url = raw ? new URL(raw) : null;
  assert.ok(process.env.NODE_ENV === 'test' && url?.protocol === 'postgresql:' &&
    url.hostname === '127.0.0.1' && url.username === 'church_fixture' &&
    url.pathname === '/operatoros_church_care_test', 'Use a fresh disposable loopback database.');
  const connectionString = url.href;
  let pool = new Pool({ connectionString });
  const scope = { tenantId: 'test-church', caseId: 'test-case' };
  const subject = { tenantId: scope.tenantId, actorId: 'test-subject', active: true };
  const worker = { ...subject, actorId: 'test-care-worker' };
  const grant = { caseVersion: 1, assignmentId: 'test-assignment', assignmentVersion: 1, expectedAssigneeId: worker.actorId, requestId: 'test-grant-one', action: 'grant' } as const;
  try {
    await pool.query(await readFile(new URL('./fixtures/church-care-consent-schema.sql', import.meta.url), 'utf8'));
    await pool.query(`insert into church_care_pilot.cases
      (tenant_id,id,subject_id,version,retention_until,assignment_id,assignment_version,assignee_id,assigned_at,assignment_until)
      values ($1,$2,$3,1,clock_timestamp()+interval '10 minutes','test-assignment',1,$4,
        clock_timestamp()-interval '1 minute',clock_timestamp()+interval '8 minutes')`,
      [scope.tenantId, scope.caseId, subject.actorId, worker.actorId]);
    assert.equal(await churchCareAccess(pool, scope, subject), 'subject');
    assert.equal(await churchCareAccess(pool, scope, worker), 'withhold');
    for (const denied of [worker, { ...subject, active: false }, { ...subject, tenantId: 'other-tenant' }]) {
      assert.equal(await recordChurchCareConsent(pool, scope, denied, grant), null);
    }
    // Concurrent exact retries cannot generate duplicate decisions.
    const [first, second] = await Promise.all([
      recordChurchCareConsent(pool, scope, subject, grant),
      recordChurchCareConsent(pool, scope, subject, grant),
    ]);
    assert.ok(first);
    assert.deepEqual(first, second);
    assert.equal(first.action, 'grant');
    await pool.end();
    pool = new Pool({ connectionString });
    assert.equal(await churchCareAccess(pool, scope, worker), 'assigned-care');
    assert.equal(await churchCareAccess(pool, scope, { ...worker, active: false }), 'withhold');
    assert.equal(await churchCareAccess(pool, scope, { ...worker, tenantId: 'other-tenant' }), 'withhold');
    assert.equal(await churchCareAccess(pool, scope, { ...worker, actorId: 'unassigned-coordinator' }), 'withhold');
    const revoke = { ...grant, action: 'revoke', requestId: 'test-revoke-one' } as const;
    assert.equal(await recordChurchCareConsent(pool, scope, subject, { ...revoke, requestId: grant.requestId }), null);
    assert.equal((await recordChurchCareConsent(pool, scope, subject, revoke))?.action, 'revoke');
    assert.equal(await recordChurchCareConsent(pool, scope, subject, grant), null);
    assert.equal(await recordChurchCareConsent(pool, scope, subject, { ...grant, requestId: 'test-grant-again' }), null);
    assert.equal(await churchCareAccess(pool, scope, worker), 'withhold');
    await pool.query(`update church_care_pilot.cases set assignment_version=2, assigned_at=clock_timestamp()`);
    assert.equal(await recordChurchCareConsent(pool, scope, subject, grant), null);
    assert.equal(await churchCareAccess(pool, scope, worker), 'withhold');
    assert.equal((await recordChurchCareConsent(pool, scope, subject, {
      ...grant, assignmentVersion: 2, requestId: 'test-grant-two',
    }))?.action, 'grant');
    await pool.query(`update church_care_pilot.cases set retention_until=clock_timestamp()-interval '1 second'`);
    assert.equal(await churchCareAccess(pool, scope, worker), 'withhold');
    assert.equal(await churchCareAccess(pool, scope, subject), 'withhold');
    assert.equal(await recordChurchCareConsent(pool, scope, subject, {
      ...revoke, assignmentVersion: 2, requestId: 'test-revoke-two',
    }), null);
    assert.equal((await pool.query('select count(*)::int as total from church_care_pilot.consent_events')).rows[0].total, 3);
  } finally {
    await pool.end();
  }
});
