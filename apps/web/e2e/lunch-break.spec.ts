import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

// The dedicated hub config and the shared release harness both target the
// task-owned local server. No production host or account is a test target.
const baseURL =
  process.env.LUNCH_BREAK_TEST_URL || process.env.E2E_WEB_URL || 'http://127.0.0.1:5123';
const target = new URL(baseURL);
if (
  !['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) ||
  target.protocol !== 'http:' ||
  target.username ||
  target.password ||
  target.search ||
  target.hash ||
  target.pathname !== '/'
) {
  throw new Error('Lunch Break browser acceptance requires a plain loopback HTTP origin');
}
test.use({ baseURL });

test.beforeEach(async ({ context }) => {
  // Browser traffic stays local. The external-link test installs a later
  // synthetic destination handler; it never contacts the real game.
  await context.route('**/*', (route) => {
    const host = new URL(route.request().url()).hostname;
    return ['127.0.0.1', 'localhost', '[::1]'].includes(host) ? route.continue() : route.abort();
  });
  await context.routeWebSocket('**/*', (socket) => socket.close());
});

test('public hub shows six games and verified external game websites, free access and no auth requests', async ({
  page,
}) => {
  const apiRequests: string[] = [];
  page.on('request', (request) => {
    if (/\/(?:api|v1)\//.test(new URL(request.url()).pathname)) apiRequests.push(request.url());
  });
  await page.goto('/lunch-break');
  await expect(page.getByRole('heading', { name: 'Good work. Great break.' })).toBeVisible();
  await expect(page.locator('article')).toHaveCount(6);
  for (const id of ['scrapshift', 'roaming-garden', 'neon-racer', 'kage', 'shadow-ducks']) {
    const card = page.getByTestId(`game-${id}`);
    await expect(card.getByRole('link')).toHaveCount(1);
    await expect(card).toContainText('Game website');
  }
  await expect(page.getByTestId('game-pool-hall').getByRole('link')).toHaveAttribute(
    'href',
    'https://operatorpoolhall.operatoros.net/',
  );
  const shadow = page.getByTestId('game-shadow-ducks');
  await expect(shadow.getByRole('link')).toHaveAttribute('href','https://shadowducks.operatoros.net/');
  await expect(shadow.getByTestId('img-app-logo-shadow-ducks')).toHaveAttribute('data-app-brand','logo');
  const studio = page.getByRole('region', { name: 'Make some music.' }).getByRole('link', { name: /Open NinjaDAW/ });
  await expect(studio).toBeVisible();
  await expect(studio).toHaveAttribute('href', 'https://shotgunninjas.studio');
  await expect(studio).toHaveAttribute('target', '_blank');
  await expect(studio).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(page.getByText('Free for everyone.', { exact: false })).toBeVisible();
  expect(apiRequests).toEqual([]);
});

test('keyboard skip and jump navigation reach the selected game and launch link', async ({
  page,
}) => {
  await page.goto('/lunch-break');
  await expect(page.getByRole('heading', { name: 'Good work. Great break.' })).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to games' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#games')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(
    page
      .getByRole('navigation', { name: 'Jump to a game' })
      .getByRole('link', { name: 'Pool Hall', exact: true }),
  ).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('game-pool-hall')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: /Open Pool Hall/ })).toBeFocused();
  await page
    .getByRole('navigation', { name: 'Jump to a game' })
    .getByRole('link', { name: 'Kage', exact: true })
    .click();
  await expect(page.getByTestId('game-kage')).toBeFocused();
  await page.getByRole('navigation',{name:'Jump to a game'}).getByRole('link',{name:'Shotgun Ninjas: Shadow Ducks',exact:true}).click();
  await expect(page.getByTestId('game-shadow-ducks')).toBeFocused();
});

for (const width of [320, 390, 768, 1440]) {
  test(`responsive hub has no horizontal overflow at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/lunch-break');
    await expect(page.getByRole('heading', { name: 'Good work. Great break.' })).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    for (const id of ['pool-hall', 'scrapshift', 'roaming-garden', 'neon-racer', 'kage', 'shadow-ducks']) {
      await expect(page.getByTestId(`game-${id}`)).toBeVisible();
    }
    if (width === 390 || width === 1440)
      await page.screenshot({
        path: `output/playwright/lunch-break/hub-${width}.png`,
        fullPage: true,
      });
  });
}

for (const [name,host] of [['Pool Hall','operatorpoolhall.operatoros.net'],['Shadow Ducks','shadowducks.operatoros.net']] as const) test('external '+name+' launch opens a separate tab without credentials, referrer or opener', async ({
  context,
  page,
}) => {
  let externalHeaders: Record<string, string> = {};
  await context.route('https://'+host+'/**', async (route) => {
    externalHeaders = await route.request().allHeaders();
    await route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>Isolated external destination fixture</title><p>Fixture only</p>',
    });
  });
  await page.goto('/lunch-break?tenant=must-not-forward&code=must-not-forward');
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('link', { name: new RegExp('Open '+name) }).click();
  const popup = await popupPromise;
  await popup.waitForLoadState();
  expect(popup.url()).toBe('https://'+host+'/');
  expect(await popup.evaluate(() => window.opener === null)).toBe(true);
  expect(externalHeaders.referer).toBeUndefined();
  expect(externalHeaders.cookie).toBeUndefined();
  await popup.close();
});

test('public hub passes WCAG A/AA accessibility checks', async ({ page }) => {
  await page.goto('/lunch-break');
  await expect(page.getByRole('heading', { name: 'Good work. Great break.' })).toBeVisible();
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(result.violations).toEqual([]);
});

test('built Next exact-host routing serves the hub and rejects private routes without issuing cookies', async ({
  request,
}) => {
  for (const host of [
    'lunchbreak.operatoros.net',
    'LUNCHBREAK.OPERATOROS.NET:443',
    'lunchbreak.operatoros.net.',
  ]) {
    const root = await request.get('/', { headers: { host } });
    expect(root.status()).toBe(200);
    expect(await root.text()).toContain('Great break.');
    expect(root.headers()['set-cookie']).toBeUndefined();
    expect(root.headers()['referrer-policy']).toBe('no-referrer');
    for(const path of ['/app-brand/shadow-ducks-hero.webp','/app-logos/shadow-ducks.png']){
      const asset=await request.get(path,{headers:{host}});
      expect(asset.status(),host+path).toBe(200);
      expect(asset.headers()['content-type']).toMatch(/^image\//);
    }
    for (const path of ['/api/auth/me', '/sso?code=opaque', '/app', '/logout', '/.env']) {
      const response = await request.get(path, {
        headers: { host, 'x-forwarded-host': 'app.operatoros.net' },
        maxRedirects: 0,
      });
      expect(response.status(), host + path).toBe(404);
      expect(response.headers()['set-cookie']).toBeUndefined();
      expect(response.headers().location).toBeUndefined();
    }
  }
});

test('ordinary free-user UI exposes Lunch Break and preserves the independent Pool Hall card', async ({
  context,
  page,
}) => {
  page.on('pageerror', (error) => console.error('SYNTHETIC_UI_PAGE_ERROR', error.message));
  const origin = new URL(baseURL).origin;
  await context.addCookies([
    { name: 'operatoros_session', value: 'synthetic-ui-only-never-verified', url: origin },
  ]);
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, '');
    let body: unknown;
    if (path === '/auth/me')
      body = {
        user: {
          id: 'local-ui-user',
          name: 'Local browser fixture',
          email: 'fixture@example.test',
          role: 'user',
          platformRole: 'user',
          status: 'active',
          currentTenantId: 'local-ui-tenant',
        },
      };
    else if (path === '/me/tenants')
      body = {
        tenants: [
          {
            id: 'local-ui-tenant',
            slug: 'local-fixture',
            name: 'Local fixture',
            role: 'member',
            status: 'active',
          },
        ],
        activeTenantId: 'local-ui-tenant',
      };
    else if (path === '/modules' || path === '/me/modules')
      body = {
        modules: [
          {
            module: {
              slug: 'ninja-pool-hall',
              name: 'Operator Pool Hall',
              status: 'live',
              category: 'support',
              ord: 1,
            },
            unlocked: true,
            cta: 'open',
            access_source: 'plan',
          },
        ],
      };
    else if (path.includes('trial')) body = { trial: null };
    await route.fulfill(
      body === undefined
        ? { status: 404, json: { error: 'No synthetic fixture for this endpoint' } }
        : { json: body },
    );
  });
  await page.goto('/app');
  await expect(page.getByTestId('page-my-apps')).toBeVisible();
  const desktop = page.getByTestId('workspace-desktop');
  await expect(desktop).toBeVisible();
  await page.getByTestId('button-open-sidebar').click();
  const navEntry = page.getByTestId('nav-lunch-break');
  await expect(navEntry).toHaveAttribute('href', '/lunch-break');
  await page.keyboard.press('Escape');
  await expect(navEntry).not.toBeVisible();
  await expect(page.getByTestId('lunch-break-entry')).toBeVisible();
  const gameEntry=desktop.getByRole('region',{name:'Lunch Break'}).getByRole('link',{name:'Shotgun Ninjas: Shadow Ducks',exact:true});
  await expect(gameEntry).toHaveAttribute('href','/lunch-break#shadow-ducks');
  await expect(
    desktop.getByRole('region', { name: 'Secondary modules' }).getByText('Operator Pool Hall', { exact: true }),
  ).toHaveCount(0);
  await page.getByTestId('lunch-break-entry').click();
  await expect(page).toHaveURL(/\/lunch-break$/);
  await expect(page.locator('article')).toHaveCount(6);
  await expect(page.getByTestId('game-pool-hall').getByRole('link')).toBeVisible();
});
