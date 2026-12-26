import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertDeployedBrowserTestEnvironment } from '../../../scripts/parity/lib/database.mjs';

test.use({ trace: 'off', screenshot: 'off', video: 'off' });

const { rootUrl: ROOT } = assertDeployedBrowserTestEnvironment(process.env);

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is required for the deployed Phase 17 acceptance gate`);
  }
  return value;
}

const ENTITLED = {
  email: requiredEnv('E2E_PHASE17_EMAIL'),
  password: requiredEnv('E2E_PHASE17_PASSWORD'),
  tenantId: requiredEnv('E2E_PHASE17_TENANT_ID'),
};

const DENIED = {
  email: requiredEnv('E2E_PHASE17_DENIED_EMAIL'),
  password: requiredEnv('E2E_PHASE17_DENIED_PASSWORD'),
  tenantId: requiredEnv('E2E_PHASE17_DENIED_TENANT_ID'),
};

const SHELL_TEST_IDS: Record<string, string> = {
  tradeflowkit: 'tradeflowkit-module-shell',
  torqueshed: 'torqueshed-module-shell',
  techdeck: 'techdeck-module-shell',
  pulsedesk: 'pulsedesk-module-shell',
  faultlinelab: 'faultlinelab-module-shell',
  'ninja-pool-hall': 'ninja-pool-hall-module-shell',
  brandforgeos: 'brandforgeos-module-shell',
  snapproofos: 'snapproofos-module-shell',
  'studyforge-ai': 'studyforge-module-shell',
  'ninja-launch-kit': 'launchkit-module-shell',
  'callcommand-ai': 'callcommand-module-shell',
  ninjamation: 'ninjamation-module-shell',
  outcall: 'outcall-module-shell',
  fieldnode: 'fieldnode-introduction',
};

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const registry = JSON.parse(
  readFileSync(resolve(repoRoot, 'config/operatoros-module-registry.json'), 'utf8'),
) as Array<{
  moduleId: string;
  slug: string;
  productionBaseUrl: string;
  enabled: boolean;
}>;

const ENABLED_MODULES = registry
  .filter(entry => entry.moduleId !== 'operatoros' && entry.enabled)
  .map(entry => {
    const shellTestId = SHELL_TEST_IDS[entry.slug];
    if (!shellTestId) throw new Error(`Missing deployed shell selector for ${entry.slug}`);
    return { ...entry, shellTestId };
  });

if (ENABLED_MODULES.length !== 14) {
  throw new Error(`Expected 14 enabled entitlement-protected modules, found ${ENABLED_MODULES.length}`);
}

function assertNoCredentialQuery(rawUrl: string) {
  const forbidden = /^(token|jwt|access_token|id_token|refresh_token|session|session_token)$/i;
  const leaked = [...new URL(rawUrl).searchParams.keys()].filter(key => forbidden.test(key));
  expect(leaked, `credential query parameter leaked in ${rawUrl}`).toEqual([]);
}

async function assertNoBrowserCredentialStorage(page: Page) {
  const stored = await page.evaluate(() => {
    const values: string[] = [];
    for (const storage of [localStorage, sessionStorage]) {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index) || '';
        values.push(`${key}=${storage.getItem(key) || ''}`);
      }
    }
    return values;
  });
  expect(stored.join('\n')).not.toMatch(/(bearer|jwt|access[_-]?token|refresh[_-]?token|session[_-]?token)/i);
}

async function assertHostOnlySession(context: BrowserContext, host: string) {
  const cookies = (await context.cookies()).filter(cookie => cookie.name === 'operatoros_session');
  const cookie = cookies.find(candidate => candidate.domain === host);
  expect(cookie, `${host} must own an independent operatoros_session`).toBeTruthy();
  expect(cookie!.secure).toBe(true);
  expect(cookie!.httpOnly).toBe(true);
  expect(cookie!.sameSite).toBe('Lax');
  expect(cookie!.path).toBe('/');
}

async function login(page: Page, identity: { email: string; password: string }) {
  await page.goto(`${ROOT}/app`);
  await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
  assertNoCredentialQuery(page.url());
  await page.getByTestId('input-email').fill(identity.email);
  await page.getByTestId('input-password').fill(identity.password);
  await Promise.all([
    page.waitForURL(/^https:\/\/app\.operatoros\.net\/(?:[?#].*)?$/, { timeout: 30_000 }),
    page.getByTestId('button-login').click(),
  ]);
  assertNoCredentialQuery(page.url());
  await assertNoBrowserCredentialStorage(page);
}

test.describe('Phase 17 deployed production acceptance', () => {
  test('one credential launches every enabled module and global logout revokes sibling hosts', async ({ page }) => {
    test.setTimeout(180_000);
    await login(page, ENTITLED);
    await page.getByTestId('nav-my-apps').click();
    await expect(page.getByTestId('page-my-apps')).toBeVisible();
    await expect(page.getByTestId('button-launch-outcall')).toBeVisible();

    let lastProtectedModuleUrl = '';
    for (const module of ENABLED_MODULES) {
      await page.getByTestId(`button-launch-${module.slug}`).click();
      const modulePage = page;
      await expect(modulePage.getByTestId(module.shellTestId)).toBeVisible({ timeout: 30_000 });
      expect(new URL(modulePage.url()).origin).toBe(new URL(module.productionBaseUrl).origin);
      assertNoCredentialQuery(modulePage.url());
      await assertNoBrowserCredentialStorage(modulePage);
      if (module.slug === 'fieldnode') {
        // The registered launcher is public hardware information, not device access.
        const cookies = await modulePage.context().cookies();
        expect(cookies.filter(cookie => cookie.name === 'operatoros_session' && cookie.domain === 'fieldnode.operatoros.net')).toEqual([]);
        await expect(modulePage.getByRole('region', { name: 'Already own a FieldNode?' })
          .getByRole('link', { name: 'Manage my FieldNodes', exact: true })).toHaveAttribute('href', 'https://fieldnode.operatoros.net/manage');
        await modulePage.goBack();
      } else {
        await assertHostOnlySession(modulePage.context(), new URL(module.productionBaseUrl).hostname);
        lastProtectedModuleUrl = modulePage.url();
        await modulePage.getByRole('link', { name: 'My Apps' }).first().click();
      }
      await expect(modulePage.getByTestId('page-my-apps')).toBeVisible({ timeout: 30_000 });
    }

    const logoutAll = await page.evaluate(async () => {
      const response = await fetch('/api/auth/logout-all', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      });
      return { status: response.status, body: await response.text() };
    });
    expect(logoutAll.status, logoutAll.body).toBe(200);
    expect(lastProtectedModuleUrl).toBeTruthy();
    await page.goto(lastProtectedModuleUrl);
    await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
    assertNoCredentialQuery(page.url());
  });

  test('FieldNode management uses exact-host PKCE and explicitly reports unavailable gateway readiness', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    // This acceptance case validates the documented unavailable service state.
    // A configured gateway requires its separate appliance/device acceptance.
    expect(process.env.E2E_PHASE17_FIELDNODE_GATEWAY_STATE,
      'Explicitly acknowledge unconfigured FieldNode gateway; this is not device-readiness acceptance').toBe('unconfigured');
    await page.goto('https://fieldnode.operatoros.net/');
    await expect(page.getByTestId('fieldnode-introduction')).toBeVisible();
    expect((await page.context().cookies()).filter(cookie => cookie.name === 'operatoros_session')).toEqual([]);
    await page.getByRole('region', { name: 'Already own a FieldNode?' })
      .getByRole('link', { name: 'Manage my FieldNodes', exact: true }).click();
    await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
    const authorizationUrl = new URL(page.url());
    expect(authorizationUrl.searchParams.get('client_id')).toBe('operatoros:fieldnode');
    expect(authorizationUrl.searchParams.get('redirect_uri')).toBe('https://fieldnode.operatoros.net/sso');
    expect(authorizationUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorizationUrl.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(authorizationUrl.searchParams.get('state')).toBeTruthy();
    expect(authorizationUrl.searchParams.get('nonce')).toBeTruthy();
    assertNoCredentialQuery(page.url());
    const callback = page.waitForRequest(request => request.isNavigationRequest()
      && new URL(request.url()).origin === 'https://fieldnode.operatoros.net' && new URL(request.url()).pathname === '/sso');
    const management = page.waitForResponse(response => response.request().isNavigationRequest()
      && response.url() === 'https://fieldnode.operatoros.net/manage' && response.status() !== 307);
    await page.getByTestId('input-email').fill(ENTITLED.email);
    await page.getByTestId('input-password').fill(ENTITLED.password);
    await page.getByTestId('button-login').click();
    const callbackUrl = new URL((await callback).url());
    expect([...callbackUrl.searchParams.keys()].sort()).toEqual(['code', 'state']);
    expect(callbackUrl.searchParams.get('state')).toBe(authorizationUrl.searchParams.get('state'));
    const response = await management;
    expect(response.status()).toBe(503);
    expect(response.headers()['content-type']).toMatch(/^text\/html/u);
    const recovery=page.getByTestId('fieldnode-management-recovery');
    await expect(recovery).toHaveAttribute('data-error-code','FIELDNODE_GATEWAY_UNCONFIGURED');
    await expect(recovery.getByRole('heading',{name:'Remote management is not connected yet'})).toBeVisible();
    // The recovery document intentionally denies fetch via CSP. Use a sibling
    // Chromium navigation in the same signed context so the local exact-host
    // resolver (rather than Node DNS) owns the canonical request.
    const manageUrl = 'https://fieldnode.operatoros.net/manage';
    const probe = await page.context().newPage();
    try {
      await probe.route('**/*', async route => {
        const request = route.request();
        if (request.url() !== manageUrl || !request.isNavigationRequest() || request.method() !== 'GET' || request.redirectedFrom()) return route.abort();
        await route.continue({ headers: { ...request.headers(), accept: 'application/json', 'cache-control': 'no-store' } });
      });
      const raw = await probe.goto(manageUrl);
      expect(raw).not.toBeNull();
      expect(raw!.url()).toBe(manageUrl);
      expect(raw!.request().redirectedFrom()).toBeNull();
      expect(raw!.status()).toBe(503);
      expect(raw!.headers()['content-type']).toMatch(/^application\/json/u);
      expect(await raw!.json()).toMatchObject({ code: 'FIELDNODE_GATEWAY_UNCONFIGURED', sign_in_required: true });
    } finally {
      await probe.close();
    }
    await assertHostOnlySession(page.context(), 'fieldnode.operatoros.net');
    await assertNoBrowserCredentialStorage(page);
    assertNoCredentialQuery(page.url());
    testInfo.annotations.push({ type: 'service-readiness', description: 'FieldNode gateway UNAVAILABLE; authentication passed, device management not accepted.' });
    await testInfo.attach('fieldnode-service-readiness', { contentType: 'application/json',
      body: JSON.stringify({ gatewayReady: false, deviceManagementAccepted: false, code: 'FIELDNODE_GATEWAY_UNCONFIGURED' }) });
  });

  test('local logout preserves an authenticated sibling module session', async ({ page }) => {
    test.setTimeout(90_000);
    await login(page, ENTITLED);
    await page.getByTestId('nav-my-apps').click();

    const techDeckPopup = page.waitForEvent('popup');
    await page.getByTestId('button-launch-new-tab-techdeck').click();
    const techDeck = await techDeckPopup;
    await expect(techDeck.getByTestId('techdeck-module-shell')).toBeVisible({ timeout: 30_000 });

    const pulseDeskPopup = page.waitForEvent('popup');
    await page.getByTestId('button-launch-new-tab-pulsedesk').click();
    const pulseDesk = await pulseDeskPopup;
    await expect(pulseDesk.getByTestId('pulsedesk-module-shell')).toBeVisible({ timeout: 30_000 });

    await techDeck.goto('https://techdeck.operatoros.net/logout');
    await expect(techDeck).toHaveURL(/^https:\/\/operatoros\.net\/signed-out\?signed_out=local$/);
    await pulseDesk.reload();
    await expect(pulseDesk.getByTestId('pulsedesk-module-shell')).toBeVisible({ timeout: 30_000 });
    await assertHostOnlySession(pulseDesk.context(), 'pulsedesk.operatoros.net');
  });

  test('tenant denial includes active OutCall and returns no authorization handoff', async ({ page }) => {
    test.setTimeout(60_000);
    await login(page, DENIED);
    const denied = await page.evaluate(async (tenantId) => {
      const issue = async (moduleId: 'techdeck' | 'outcall') => {
        const response = await fetch('/api/sso/issue', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            moduleId,
            tenantId,
            clientId: `operatoros:${moduleId}`,
            redirectUri: `https://${moduleId}.operatoros.net/sso`,
            returnTo: '/',
            state: 's'.repeat(43),
            nonce: 'n'.repeat(43),
            codeChallenge: 'c'.repeat(43),
            codeChallengeMethod: 'S256',
          }),
        });
        return { status: response.status, body: await response.json() };
      };
      return {
        tenant: await issue('techdeck'),
        outcall: await issue('outcall'),
      };
    }, DENIED.tenantId);

    expect(denied.tenant.status).toBe(403);
    expect(denied.tenant.body.code).toBe('MODULE_ACCESS_DENIED');
    expect(denied.tenant.body.launchUrl).toBeUndefined();
    expect(denied.outcall.status).toBe(403);
    expect(denied.outcall.body.code).toBe('MODULE_ACCESS_DENIED');
    expect(denied.outcall.body.launchUrl).toBeUndefined();
    assertNoCredentialQuery(page.url());
    await assertNoBrowserCredentialStorage(page);
  });
});
