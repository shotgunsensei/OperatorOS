import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { build } from 'esbuild';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import { eq } from 'drizzle-orm';
import { closeDatabasePool, databasePool, db } from '../../../api/src/db.js';
import { signToken } from '../../../api/src/lib/auth.js';
import { tenantModules, tenantUserModuleAccess, tenantUsers, users } from '../../../api/src/schema.js';
import { registerChurchCareConsentRoutes } from '../../../api/src/routes/church-care-consent-routes.js';
import { createTestModule, createTestUser, ensureSchemaReady } from '../../../api/test/_setup.js';
import { SESSION_COOKIE_NAME } from '../../../../packages/auth/index.js';

// Separate from customer builds, release-suite selection and public routing.
// Run only against a newly provisioned disposable fixture database.
test('signed phone browser opens, assigns, shares and revokes one real pilot request', { timeout: 60_000 }, async () => {
  const url = new URL(databasePool.options.connectionString ?? '');
  assert.ok(process.env.NODE_ENV === 'test' && process.env.CHURCH_CARE_SIGNED_FIXTURE === '1' &&
    url.protocol === 'postgresql:' && url.hostname === '127.0.0.1' && url.username === 'church_fixture' &&
    url.pathname === '/operatoros_church_care_test');
  const api = '/api/modules/church-ops/industry-operations/private-care';
  const app = fastify({
    rewriteUrl: request => request.url === api || request.url?.startsWith(api + '/')
      ? '/v1' + request.url.slice(4) : request.url ?? '/',
  });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    await ensureSchemaReady();
    await databasePool.query(await readFile(new URL('../../../api/test/fixtures/church-care-consent-schema.sql', import.meta.url), 'utf8'));
    const subject = await createTestUser(), worker = await createTestUser();
    const tenantId = subject.currentTenantId;
    await db.update(users).set({ name: 'Riley Care' }).where(eq(users.id, worker.id));
    await db.insert(tenantUsers).values({ tenantId, userId: worker.id, role: 'member' });
    const module = await createTestModule('church-ops');
    await db.insert(tenantModules).values({ tenantId, moduleId: module.id, source: 'admin', allowAllMembers: false, status: 'enabled' });
    await db.insert(tenantUserModuleAccess).values([subject, worker].map(user =>
      ({ tenantId, moduleId: module.id, userId: user.id, accessLevel: 'user' as const })));
    await databasePool.query(`insert into church_care_pilot.recipients (tenant_id,id,recipient_id,valid_until)
      values ($1,$2,$3,clock_timestamp()+interval '20 minutes')`, [tenantId, randomUUID(), worker.id]);

    const web = resolve(import.meta.dirname, '../..');
    const { outputFiles } = await build({
      stdin: { resolveDir: web, loader: 'tsx', contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { ChurchPrivateCarePilot } from './src/components/industry/ChurchPrivateCarePilot';
        const scope={tenantId:${JSON.stringify(tenantId)},sessionIdentity:'synthetic-signed-subject'};
        createRoot(document.getElementById('root')).render(
          <ChurchPrivateCarePilot scope={scope} currentScope={()=>scope}/>
        );
      ` }, bundle: true, write: false, outfile: 'care-pilot-fixture.js', format: 'iife',
      platform: 'browser', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"test"' }, nodePaths: [resolve(web, 'node_modules')],
    });
    await app.register(cookie);
    registerChurchCareConsentRoutes(app, { tenantId, pool: databasePool });
    app.get('/', async (_request, reply) => reply.type('text/html').header('Cache-Control', 'no-store').send(
      '<!doctype html><meta name="viewport" content="width=device-width"><main id="root"></main><script src="/care-fixture.js"></script>',
    ));
    app.get('/care-fixture.js', async (_request, reply) => reply.type('text/javascript').header('Cache-Control', 'no-store').send(outputFiles[0].text));
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const token = (user: typeof subject) => signToken({
      sessionType: 'module', moduleId: 'church-ops', tenantId,
      userId: user.id, email: user.email, role: user.role, tokenVersion: user.tokenVersion,
    });
    browser = await chromium.launch({
      executablePath: process.env.CHURCH_CARE_CHROMIUM || undefined,
      args: ['--no-proxy-server', '--disable-background-networking'],
    });
    const subjectBrowser = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const workerBrowser = await browser.newContext({ serviceWorkers: 'block' });
    await subjectBrowser.addCookies([{ name: SESSION_COOKIE_NAME, value: token(subject), url: origin, httpOnly: true, sameSite: 'Strict' }]);
    await workerBrowser.addCookies([{ name: SESSION_COOKIE_NAME, value: token(worker), url: origin, httpOnly: true, sameSite: 'Strict' }]);

    let caseId: string | undefined;
    let lostGrant = false;
    const grantRequests: unknown[] = [];
    await subjectBrowser.route('**/*', async route => {
      const request = route.request();
      const address = new URL(request.url());
      if (address.origin !== origin) return route.abort();
      if (address.pathname === api && request.method() === 'POST') {
        const upstream = await route.fetch({ maxRedirects: 0 });
        assert.equal(upstream.status(), 201);
        caseId = (await upstream.json()).receipt.caseId;
        return route.fulfill({ response: upstream });
      }
      if (address.pathname.endsWith('/consent') && request.method() === 'POST' && request.postDataJSON()?.action === 'grant') {
        const upstream = await route.fetch({ maxRedirects: 0 });
        assert.equal(upstream.status(), 200);
        grantRequests.push(request.postDataJSON());
        if (!lostGrant) {
          lostGrant = true;
          // The signed API already committed and returned. Drop only the browser's reply.
          return route.abort('connectionreset');
        }
        return route.fulfill({ response: upstream });
      }
      return route.continue();
    });

    const page = await subjectBrowser.newPage();
    await page.goto(origin);
    const btn = (name: string) => page.getByRole('button', { name, exact: true });
    await btn('Start private request').click();
    await btn('Confirm opening privately').click();
    await expect(page.getByRole('status')).toHaveText('Private request opened. No one else has access.');
    assert.ok(caseId);
    const workerAccess = () => workerBrowser.request.get(origin + api + '/' + caseId, {
      headers: { 'X-Tenant-Id': tenantId }, maxRedirects: 0,
    });
    assert.equal((await workerAccess()).status(), 404);
    assert.equal((await page.request.get(origin + api + '/' + caseId)).status(), 200);
    await btn('Find an opted-in recipient').click();
    await page.getByRole('radio', { name: 'Riley Care' }).check();
    await btn('Select without sharing').click();
    await expect(page.getByText('Not shared', { exact: true })).toBeVisible();
    assert.equal((await workerAccess()).status(), 404);

    await btn('Review sharing').click();
    await btn('Confirm sharing').click();
    await expect(page.getByRole('status')).toContainText('Could not confirm');
    assert.equal((await workerAccess()).status(), 200);
    await expect(page.getByText('Shared with this person only', { exact: true })).toHaveCount(0);
    await btn('Retry same request').click();
    await expect(page.getByText('Shared with this person only', { exact: true })).toBeVisible();
    assert.equal(grantRequests.length, 2);
    assert.deepEqual(grantRequests[0], grantRequests[1]);

    await btn('Review revocation').click();
    await btn('Confirm revoke').click();
    await expect(page.getByRole('status')).toHaveText('Sharing revoked.');
    assert.equal((await workerAccess()).status(), 404);
    const recorded = await databasePool.query('select action from church_care_pilot.consent_events order by ordinal');
    assert.deepEqual(recorded.rows.map(row => row.action), ['grant', 'revoke']);
  } finally {
    await browser?.close();
    await app.close();
    await closeDatabasePool();
  }
});
