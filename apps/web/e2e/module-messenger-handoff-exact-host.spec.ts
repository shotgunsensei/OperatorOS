import { expect, test, type Page } from '@playwright/test';
import { Client } from 'pg';
import { assertLocalBrowserTestEnvironment } from '../../../scripts/parity/lib/database.mjs';
import { establishParitySession, type ParitySession } from './parity-auth';
import { signInToExactAppRoot } from './exact-host-sso';

const TRADE = 'https://tradeflowkit.operatoros.net';
const TECH = 'https://techdeck.operatoros.net';
const ROOT = 'https://operatoros.net';

async function requestJson(page: Page, path: string, method = 'GET', data?: object, tenant?: string) {
  return page.evaluate(async ({ path, method, data, tenant }) => {
    const response = await fetch(path, {
      method, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      headers: { ...(data ? { 'Content-Type': 'application/json' } : {}), ...(tenant ? { 'X-Tenant-Id': tenant } : {}) },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
    return { status: response.status, body: await response.json(), cache: response.headers.get('cache-control') };
  }, { path, method, data, tenant });
}

async function signIn(page: Page, actor: ParitySession) {
  await signInToExactAppRoot(page, ROOT, actor.email, actor.password);
}
async function exactModule(page: Page, url: string, moduleSlug: string, actor: ParitySession) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  // Host-only sessions can require a fresh authentication on a new module
  // despite a valid app session. Retry neither credentials nor navigation:
  // complete the one real challenge only for the exact expected destination.
  const loginHost = 'https://auth.operatoros.net';
  await page.waitForURL(current => current.href === url || (current.origin === loginHost && current.pathname === '/login'), { timeout: 30_000 });
  if (new URL(page.url()).origin === loginHost) {
    const challenge = new URL(page.url());
    expect(challenge.searchParams.get('next')).toBe(url);
    expect(challenge.searchParams.get('code_challenge_method')).toBe('S256');
    // Auth may already have a reusable session and redirect while its URL
    // is briefly observable. Wait for an actual form OR the exact workspace.
    const email = page.getByTestId('input-email');
    const state = await Promise.race([
      page.waitForURL(url, { timeout: 12_000 }).then(() => 'workspace' as const),
      email.waitFor({ state: 'visible', timeout: 12_000 }).then(() => 'form' as const),
    ]);
    if (state === 'form' && new URL(page.url()).origin === loginHost) {
      try {
        await email.fill(actor.email, { timeout: 3_000 });
        await page.getByTestId('input-password').fill(actor.password, { timeout: 3_000 });
        await Promise.all([
          page.waitForURL(url, { timeout: 20_000 }),
          page.getByTestId('button-login').click({ timeout: 3_000 }),
        ]);
      } catch (error) {
        // A known race can remove the form before a fill/click completes.
        // Only the exact resulting module URL is a valid recovery; otherwise
        // report the original failure rather than retrying credentials.
        try { await page.waitForURL(url, { timeout: 5_000 }); }
        catch { throw error; }
      }
    }
  }
  await expect(page).toHaveURL(url, { timeout: 30_000 });
  await expect(page.getByTestId(moduleSlug + '-module-shell')).toBeVisible();
  const cookie = (await page.context().cookies(url)).find(item => item.name === 'operatoros_session');
  expect(cookie).toMatchObject({ domain: new URL(url).hostname, httpOnly: true, secure: true, sameSite: 'Lax' });
}

async function visitMessages(page: Page, moduleSlug: string, tenantName: string, conversationId: string) {
  const original = page.url();
  const trigger = page.getByTestId('tenant-messenger-toggle');
  await expect(trigger).toHaveCount(1);
  await expect(page.getByTestId(moduleSlug + '-module-shell').getByTestId('tenant-messenger-toggle').getByText('Messages', { exact: true })).toBeVisible();
  const bounds = await trigger.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.width).toBeGreaterThanOrEqual(44);
  expect(bounds!.height).toBeGreaterThanOrEqual(44);
  await trigger.click();
  const panel = page.getByTestId('tenant-messenger-panel');
  await expect(panel).toBeVisible();
  // On a repeated open the same conversation may already be selected. If
  // the mobile conversation screen is active, return to its in-panel list.
  const back = panel.getByRole('button', { name: 'Back to conversations' });
  if (await back.isVisible()) await back.click();
  await expect(panel.getByText(tenantName + ' messages', { exact: true })).toBeVisible();
  await panel.getByTestId('messenger-conversation-' + conversationId).click();
  await expect(panel.getByText('No messages yet. Start the conversation below.', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(original);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  const close = panel.getByRole('button', { name: 'Close messenger' });
  await expect(close).toBeVisible({ timeout: 5_000 });
  await close.click();
  await expect(panel).toHaveCount(0);
  await expect(page).toHaveURL(original);
  await expect(trigger).toBeVisible();
  await expect(trigger).toBeFocused();
}

// This is not a delivery/composer proof. It exercises two actual signed
// module hosts, in-place panel navigation, exact work context, and server
// tenant authorization; no message is sent, even to a synthetic recipient.
test('TradeFlowKit and TechDeck signed Messages preserve exact work context and reject the other tenant', async ({ page, browser }) => {
  test.setTimeout(150_000);
  const safety = assertLocalBrowserTestEnvironment(process.env, { requireExactHosts: true });
  const pg = new Client({ connectionString: safety.database.url });
  await pg.connect();
  const teammateContext = await browser.newContext({ ignoreHTTPSErrors: true });
  const neighborContext = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 },
    extraHTTPHeaders: { 'x-forwarded-for': '10.91.70.23' } });
  let cleanupFailure: PromiseRejectedResult | undefined;
  try {
    page.setDefaultTimeout(8_000);
    await page.context().setExtraHTTPHeaders({ 'x-forwarded-for': '10.91.70.21' });
    const owner = await establishParitySession(page.request);
    const teammate = await establishParitySession(teammateContext.request);
    const neighbor = await establishParitySession(neighborContext.request);
    await pg.query("update tenants set name='Messages Proof Alpha' where id=$1", [owner.tenantId]);
    await pg.query("update tenants set name='Messages Proof Beta' where id=$1", [neighbor.tenantId]);
    await pg.query("update users set name='Synthetic alpha colleague' where id=$1", [teammate.userId]);
    await pg.query("insert into tenant_users(tenant_id,user_id,role) values($1,$2,'member')", [owner.tenantId, teammate.userId]);
    await signIn(page, owner);
    await page.setViewportSize({ width: 1440, height: 900 });
    await exactModule(page, TRADE + '/customers', 'tradeflowkit', owner);
    const made = await requestJson(page, '/api/messenger/conversations', 'POST', { participantUserIds: [teammate.userId] });
    expect(made.status).toBeGreaterThanOrEqual(200); expect(made.status).toBeLessThan(300);
    const conversationId = String(made.body.conversation.id);
    expect(conversationId).toMatch(/^[a-f0-9-]{36}$/);

    const customerForm = page.getByTestId('tradeflowkit-customer-create');
    await customerForm.getByLabel('Customer name').fill('Messages proof selected customer');
    await customerForm.getByLabel('Customer email').fill('fixture@example.invalid');
    const [saved] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/modules/tradeflowkit/customers'),
      customerForm.getByRole('button', { name: 'Add customer', exact: true }).click(),
    ]);
    expect(saved.status()).toBe(201);
    const customer = await saved.json();
    await expect(page.getByTestId('tradeflowkit-customer-' + customer.id)).toContainText('Messages proof selected customer');
    await exactModule(page, TRADE + '/quotes/new', 'tradeflowkit', owner);
    const draft = page.getByTestId('tradeflowkit-document-create-form');
    const selected = draft.getByRole('combobox', { name: 'Document customer', exact: true });
    const description = draft.getByLabel('Line-item description');
    await selected.selectOption(customer.id);
    await description.fill('Unsaved work remains selected after Messages');
    const tradeBefore = await pg.query('select * from tradeflowkit_quotes where tenant_id=$1 order by id', [owner.tenantId]);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await visitMessages(page, 'tradeflowkit', 'Messages Proof Alpha', conversationId);
      await expect(selected).toHaveValue(customer.id);
      await expect(description).toHaveValue('Unsaved work remains selected after Messages');
    }
    expect((await pg.query('select * from tradeflowkit_quotes where tenant_id=$1 order by id', [owner.tenantId])).rows).toEqual(tradeBefore.rows);

    await page.setViewportSize({ width: 1440, height: 900 });
    await exactModule(page, TECH + '/clients', 'techdeck', owner);
    const client = await requestJson(page, '/api/modules/techdeck/directory/organizations', 'POST', { name: 'Messages proof managed client', type: 'client' });
    expect(client.status).toBe(201);
    const profile = await requestJson(page, '/api/modules/techdeck/directory/organizations/' + client.body.id + '/profile', 'PUT', { serviceTier: 'managed' });
    expect(profile.status).toBe(200);
    const clientPath = TECH + '/clients/' + client.body.id;
    await exactModule(page, clientPath, 'techdeck', owner);
    const activeClient = page.getByTestId('techdeck-business-directory').locator('.directory-row[data-active="true"]').filter({ hasText: 'Messages proof managed client' });
    await expect(activeClient).toBeVisible();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await visitMessages(page, 'techdeck', 'Messages Proof Alpha', conversationId);
      await expect(activeClient).toBeVisible();
      await expect(page).toHaveURL(clientPath);
    }

    // Independent real neighbor session on both exact module hosts cannot
    // read the known conversation ID or impersonate the original tenant.
    const other = await neighborContext.newPage();
    other.setDefaultTimeout(8_000);
    await signIn(other, neighbor);
    for (const [host, moduleSlug, route] of [[TRADE, 'tradeflowkit', '/customers'], [TECH, 'techdeck', '/clients']]) {
      await exactModule(other, host + route, moduleSlug, neighbor);
      await other.getByTestId('tenant-messenger-toggle').click();
      const panel = other.getByTestId('tenant-messenger-panel');
      await expect(panel.getByText('Messages Proof Beta messages', { exact: true })).toBeVisible();
      await expect(panel.getByTestId('messenger-conversation-' + conversationId)).toHaveCount(0);
      const list = await requestJson(other, '/api/messenger/conversations');
      expect(list.status).toBe(200); expect(list.body.conversations).toEqual([]);
      const direct = await requestJson(other, '/api/messenger/conversations/' + conversationId + '/messages');
      expect(direct.status).toBe(404);
      const wrongTenant = await requestJson(other, '/api/messenger/conversations/' + conversationId + '/messages', 'GET', undefined, owner.tenantId);
      expect([403,404]).toContain(wrongTenant.status);
      expect(JSON.stringify(wrongTenant.body)).not.toContain('Synthetic alpha colleague');
      await panel.getByRole('button', { name: 'Close messenger' }).click();
      await expect(other).toHaveURL(host + route);
    }
    const records = await pg.query('select tenant_id,id from tenant_messenger_conversations where tenant_id=any($1) order by id', [[owner.tenantId, neighbor.tenantId]]);
    expect(records.rows).toEqual([{ tenant_id: owner.tenantId, id: conversationId }]);
    const messages = await pg.query('select count(*)::int as count from tenant_messenger_messages where tenant_id=any($1)', [[owner.tenantId, neighbor.tenantId]]);
    expect(messages.rows[0].count).toBe(0);
  } finally {
    // Always dispose the owned resources without replacing a failed assertion.
    const cleanup = await Promise.allSettled([neighborContext.close(), teammateContext.close(), pg.end()]);
    cleanupFailure = cleanup.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  }
  // Reached only if the test body completed normally; a cleanup failure still
  // fails the proof, but never overwrites the original test failure.
  if (cleanupFailure) throw cleanupFailure.reason;
});
