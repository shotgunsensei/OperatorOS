import assert from 'node:assert/strict';
import { randomBytes,randomUUID } from 'node:crypto';
import { dirname,resolve } from 'node:path';
import {createRequire} from 'node:module';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { build } from 'esbuild';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import { eq } from 'drizzle-orm';
import { closeDatabasePool, databasePool, db } from '../../../api/src/db.js';
import { signToken } from '../../../api/src/lib/auth.js';
import { tenantModules, tenantUserModuleAccess, tenantUsers, users } from '../../../api/src/schema.js';
import {churchPrivateCareSchema} from '../../../api/src/lib/industry/church-private-care-db-init.js';
import { registerChurchCareConsentRoutes } from '../../../api/src/routes/church-care-consent-routes.js';
import { createTestModule, createTestUser, ensureSchemaReady } from '../../../api/test/_setup.js';
import { SESSION_COOKIE_NAME } from '../../../../packages/auth/index.js';

// Separate from customer builds, release-suite selection and public routing.
// Run only against a newly provisioned disposable fixture database.
test('signed phone browser opens, reloads, assigns, shares, recovers and revokes encrypted care', { timeout: 60_000 }, async () => {
  const url = new URL(databasePool.options.connectionString ?? '');
  assert.ok(process.env.NODE_ENV === 'test' && process.env.CHURCH_CARE_INTEGRATED_FIXTURE === '1' && process.env.PARITY_DATABASE_IS_DISPOSABLE==='1' &&
    url.protocol === 'postgresql:' && url.hostname === '127.0.0.1' && url.username === 'church_fixture' &&
    url.pathname === '/operatoros_church_care_test');
  const api = '/api/modules/church-ops/industry-operations/private-care';
  const app = fastify({
    rewriteUrl: request => request.url === api || request.url?.startsWith(api + '/')
      ? '/v1' + request.url.slice(4) : request.url ?? '/',
  });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  const keyBefore=process.env.CHURCH_CARE_ENCRYPTION_KEY,versionBefore=process.env.CHURCH_CARE_ENCRYPTION_KEY_VERSION,workerBefore=process.env.CHURCH_CARE_PURGE_WORKER_ENABLED;
  process.env.CHURCH_CARE_ENCRYPTION_KEY=randomBytes(32).toString('hex');process.env.CHURCH_CARE_ENCRYPTION_KEY_VERSION='isolated-v1';process.env.CHURCH_CARE_PURGE_WORKER_ENABLED='false';
  try {
    await ensureSchemaReady();
    await databasePool.query(churchPrivateCareSchema);
    const subject = await createTestUser(), worker = await createTestUser(), manager=await createTestUser(), unrelated=await createTestUser();
    const tenantId = subject.currentTenantId;
    await db.update(users).set({ name: 'Riley Care' }).where(eq(users.id, worker.id));
    const [membership]=await db.insert(tenantUsers).values({ tenantId, userId: worker.id, role: 'member' }).returning();
    await db.insert(tenantUsers).values([{tenantId,userId:manager.id,role:'admin'},{tenantId,userId:unrelated.id,role:'member'}]);
    const module = await createTestModule('church-ops');
    await db.insert(tenantModules).values({ tenantId, moduleId: module.id, source: 'admin', allowAllMembers: false, status: 'enabled' });
    await db.insert(tenantUserModuleAccess).values([subject, worker, manager, unrelated].map(user =>
      ({ tenantId, moduleId: module.id, userId: user.id, accessLevel: 'user' as const })));
    await databasePool.query('INSERT INTO church_private_care.policies(tenant_id,enabled,retention_hours,roster_hours) VALUES($1,true,24,72)',[tenantId]);
    await databasePool.query(`INSERT INTO church_private_care.recipients(tenant_id,id,recipient_id,request_id,active,approved_at,approved_by,approved_membership_id,valid_until)
    VALUES($1,$2,$3,$4,true,statement_timestamp(),$5,$6,statement_timestamp()+interval '1 hour')`,[tenantId,randomUUID(),worker.id,randomUUID(),subject.id,membership.id]);

    const web = resolve(import.meta.dirname, '../..');
    const require=createRequire(resolve(web,'package.json'));
    const { outputFiles } = await build({
      stdin: { resolveDir: web, loader: 'tsx', contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import ChurchPrivateCare from './src/components/industry/ChurchPrivateCare';
        const tenantId=${JSON.stringify(tenantId)};localStorage.setItem('activeTenantId',tenantId);
        createRoot(document.getElementById('root')).render(<ChurchPrivateCare tenantId={tenantId}/>);
      ` }, bundle: true, write: false, outfile: 'care-pilot-fixture.js', format: 'iife',
      platform: 'browser', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"test"','process.env':'{}' },
      loader:{'.woff2':'dataurl','.woff':'dataurl'},nodePaths: [resolve(web, 'node_modules'),resolve(web,'../../node_modules')],
      alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
    });
    const fixtureJs=outputFiles.find(file=>file.path.endsWith('.js'));const fixtureCss=outputFiles.find(file=>file.path.endsWith('.css'));
    assert.ok(fixtureJs,'Missing compiled browser fixture bundle');
    await app.register(cookie);
    registerChurchCareConsentRoutes(app,databasePool);
    app.get('/', async (_request, reply) => reply.type('text/html').header('Cache-Control', 'no-store').send(
      '<!doctype html><html><head><meta name="viewport" content="width=device-width">'+(fixtureCss?'<link rel="stylesheet" href="/care-fixture.css">':'')+'</head><body><main id="root"></main><script src="/care-fixture.js"></script></body></html>',
    ));
    app.get('/care-fixture.js', async (_request, reply) => reply.type('text/javascript').header('Cache-Control', 'no-store').send(fixtureJs.text));
    if(fixtureCss)app.get('/care-fixture.css',async(_request,reply)=>reply.type('text/css').header('Cache-Control','no-store').send(fixtureCss.text));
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
    const workerBrowser = await browser.newContext({ viewport:{width:1366,height:900},serviceWorkers: 'block' });
    const managerBrowser = await browser.newContext({ viewport:{width:1366,height:900},serviceWorkers:'block' });
    const unrelatedBrowser = await browser.newContext({serviceWorkers:'block'});
    await subjectBrowser.addCookies([{ name: SESSION_COOKIE_NAME, value: token(subject), url: origin, httpOnly: true, sameSite: 'Strict' }]);
    await workerBrowser.addCookies([{ name: SESSION_COOKIE_NAME, value: token(worker), url: origin, httpOnly: true, sameSite: 'Strict' }]);
    await managerBrowser.addCookies([{ name: SESSION_COOKIE_NAME, value: token(manager), url: origin, httpOnly: true, sameSite:'Strict' }]);
    await unrelatedBrowser.addCookies([{ name: SESSION_COOKIE_NAME, value: token(unrelated), url: origin, httpOnly: true, sameSite:'Strict' }]);

    let caseId: string | undefined;
    let lostGrant = false,lostWithdrawal=false;
    const withdrawalRequests:unknown[]=[];
    let withdrawalId:string|undefined;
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
      if(address.pathname.endsWith('/withdraw')&&request.method()==='POST'){
        const upstream=await route.fetch({maxRedirects:0});assert.equal(upstream.status(),200);
        withdrawalRequests.push(request.postDataJSON());withdrawalId=(await upstream.json()).receipt.requestId;
        if(!lostWithdrawal){lostWithdrawal=true;return route.abort('connectionreset');}
        return route.fulfill({response:upstream});
      }
      return route.continue();
    });

    const page = await subjectBrowser.newPage();
    const pageErrors:string[]=[];page.on('pageerror',error=>pageErrors.push(error.message));
    await page.goto(origin);
    await expect.poll(async()=>{if(pageErrors.length)throw new Error('Private care fixture startup: '+pageErrors.join('; '));return await page.getByRole('heading',{name:'Private care and prayer',exact:true}).count();},{timeout:10_000,message:'Compiled signed private care panel mounts'}).toBe(1);
    const btn = (name: string) => page.getByRole('button', { name, exact: true });
    const synthetic='Synthetic isolated prayer text, no real person.';
    await btn('Check private care availability and requests').click();
    await page.getByLabel('Private request text').fill(synthetic);
    await btn('Save privately').click();
    await expect(page.getByRole('status')).toHaveText('Private request saved.');
    assert.ok(caseId);
    const workerAccess = () => workerBrowser.request.get(origin + api + '/' + caseId, {
      headers: { 'X-Tenant-Id': tenantId }, maxRedirects: 0,
    });
    assert.equal((await workerAccess()).status(), 404);
    await page.reload();
    await expect.poll(async()=>{if(pageErrors.length)throw new Error('Private care fixture reload: '+pageErrors.join('; '));return await page.getByRole('heading',{name:'Private care and prayer',exact:true}).count();},{timeout:10_000}).toBe(1);
    await btn('Check private care availability and requests').click();
    await page.getByRole('button',{name:/^Your request ·/}).click();
    await expect(page.getByText(synthetic,{exact:true})).toBeVisible();
    await btn('Select Riley Care without sharing').click();
    await expect(page.getByText(/Riley Care: not shared/)).toBeVisible();
    assert.equal((await workerAccess()).status(), 404);

    await btn('Review sharing').click();
    await btn('Confirm sharing').click();
    await expect(page.getByRole('status')).toContainText('Could not confirm');
    const received=await workerAccess();assert.equal(received.status(),200);assert.equal((await received.json()).detail.content,synthetic);
    await expect(page.getByText(/Riley Care: shared with this person only/)).toHaveCount(0);
    await btn('Retry original request').click();
    await expect(page.getByText(/Riley Care: shared with this person only/)).toBeVisible();
    assert.equal(grantRequests.length, 2);
    assert.deepEqual(grantRequests[0], grantRequests[1]);

    // Signed subject and independently consented desktop recipient can review
    // exact metadata without rendering body text; unrelated manager sees only
    // current policy, no other person's record.
    const reviewBtn='Review consent and retention without opening text';
    await btn(reviewBtn).click();
    await page.getByRole('button',{name:/Current request · Your request/}).click();
    await expect(page.getByRole('region',{name:'Private care consent and retention review'}).getByText(/Consent: shared with the exact recipient/)).toBeVisible();
    await expect(page.getByText(synthetic,{exact:true})).toHaveCount(0);
    const workerPage=await workerBrowser.newPage();workerPage.on('pageerror',error=>pageErrors.push(error.message));
    await workerPage.goto(origin);
    await workerPage.getByRole('button',{name:'Check private care availability and requests',exact:true}).click();
    await workerPage.getByRole('button',{name:reviewBtn,exact:true}).click();
    await workerPage.getByRole('button',{name:/Current request · Shared with you/}).click();
    await expect(workerPage.getByText(/Recipient access cutoff:/)).toBeVisible();
    await expect(workerPage.getByText(synthetic,{exact:true})).toHaveCount(0);
    const managerPage=await managerBrowser.newPage();managerPage.on('pageerror',error=>pageErrors.push(error.message));
    await managerPage.goto(origin);
    await managerPage.getByRole('button',{name:'Check private care availability and requests',exact:true}).click();
    await managerPage.getByRole('button',{name:reviewBtn,exact:true}).click();
    await expect(managerPage.getByText('Configured tenant policy (read-only)',{exact:true})).toBeVisible();
    await expect(managerPage.getByText('No scoped review records.',{exact:true})).toBeVisible();
    await expect(managerPage.getByText(synthetic,{exact:true})).toHaveCount(0);
    for(const context of [managerBrowser,unrelatedBrowser]){
      assert.equal((await context.request.get(origin+api+'/'+caseId+'/review',{headers:{'X-Tenant-Id':tenantId}})).status(),404);
    }
    await page.getByRole('button',{name:/^Your request ·/}).click();
    await expect(page.getByText(synthetic,{exact:true})).toBeVisible();

    await btn('Review revocation').click();
    await btn('Confirm revocation').click();
    await expect(page.getByRole('status')).toHaveText('Sharing revoked.');
    assert.equal((await workerAccess()).status(), 404);
    assert.equal((await workerBrowser.request.get(origin+api+'/'+caseId+'/review',{headers:{'X-Tenant-Id':tenantId}})).status(),404);
    await workerPage.getByRole('button',{name:reviewBtn,exact:true}).click();
    await expect(workerPage.getByText('No scoped review records.',{exact:true})).toBeVisible();
    await expect(workerPage.getByText(/Recipient access cutoff:/)).toHaveCount(0);

    await btn('Review withdrawal and text removal').click();
    await btn('Confirm withdrawal').click();
    await expect(page.getByRole('status')).toContainText('Could not confirm');
    assert.equal(withdrawalRequests.length,1);assert.ok(withdrawalId);
    // A full reload loses local command state. Re-open the subject-only exact
    // withdrawal receipt read-only from the server without retrying a write.
    await page.reload();
    await btn('Check private care availability and requests').click();
    await btn(reviewBtn).click();
    await page.getByRole('button',{name:/Withdrawn · Your request/}).click();
    await expect(page.getByRole('heading',{name:'Exact withdrawal receipt',exact:true})).toBeVisible();
    await expect(page.getByText('Request ID: '+withdrawalId,{exact:true})).toBeVisible();
    await expect(page.getByText(/not proof of backup erasure/)).toBeVisible();
    await expect(page.getByText(synthetic,{exact:true})).toHaveCount(0);
    assert.equal(withdrawalRequests.length,1);
    for(const context of [workerBrowser,managerBrowser,unrelatedBrowser]){
      assert.equal((await context.request.get(origin+api+'/'+caseId+'/review',{headers:{'X-Tenant-Id':tenantId}})).status(),404);
    }
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    const recorded = await databasePool.query('select action from church_private_care.consent_events order by ordinal');
    assert.deepEqual(recorded.rows.map(row => row.action), ['grant', 'revoke']);
    assert.deepEqual(pageErrors,[]);
  } finally {
    await browser?.close();
    await app.close();
    await closeDatabasePool();
    for(const [k,v] of Object.entries({CHURCH_CARE_ENCRYPTION_KEY:keyBefore,CHURCH_CARE_ENCRYPTION_KEY_VERSION:versionBefore,CHURCH_CARE_PURGE_WORKER_ENABLED:workerBefore})){if(v===undefined)delete process.env[k];else process.env[k]=v;}
  }
});
