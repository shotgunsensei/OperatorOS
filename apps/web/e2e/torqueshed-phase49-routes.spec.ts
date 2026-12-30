import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { Client } from 'pg';

const WEB = 'https://torqueshed.operatoros.net';
const API = process.env.E2E_API_URL ?? 'http://127.0.0.1:5001';
const PASSWORD = 'Phase49-Disposable-Only-9!';

async function establishExactHostSession(page: Page) {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  const email = `phase49-exact-${suffix}@example.com`;
  const registration = await page.request.post(`${API}/v1/auth/register`, {
    headers: {
      host: 'auth.operatoros.net',
      'x-forwarded-host': 'auth.operatoros.net',
      'x-forwarded-proto': 'https',
      'x-forwarded-for': `10.89.0.${10 + Math.floor(Math.random() * 200)}`,
    },
    data: { email, password: PASSWORD, name: 'Phase 49 Route Operator' },
  });
  expect(registration.status(), await registration.text()).toBe(202);

  const pg = new Client({ connectionString: databaseUrl });
  await pg.connect();
  try {
    const identity = await pg.query<{ user_id: string; tenant_id: string }>(
      'select id as user_id,current_tenant_id as tenant_id from users where email=$1 limit 1',
      [email],
    );
    expect(identity.rows).toHaveLength(1);
    const elite = await pg.query<{ id: string }>("select id from subscription_plans where slug='elite' and is_active=true limit 1");
    expect(elite.rows).toHaveLength(1);
    await pg.query(
      "insert into subscriptions (user_id,plan_id,status,current_period_start,current_period_end,tenant_id,scope_type) values ($1,$2,'active',now(),now()+interval '30 days',$3,'tenant')",
      [identity.rows[0].user_id, elite.rows[0].id, identity.rows[0].tenant_id],
    );
    await pg.query(
      "insert into tenant_modules (tenant_id,module_id,status,source,allow_all_members) select $1,id,'enabled','included',true from modules where slug='torqueshed' on conflict do nothing",
      [identity.rows[0].tenant_id],
    );
  } finally {
    await pg.end();
  }

  await page.goto(`${WEB}/garage`);
  await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/u);
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(PASSWORD);
  await Promise.all([
    page.waitForURL(/^https:\/\/torqueshed\.operatoros\.net\/garage(?:[?#].*)?$/u, { timeout: 30_000 }),
    page.getByTestId('button-login').click(),
  ]);
  await expect(page.getByTestId('torqueshed-module-shell')).toBeVisible({ timeout: 30_000 });
}

async function sameOriginApi<T>(page: Page, path: string, method = 'GET', body?: Record<string, unknown>): Promise<T> {
  return page.evaluate(async ({ path, method, body }) => {
    const tenantId = window.localStorage.getItem('activeTenantId');
    const response = await fetch(`/api${path}`, {
      method,
      credentials: 'include',
      headers: {
        'content-type': 'application/json',
        ...(tenantId ? { 'x-tenant-id': tenantId } : {}),
        ...(method === 'POST' ? { 'idempotency-key': `phase49:${crypto.randomUUID()}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(payload)}`);
    return payload;
  }, { path, method, body }) as Promise<T>;
}

async function noUnlabelledControls(page: Page) {
  const failures = await page.locator('input,select,textarea').evaluateAll(controls => controls.flatMap(control => {
    const node = control as HTMLInputElement;
    const rect = node.getBoundingClientRect();
    if (!rect.width || !rect.height || getComputedStyle(node).visibility === 'hidden') return [];
    return node.getAttribute('aria-label') || node.getAttribute('aria-labelledby') ||
      (node.id && document.querySelector(`label[for="${CSS.escape(node.id)}"]`)) || node.closest('label')
      ? [] : [node.outerHTML.slice(0, 140)];
  }));
  expect(failures).toEqual([]);
}

test.describe('Phase 49 TorqueShed route application', () => {
  test.setTimeout(300_000);

  test('canonical pages, records, aliases, history, responsive shell, and focused loading remain honest', async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
    await establishExactHostSession(page);
    // The expected unauthenticated bootstrap can log its 401 before exact-host
    // SSO redirects to login; route assertions begin after the session exists.
    consoleErrors.length = 0;
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });

    const vehicle = await sameOriginApi<{ id: string }>(page, '/modules/torqueshed/vehicles', 'POST', {
      nickname: 'Phase 49 Blackbird', year: 2019, make: 'Ford', model: 'Mustang', engine: '5.0L', visibility: 'private',
    });
    const build = await sameOriginApi<{ id: string }>(page, '/modules/torqueshed/builds', 'POST', {
      vehicleId: vehicle.id, title: 'Phase 49 route build', description: 'Route migration proof', visibility: 'private', budgetMinor: 50000,
    });
    const diagnostic = await sameOriginApi<{ id: string }>(page, '/modules/torqueshed/diagnostics', 'POST', {
      vehicleId: vehicle.id, title: 'Phase 49 no-start', customerConcern: 'Intermittent crank with no start', symptoms: 'No fuel pressure', visibility: 'private',
    });
    const bayResult = await sameOriginApi<{ bay: { id: string } }>(page, '/modules/torqueshed/live-bays', 'POST', {
      vehicleId: vehicle.id, title: 'Phase 49 diagnostic bay', visibility: 'private',
    });
    const listing = await sameOriginApi<{ id: string }>(page, '/modules/torqueshed/marketplace/listings', 'POST', {
      title: 'Phase 49 scan tool', description: 'Tenant-scoped route listing', categorySlug: 'tools', type: 'sell', condition: 'working', priceMinor: 500,
    });

    const routes: Array<[string, string, string]> = [
      ['/', 'torqueshed-dashboard', 'Garage overview'],
      ['/garage', 'torqueshed-garage', 'Garage'],
      ['/garage/vehicles/new', 'torqueshed-garage', 'Add vehicle'],
      [`/garage/vehicles/${vehicle.id}`, 'torqueshed-garage', 'Vehicle detail'],
      ['/service', 'torqueshed-service', 'Service'],
      ['/builds', 'torqueshed-builds', 'Builds'],
      [`/builds/${build.id}`, 'torqueshed-builds', 'Build detail'],
      ['/journal', 'torqueshed-journal', 'Journal'],
      ['/diagnostics', 'torqueshed-diagnostics', 'Diagnostics'],
      ['/diagnostics/new', 'torqueshed-diagnostics', 'New diagnostic'],
      [`/diagnostics/${diagnostic.id}`, 'torqueshed-diagnostic-timeline', 'Diagnostic detail'],
      [`/diagnostics/${diagnostic.id}/assist`, 'torqueshed-torque-assist', 'Torque Assist'],
      ['/live-bays', 'torqueshed-live-bay', 'Live bays'],
      [`/live-bays/${bayResult.bay.id}`, 'torqueshed-live-bay', 'Live bay detail'],
      ['/templates', 'torqueshed-templates', 'Templates and vendors'],
      ['/marketplace', 'torqueshed-marketplace', 'Marketplace'],
      [`/marketplace/${listing.id}`, 'torqueshed-marketplace-listing-actions', 'Marketplace listing'],
      ['/community', 'torqueshed-community', 'Community'],
      ['/profile', 'torqueshed-profile-route', 'Profile'],
      ['/billing/credits', 'torqueshed-credits-route', 'Credits and usage'],
      ['/activity', 'torqueshed-activity-route', 'Activity'],
      ['/search', 'torqueshed-search-route', 'Search'],
      ['/exports', 'torqueshed-exports-route', 'Exports'],
      ['/settings', 'torqueshed-settings-route', 'Settings'],
    ];
    for (const [path, testId, heading] of routes) {
      const response = await page.goto(`${WEB}${path}`, { waitUntil: 'networkidle' });
      expect(response?.status(), path).toBeLessThan(400);
      await expect(page.getByTestId(testId)).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('torqueshed-route-header').getByRole('heading', { name: heading })).toBeVisible();
      await expect(page.locator('body')).not.toContainText(/coming soon|not implemented|placeholder action/iu);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${path} overflow`).toBeLessThanOrEqual(1);
      await noUnlabelledControls(page);
    }

    await page.goto(`${WEB}/profile`);
    const profile = page.getByTestId('torqueshed-profile-route');
    await expect(profile.getByRole('link', { name: 'Open garage' })).toHaveAttribute('href', '/garage');
    await expect(profile.getByRole('link', { name: 'Open build journal' })).toHaveAttribute('href', '/journal');
    await profile.getByRole('radio', { name: 'Redline' }).check();
    await expect(profile.getByRole('status')).toHaveText('Saved on this browser.');
    await page.reload();
    await expect(profile.getByRole('radio', { name: 'Redline' })).toBeChecked();
    await page.setViewportSize({ width: 390, height: 844 });
    const workshopCover = profile.getByRole('radio', { name: 'The Workshop' });
    const detailCover = profile.getByRole('radio', { name: 'Under the Hood' });
    await expect(workshopCover).toBeChecked();
    await workshopCover.focus();
    await workshopCover.press('ArrowRight');
    await expect(detailCover).toBeChecked();
    await expect(profile.getByTestId('torqueshed-profile-cover')).toHaveCSS('background-image', /torqueshed-garage-detail-hero\.webp/u);
    await expect(profile.getByText('Cover choices stay in this browser. Nothing is published or synced.')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await page.reload();
    await expect(detailCover).toBeChecked();
    await expect(profile.getByRole('radio', { name: 'Redline' })).toBeChecked();
    const covers = [
      ['Classic Muscle', 'torqueshed-classic-muscle-cover.webp'],
      ['Trail Built', 'torqueshed-trail-built-cover.webp'],
      ['Track Day', 'torqueshed-track-day-cover.webp'],
    ] as const;
    for (const [label, file] of covers) {
      await profile.getByRole('radio', { name: label, exact: true }).check();
      await expect(profile.getByTestId('torqueshed-profile-cover')).toHaveCSS('background-image', new RegExp(file.replace('.', '\\.')));
      expect(await page.evaluate(async name => {
        const image = new Image();
        image.src = `/app-brand/${name}`;
        await image.decode();
        return image.naturalWidth > 0;
      }, file)).toBe(true);
    }
    await profile.getByRole('radio', { name: 'Track Green' }).check();
    await page.reload();
    await expect(profile.getByRole('radio', { name: 'Track Day', exact: true })).toBeChecked();
    await expect(profile.getByRole('radio', { name: 'Track Green' })).toBeChecked();
    await profile.getByRole('button', { name: 'Reset garage appearance' }).click();
    await expect(workshopCover).toBeChecked();
    await expect(profile.getByRole('radio', { name: 'Apex' })).toBeChecked();
    await page.reload();
    await expect(workshopCover).toBeChecked();
    await expect(profile.getByRole('radio', { name: 'Apex' })).toBeChecked();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 1440, height: 1000 });

    await page.goto(`${WEB}/maintenance`);
    await expect(page).toHaveURL(`${WEB}/service`);
    await page.goto(`${WEB}/dashboard`);
    await expect(page).toHaveURL(`${WEB}/`);

    await page.goto(`${WEB}/garage`);
    await page.getByTestId('torqueshed-sidebar-diagnostics').click();
    await expect(page).toHaveURL(`${WEB}/diagnostics`);
    await page.goBack();
    await expect(page).toHaveURL(`${WEB}/garage`);
    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.getByTestId('torqueshed-sidebar-garage')).toHaveAttribute('aria-current', 'page');

    const torqueApiCalls: string[] = [];
    const capture = (response: { url(): string }) => {
      const url = response.url();
      if (url.includes('/api/modules/torqueshed/')) torqueApiCalls.push(new URL(url).pathname);
    };
    page.on('response', capture);
    const [browserStatus] = await Promise.all([
      page.waitForResponse(response =>
        new URL(response.url()).pathname === '/api/modules/torqueshed/torque-assist/status' &&
        response.request().method() === 'GET' && response.ok()),
      page.goto(`${WEB}/billing/credits`, { waitUntil: 'networkidle' }),
    ]);
    const readyFixtureStatus = await browserStatus.json();
    expect(readyFixtureStatus.purchaseReadiness).toMatchObject({ ready: true, providerMode: 'test' });
    page.off('response', capture);
    expect(torqueApiCalls.some(path => path.endsWith('/token-ledger'))).toBeTruthy();
    expect(torqueApiCalls.some(path => path.endsWith('/torque-assist/status'))).toBeTruthy();
    expect(torqueApiCalls.some(path => /\/builds|\/reminders|\/vendors|\/diagnostic-templates/u.test(path))).toBeFalsy();
    await expect(page.getByRole('button', { name: /Roadside 25,000 credits · \$5\.00/iu })).toBeEnabled();
    await expect(page.getByTestId('torque-credit-test-mode')).toHaveText('Test-mode credit packs. No real money will be charged.');

    await page.goto(`${WEB}/billing/credits?diagnostic=not-in-this-garage`);
    await expect(page.getByText('That diagnostic is not available. Select a diagnostic from this garage.')).toBeVisible();
    const roadside = page.getByRole('button', { name: /Roadside 25,000 credits · \$5\.00/iu });
    await expect(roadside).toBeDisabled();
    const diagnosticPicker = page.getByRole('combobox', { name: 'Diagnostic session for credit purchase' });
    await diagnosticPicker.selectOption(String(diagnostic.id));
    await expect(roadside).toBeEnabled();
    await expect(page.getByText('That diagnostic is not available. Select a diagnostic from this garage.')).toHaveCount(0);
    await page.setViewportSize({width:390,height:844});
    const planner=page.getByTestId('torque-credit-plan');
    const ledgerBefore=await sameOriginApi<{availableBalance:number;entries:unknown[];purchases:unknown[]}>(page,'/modules/torqueshed/token-ledger');
    const mutations:string[]=[];
    const captureMutation=(request:{url():string;method():string})=>{if(request.url().includes('/api/modules/torqueshed/')&&request.method()!=='GET')mutations.push(request.method());};
    page.on('request',captureMutation);
    const [estimateReply]=await Promise.all([
      page.waitForResponse(response=>new URL(response.url()).pathname===`/api/modules/torqueshed/diagnostics/${diagnostic.id}/torque-assist/context`&&response.request().method()==='GET'&&response.ok()),
      planner.getByRole('button',{name:'Check current analysis estimate',exact:true}).click(),
    ]);
    const currentEstimate=await estimateReply.json();
    expect(currentEstimate.diagnosticSessionId).toBe(diagnostic.id);
    await expect(planner).toContainText(`${Number(currentEstimate.estimatedUnits).toLocaleString()} credits`);
    await expect(planner).toContainText(`${ledgerBefore.availableBalance.toLocaleString()} credits`);
    if(currentEstimate.estimatedUnits>ledgerBefore.availableBalance)await expect(planner.getByLabel('Read-only eligible credit pack comparison')).toContainText('Test prices only');
    else await expect(planner).toContainText('Available credits cover this current estimate.');
    await expect(planner.getByRole('link',{name:'Review selected diagnostic in Torque Assist'})).toHaveAttribute('href',`/diagnostics/${diagnostic.id}/assist`);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    const ledgerAfter=await sameOriginApi<typeof ledgerBefore>(page,'/modules/torqueshed/token-ledger');
    expect(ledgerAfter).toMatchObject({availableBalance:ledgerBefore.availableBalance,entries:ledgerBefore.entries,purchases:ledgerBefore.purchases});
    page.off('request',captureMutation);expect(mutations).toEqual([]);
    await diagnosticPicker.selectOption('');
    await expect(planner.getByRole('button',{name:'Check current analysis estimate'})).toBeDisabled();
    await expect(planner.getByText('Current estimated requirement')).toHaveCount(0);
    await expect(diagnosticPicker).toHaveValue('');
    await expect(roadside).toBeDisabled();
    // Replay the signed fixture response with only readiness disabled. Node's
    // route.fetch does not use Chromium's disposable exact-host DNS mapping.
    const statusPath = `${WEB}/api/modules/torqueshed/torque-assist/status`;
    await page.route(statusPath, async (route) => {
      await route.fulfill({ status: 200, json: {
        ...readyFixtureStatus,
        payments: { ...readyFixtureStatus.payments, state: 'disabled' },
        purchaseReadiness: {
          ...readyFixtureStatus.purchaseReadiness, ready: false, providerMode: 'disabled',
          code: 'TORQUE_PAYMENT_PROVIDER_DISABLED',
          userMessage: 'Credit checkout is unavailable. Nothing will be charged.',
        },
      } });
    });
    await page.goto(`${WEB}/billing/credits`);
    await expect(page.getByTestId('torque-credit-purchase-readiness')).toContainText('Credit checkout is unavailable.');
    await expect(page.getByText('Ask your OperatorOS platform administrator to review checkout setup, then refresh credits and pricing.')).toBeVisible();
    await expect(page.getByRole('link',{name:'Open platform credit checkout setup'})).toHaveCount(0);
    await expect(page.getByTestId('torque-credit-test-mode')).toHaveCount(0);
    await expect(roadside).toBeDisabled();
    await page.unroute(statusPath);
    // No checkout invocation: payment is outside this UI regression test.

    for (const path of ['/', `/diagnostics/${diagnostic.id}/assist`, '/billing/credits', '/settings']) {
      await page.goto(`${WEB}${path}`, { waitUntil: 'networkidle' });
      const accessibility = await new AxeBuilder({ page }).analyze();
      expect(accessibility.violations, `${path} accessibility`).toEqual([]);
    }

    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${WEB}/billing/credits`, { waitUntil: 'networkidle' });
    await page.screenshot({ path: 'test-results/playwright/torqueshed-phase49-credits-desktop.png', fullPage: true, animations: 'disabled' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${WEB}/garage`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'Open TorqueShed navigation' }).click();
    await expect(page.getByTestId('torqueshed-module-sidebar')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: 'test-results/playwright/torqueshed-phase49-garage-mobile.png', fullPage: true, animations: 'disabled' });

    expect(consoleErrors.filter(error => !/favicon|Download the React DevTools/iu.test(error))).toEqual([]);
  });
});

test('exact credit checkout intent survives a lost reply and reload, then permits a fresh settled purchase',async ({page})=>{
  test.setTimeout(120_000);
  await establishExactHostSession(page);
  await page.setViewportSize({width:390,height:844});
  const vehicle=await sameOriginApi<{id:string}>(page,'/modules/torqueshed/vehicles','POST',{nickname:'Synthetic checkout garage',year:2019,make:'Ford',model:'Mustang',visibility:'private'});
  const first=await sameOriginApi<{id:string}>(page,'/modules/torqueshed/diagnostics','POST',{vehicleId:vehicle.id,title:'Synthetic diagnostic first',customerConcern:'Test fixture only',visibility:'private'});
  const second=await sameOriginApi<{id:string}>(page,'/modules/torqueshed/diagnostics','POST',{vehicleId:vehicle.id,title:'Synthetic diagnostic second',customerConcern:'Test fixture only',visibility:'private'});
  const ready=await sameOriginApi<{purchaseReadiness:{providerMode:string;ready:boolean;catalogVersion:string};packages:Array<{key:string;name:string;units:number;amountMinor:number;currency:string}>}>(page,'/modules/torqueshed/torque-assist/status');
  expect(ready.purchaseReadiness).toMatchObject({ready:true,providerMode:'test'});
  const quote=ready.packages.find(item=>item.name==='Roadside')!;
  expect(quote).toBeDefined();
  const ids=['b0000000-0000-4000-8000-000000000001','b0000000-0000-4000-8000-000000000002'];
  let credited=false;
  const requests:Array<{key:string;body:{diagnosticSessionId:string;packageKey:string}}>=[];
  // Every checkout POST and status lookup is intercepted. No payment provider action occurs.
  await page.route('**/api/modules/torqueshed/token-purchases/checkout',async route=>{
    expect(route.request().method()).toBe('POST');
    const body=route.request().postDataJSON();
    const key=route.request().headers()['idempotency-key'];
    requests.push({key,body});
    if(requests.length===1){await route.abort('connectionreset');return;}
    const id=requests.length===2?ids[0]:ids[1];
    await route.fulfill({json:{purchase:{id,diagnosticSessionId:body.diagnosticSessionId,packageKey:body.packageKey,units:String(quote.units),
      amountMinor:String(quote.amountMinor),currency:quote.currency,providerMode:'test',catalogVersion:ready.purchaseReadiness.catalogVersion,status:'checkout_open',providerCheckoutUrl:null},
      replayed:requests.length===2}});
  });
  await page.route('**/api/modules/torqueshed/token-purchases/*/status',async route=>{
    const id=new URL(route.request().url()).pathname.split('/').at(-2)!;
    expect(ids).toContain(id);
    const settled=credited&&id===ids[0];
    await route.fulfill({json:{purchaseId:id,diagnosticSessionId:id===ids[0]?first.id:second.id,packageKey:quote.key,
      units:quote.units,amountMinor:quote.amountMinor,currency:quote.currency,providerMode:'test',catalogVersion:ready.purchaseReadiness.catalogVersion,
      state:settled?'credited':'checkout_open',terminal:settled,credited:settled,balance:quote.units,
      authority:'operatoros_ledger',settlementPolicy:{state:'none',units:0},failureCode:null,paymentIntentId:null,checkoutCreatedAt:null,creditedAt:null,updatedAt:new Date().toISOString()}});
  });
  await page.goto(`${WEB}/billing/credits?diagnostic=${first.id}`);
  const roadside=page.getByRole('button',{name:/Roadside 25,000 credits/iu});
  const picker=page.getByRole('combobox',{name:'Diagnostic session for credit purchase'});
  await expect(roadside).toBeEnabled();
  await roadside.click();
  await expect(page.getByText('One checkout is unresolved')).toBeVisible();
  await expect(roadside).toBeDisabled();
  await page.reload();
  await expect(page.getByText('One checkout is unresolved')).toBeVisible();
  await expect(picker).toBeDisabled();
  await expect(picker).toHaveValue(first.id);
  await page.getByRole('button',{name:'Retry exact checkout'}).click();
  await expect(page.getByTestId('torque-purchase-status')).toContainText('Verifying payment');
  expect(requests).toHaveLength(2);
  expect(requests[1]).toEqual(requests[0]);
  credited=true;
  await page.getByRole('button',{name:'Check exact purchase status'}).click();
  await expect(page.getByTestId('torque-purchase-status')).toContainText('Credits added');
  await expect(picker).toBeEnabled();
  await picker.selectOption(second.id);
  await expect(roadside).toBeEnabled();
  await roadside.click();
  await expect.poll(()=>requests.length).toBe(3);
  expect(requests[2].body.diagnosticSessionId).toBe(second.id);
  expect(requests[2].key).not.toBe(requests[0].key);
});


test('390px featured garage ride uses exact owned vehicle and saves real specs without changing visibility',async({page})=>{
 test.setTimeout(180_000);await establishExactHostSession(page);
 const vehicle=await sameOriginApi<{id:string;version:number}>(page,'/modules/torqueshed/vehicles','POST',{nickname:'Fixture Night Runner',year:1969,make:'Chevrolet',model:'Camaro',engine:'350 V8',transmission:'Muncie',drivetrain:'RWD',visibility:'private'});
 await page.setViewportSize({width:390,height:844});await page.goto(`${WEB}/profile`);
 const feature=page.getByTestId('torqueshed-featured-ride');await expect(feature).toBeVisible();
 await feature.getByLabel('Featured vehicle').selectOption(vehicle.id);await expect(feature.getByRole('heading',{name:'Fixture Night Runner'})).toBeVisible();await expect(feature.getByText('350 V8',{exact:true})).toBeVisible();
 await expect(feature.getByRole('link',{name:'Open featured vehicle record'})).toHaveAttribute('href',`/garage/vehicles/${vehicle.id}`);
 await feature.getByRole('button',{name:'Edit featured vehicle details'}).click();await feature.getByLabel('Vehicle nickname').fill('Fixture Redline');await feature.getByLabel('Engine specification').fill('383 stroker');await feature.getByRole('button',{name:'Save native vehicle details'}).click();
 await expect(feature.getByText('Garage details saved to your vehicle record. Visibility unchanged.')).toBeVisible();
 const confirmed=await sameOriginApi<{vehicle:{nickname:string;engine:string;visibility:string;version:number}}>(page,`/modules/torqueshed/vehicles/${vehicle.id}`);
 expect(confirmed.vehicle).toMatchObject({nickname:'Fixture Redline',engine:'383 stroker',visibility:'private',version:vehicle.version+1});
 await page.reload();await expect(feature.getByRole('heading',{name:'Fixture Redline'})).toBeVisible();await expect(feature.getByText('383 stroker',{exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});
