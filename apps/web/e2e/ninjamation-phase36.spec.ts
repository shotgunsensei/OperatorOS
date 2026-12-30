import { expect, test, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { assertLocalBrowserTestEnvironment } from '../../../scripts/parity/lib/database.mjs';
import { establishParitySession } from './parity-auth';

type PgClient={connect():Promise<void>;end():Promise<void>;query<T=Record<string,unknown>>(
  sql:string,values?:unknown[],):Promise<{rows:T[]}>};
const {Client}=createRequire(import.meta.url)('pg') as {Client:new(options:{connectionString:string})=>PgClient};

const exactHost = process.env.E2E_PRODUCTION_HOSTS === '1';
const WEB = exactHost ? 'https://scriptops.operatoros.net' : (process.env.E2E_WEB_URL ?? 'http://127.0.0.1:5000');
const API = process.env.E2E_API_URL ?? 'http://127.0.0.1:5001';
const deterministicOnly = process.env.CI === 'true' && process.env.OPERATOROS_DETERMINISTIC_PROVIDER_MODE === '1';
const inertSource = 'param([string]$Path)\nGet-Item -LiteralPath $Path -ErrorAction Stop';

async function assertActualDisposableTarget(pg: PgClient, url: string) {
  const target = new URL(url);
  const result = await pg.query<{ safe: boolean }>(
    `SELECT current_database()=$1 AND (inet_server_addr()<<='127.0.0.0/8' OR inet_server_addr()='::1') AS safe`,
    [target.pathname.slice(1)],
  );
  expect(result.rows[0]?.safe, 'Refusing to provision Script Ops fixtures outside disposable loopback PostgreSQL').toBe(true);
}

async function grantPro(tenantId: string) {
  const {database}=assertLocalBrowserTestEnvironment(process.env);
  const pg = new Client({ connectionString: database.url });
  await pg.connect();
  try {
    await assertActualDisposableTarget(pg,database.url);
    await pg.query(`insert into tenant_entitlements(tenant_id,entitlement_key,entitlement_type,source,active)
      values($1,'ninjamation.pro','companion_module','admin',true)`, [tenantId]);
  } finally { await pg.end(); }
}

async function exactHostSession(page: Page) {
  const {database}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const email = `phase36-${Date.now()}@example.com`; const password = 'Phase36-Disposable-Only-9!';
  const registration = await page.request.post(`${API}/v1/auth/register`, {
    headers: { host: 'auth.operatoros.net', 'x-forwarded-host': 'auth.operatoros.net', 'x-forwarded-proto': 'https' },
    data: { email, password, name: 'Phase 36 Exact Host' },
  });
  expect(registration.status(), await registration.text()).toBe(202);
  const pg = new Client({ connectionString: database.url }); await pg.connect();
  try {
    await assertActualDisposableTarget(pg,database.url);
    const identity = await pg.query<{ tenant_id: string }>('select current_tenant_id as tenant_id from users where email=$1', [email]);
    await pg.query(`insert into tenant_modules(tenant_id,module_id,status,source,allow_all_members)
      select $1,id,'enabled','admin',true from modules where slug='ninjamation'
      on conflict(tenant_id,module_id) do update set status='enabled',allow_all_members=true`, [identity.rows[0]!.tenant_id]);
    await pg.query(`insert into tenant_entitlements(tenant_id,entitlement_key,entitlement_type,source,active)
      values($1,'ninjamation.pro','companion_module','admin',true)`, [identity.rows[0]!.tenant_id]);
  } finally { await pg.end(); }
  await page.goto(`${WEB}/library`);
  await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
  await page.getByTestId('input-email').fill(email); await page.getByTestId('input-password').fill(password);
  await Promise.all([page.waitForURL(/^https:\/\/scriptops\.operatoros\.net\/library/), page.getByTestId('button-login').click()]);
}

test.describe('Script Ops complete product (stable Phase 36 API contract)', () => {
  test.setTimeout(180_000);
  test.beforeEach(async ({ page }) => {
    assertLocalBrowserTestEnvironment(process.env);
    if (exactHost) await exactHostSession(page);
    else { const session = await establishParitySession(page.request); await grantPro(session.tenantId); }
  });


  test('creates, reviews, approves and downloads exact inert Script Ops content', async ({ page }) => {
    const prefix = exactHost ? '' : '/modules/ninjamation';
    await page.goto(`${WEB}${prefix}/library`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('shell-ninjamation')).toBeVisible();
    await expect(page.getByTestId('notice-ninjamation-no-execution')).toContainText('never executes script source');
    await expect(page.getByText('Script Ops administrator', { exact: true })).toBeVisible({timeout:15_000});
    const control = page.locator('summary').filter({hasText:/^Workspace settings$/});
    await expect(control).toBeVisible({timeout:15_000});
    await control.click();
    const settings = page.getByRole('link', { name: 'Administration', exact: true });
    await expect(settings).toBeVisible();
    await settings.click();
    await expect(page.getByRole('heading',{name:'Script Ops administration',exact:true})).toBeVisible();

    const name = `Phase 36 browser ${Date.now()}`;
    await page.getByTestId('input-ninjamation-name').fill(name);
    await page.getByTestId('select-ninjamation-language').selectOption('powershell');
    await page.getByTestId('select-ninjamation-risk').selectOption('low');
    await page.getByTestId('textarea-ninjamation-content').fill(inertSource);
    await page.getByTestId('button-ninjamation-save').click();
    await expect(page).toHaveURL(/\/scripts\/[a-f0-9-]+$/);
    await expect(page.locator('#ninjamation-editor')).toContainText(name);
    await expect(page.getByTestId('code-ninjamation-source')).toHaveText(inertSource);
    await expect(page.getByTestId('button-ninjamation-download')).toHaveCount(0);
    // Refresh confirms the canonical draft route, not just a transient selected panel.
    await page.reload({waitUntil:'domcontentloaded'});
    await expect(page.locator('#ninjamation-editor')).toContainText(name);
    await page.getByLabel('Review note (optional)',{exact:true}).fill('Prepared synthetic inert source for review.');
    await page.getByTestId('button-ninjamation-submit-review').click();
    await expect(page.getByTestId('button-ninjamation-approve')).toBeEnabled();
    await expect(page.getByTestId('button-ninjamation-download')).toHaveCount(0);
    await expect(page.getByRole('region',{name:'Recorded review history'})).toContainText('Prepared synthetic inert source for review.');
    const guided=page.getByRole('region',{name:'Guided source review'});
    await guided.getByRole('button',{name:'Start guided review'}).click();
    await expect(guided.getByRole('button',{name:'Record approval with guided note'})).toBeDisabled();
    await guided.getByLabel('Review focus').selectOption('scope');
    await guided.getByLabel('Actual review observation').fill('Reviewed synthetic immutable bytes.');
    await guided.getByLabel('Limits or required follow-up (optional)').fill('No endpoint execution attempted.');
    await guided.getByRole('button',{name:'Record approval with guided note'}).click();
    await expect(page.getByRole('region',{name:'Recorded review history'})).toContainText('Reviewed synthetic immutable bytes.');
    await expect(page.getByRole('region',{name:'Recorded review history'})).toContainText('No endpoint execution attempted.');
    await expect(page.getByRole('region',{name:'Recorded review history'})).toContainText('Intended platform or permission scope');

    await expect(page.getByTestId('button-ninjamation-download')).toBeEnabled();
    const downloadEvent = page.waitForEvent('download');
    await page.getByTestId('button-ninjamation-download').click();
    const download = await downloadEvent;
    expect(download.suggestedFilename()).toMatch(/\.ps1$/);
    const readable = await download.createReadStream();
    if (!readable) throw new Error('No verified download bytes returned');
    const chunks: Buffer[] = [];
    for await (const chunk of readable) chunks.push(Buffer.from(chunk));
    expect(Buffer.concat(chunks).toString('utf8')).toBe(inertSource);
    const sourceUrl=page.url(),adaptation=page.getByRole('region',{name:'Adapt exact approved script'}),adaptedName=name+' - adaptation';
    await adaptation.getByLabel('New adaptation draft name').fill(adaptedName);await adaptation.getByLabel('Adaptation purpose').fill('Synthetic separate browser adaptation');
    await adaptation.getByLabel('Keep this source edition intact and create a separate draft requiring administrator review.').check();
    const [adapted]=await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname.endsWith('/adapt')),adaptation.getByRole('button',{name:'Create exact adaptation draft'}).click()]);expect(adapted.status()).toBe(201);expect(await adapted.json()).toMatchObject({draftName:adaptedName,draftStatus:'draft',reviewRequired:true});
    await adaptation.getByRole('button',{name:'Open editable adaptation draft'}).click();await expect(page.locator('#ninjamation-editor')).toContainText(adaptedName);await expect(page.getByRole('region',{name:'Adaptation source lineage'})).toBeVisible();await expect(page.getByTestId('button-ninjamation-download')).toHaveCount(0);
    const editor=page.getByRole('region',{name:'Edit exact unapproved draft'});await editor.getByRole('button',{name:'Edit current draft source'}).click();const changed=inertSource+'\n# Synthetic adaptation review';await editor.getByLabel('Editable script source').fill(changed);await editor.getByLabel('I reviewed this edited source and want to save a new unapproved edition.').check();
    const [saved]=await Promise.all([page.waitForResponse(r=>r.request().method()==='PATCH'&&/\/ninjamation\/scripts\/[a-f0-9-]+$/.test(new URL(r.url()).pathname)),editor.getByRole('button',{name:'Save new draft source edition'}).click()]);expect(saved.status()).toBe(200);expect((await saved.json()).script).toMatchObject({status:'draft',currentVersionNumber:2,content:changed});
    await editor.getByRole('button',{name:'Open current saved draft revision'}).click();await expect(page.getByTestId('code-ninjamation-source')).toHaveText(changed);await expect(page.getByRole('region',{name:'Adaptation source lineage'})).toBeVisible();await expect(page.getByTestId('button-ninjamation-download')).toHaveCount(0);
    await page.goto(sourceUrl);await expect(page.getByTestId('code-ninjamation-source')).toHaveText(inertSource);await expect(page.getByTestId('button-ninjamation-download')).toBeEnabled();
  });

  test('uses only the disposable deterministic provider and opens the exact unapproved draft', async ({page}) => {
    test.skip(!deterministicOnly,'Deterministic artifact mode and CI are required before this test calls generation.');
    const prefix = exactHost ? '' : '/modules/ninjamation';
    await page.goto(`${WEB}${prefix}/library`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('shell-ninjamation')).toBeVisible();
    // Use the browser's same-origin route, not Playwright's separate Node
    // request client, which does not honor Chromium's loopback host mapping.
    const provider=await page.evaluate(async()=>{
      const tenant=localStorage.getItem('activeTenantId');
      if(!tenant)throw new Error('Disposable tenant is required');
      const response=await fetch('/api/modules/ninjamation/product/workspace',{
        headers:{'X-Tenant-Id':tenant},credentials:'same-origin',cache:'no-store'
      });
      return {status:response.status,configuration:response.ok?(await response.json()).aiDraftingProvider:null};
    });
    expect(provider.status, 'Refusing to generate without a verified disposable AI provider').toBe(200);
    expect(provider.configuration).toMatchObject({name:'test',state:'test'});
    const create = page.locator('summary').filter({hasText:/^Create & maintain$/});
    await expect(create).toBeVisible();
    await create.click();
    const draftLink = page.getByRole('link',{name:'AI drafting',exact:true});
    await expect(draftLink).toBeVisible();
    await draftLink.click();
    const generatedName = `Generated ${Date.now()}`;
    await page.getByLabel('Generated script name').fill(generatedName);
    await page.getByLabel('AI script format').selectOption('bash');
    await page.getByTestId('textarea-ninjamation-prompt').fill('Inspect a supplied local path without modifying files or configuration.');
    const captured=page.waitForResponse(response=>response.request().method()==='POST'&&
      /\/ninjamation\/(?:product\/)?generations$/.test(new URL(response.url()).pathname));
    await page.getByTestId('button-ninjamation-generate').click();
    const response=await captured;
    expect(response.status(),await response.text()).toBe(201);
    expect((await response.json()).generation.provider).toBe('test');
    await expect(page).toHaveURL(/\/scripts\/[a-f0-9-]+$/);
    await expect(page.locator('#ninjamation-editor')).toContainText(generatedName);
    await expect(page.getByTestId('button-ninjamation-download')).toHaveCount(0);
  });

  test('opens documented Script Ops aliases and stays mobile-safe', async ({page})=>{
    const prefix = exactHost ? '' : '/modules/ninjamation';
    for (const route of ['/dashboard','/scripts','/library','/generate','/generations','/downloads','/sync','/account','/billing','/checkout/success','/checkout/cancel','/admin']) {
      await page.goto(`${WEB}${prefix}${route}`, { waitUntil: 'domcontentloaded' });
      await expect(page.getByTestId('shell-ninjamation')).toBeVisible();
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${WEB}${prefix}/library`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading',{name:'Script library',exact:true})).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    const unlabelled = await page.locator('input,select,textarea').evaluateAll((controls) => controls.flatMap((control) => {
      const node = control as HTMLElement; const box = node.getBoundingClientRect();
      return box.width && box.height && !node.closest('label') && !node.getAttribute('aria-label') ? [node.outerHTML.slice(0, 100)] : [];
    }));
    expect(unlabelled).toEqual([]);
  });

});

test('public landing and pricing remain anonymous on the exact Script Ops host', async ({ page }) => {
  test.skip(!exactHost, 'Public marketing paths are owned by the exact Script Ops host.');
  for (const route of ['/', '/pricing']) {
    const navigation=await page.goto(`${WEB}${route}`,{waitUntil:'domcontentloaded'});
    expect(navigation?.status()).toBe(200);
    await expect(page).toHaveURL(`${WEB}${route}`);
    await expect(page.getByText('SCRIPT OPS', { exact: true }).first()).toBeVisible();
  }
});
