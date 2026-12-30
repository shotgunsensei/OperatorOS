import { expect, test } from '@playwright/test';
import { randomInt, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';
import { assertLocalBrowserTestEnvironment } from '../../../scripts/parity/lib/database.mjs';

const appOrigin = 'https://app.operatoros.net';
const authOrigin = 'https://auth.operatoros.net';
const workspacePath = '/app/apps/consignment';
const operationsPath = '/api/modules/consignment/industry-operations';
type InventoryRecord = { id: string; version: number; status: string };

test('Consignment exact-host cashier records scanned basket and reopens persisted receipt', async ({ page, context, request, browser }) => {
  test.setTimeout(90_000);
  const { database, apiUrl, rootUrl, webUrl } = assertLocalBrowserTestEnvironment(process.env, { requireExactHosts: true });
  const suffix = randomUUID().slice(0, 12);
  const ownerEmail = 'consignment-owner-' + suffix + '@example.test';
  const cashierEmail = 'consignment-cashier-' + suffix + '@example.test';
  const password = 'Consignment-Disposable-Only-89!';
  const reference = 'RECORD-ONLY-' + suffix.toUpperCase();
  const skuA = 'DISH-' + suffix.toUpperCase();
  const skuB = 'VASE-' + suffix.toUpperCase();
  const permitted = new Set([rootUrl, appOrigin, authOrigin]);
  // Browser exact-host mappings come from the existing loopback parity config.
  // Abort unrelated destinations; every allowed request goes to the real app.
  // Represent one distinct synthetic browser behind the guarded loopback proxy;
  // production sign-in throttles remain in effect.
  const cashierIp = '10.79.24.' + randomInt(10, 230);
  await context.route('**/*', route => permitted.has(new URL(route.request().url()).origin)
    ? route.continue({headers:{...route.request().headers(),'x-forwarded-for':cashierIp}}) : route.abort());
  for (const [i, email] of [ownerEmail, cashierEmail].entries()) {
    const registered = await request.post(apiUrl + '/v1/auth/register', {
      maxRedirects: 0,
      headers: { host: 'auth.operatoros.net', 'x-forwarded-host': 'auth.operatoros.net',
        'x-forwarded-proto': 'https', 'x-forwarded-for': '10.79.' + (20 + i) + '.' + randomInt(10, 230) },
      data: { email, password, name: i === 0 ? 'Disposable Consignment Owner' : 'Disposable Consignment Cashier' },
    });
    expect(registered.status(), await registered.text()).toBe(202);
  }

  const pg = new Client({ connectionString: database.url });
  await pg.connect();
  let promotedId: string | undefined;
  try {
    const actors = await pg.query<{ id: string; email: string; tenant_id: string }>(
      'SELECT id,email,current_tenant_id AS tenant_id FROM users WHERE email=ANY($1::text[])',
      [[ownerEmail, cashierEmail]],
    );
    expect(actors.rows).toHaveLength(2);
    const owner = actors.rows.find(row => row.email === ownerEmail)!;
    const cashier = actors.rows.find(row => row.email === cashierEmail)!;
    const tenant = owner.tenant_id;
    const promoted = await pg.query<{ id: string }>(`
      UPDATE modules SET status='beta' WHERE slug='consignment'
        AND base_url=$1 AND category='industry' AND plan_min='operatoros-v2'
        AND archived_at IS NULL AND entitlement_webhook_url IS NULL AND status='coming_soon'
      RETURNING id`, [workspacePath]);
    promotedId = promoted.rows[0]?.id;
    const grant = await pg.query(`
      INSERT INTO tenant_modules (tenant_id,module_id,status,source,allow_all_members)
      SELECT $1,id,'enabled','admin',true FROM modules WHERE slug='consignment'
      AND base_url=$2 AND archived_at IS NULL AND status IN ('beta','live','active')
      ON CONFLICT (tenant_id,module_id) DO UPDATE SET status='enabled',source='admin',allow_all_members=true`,
      [tenant, workspacePath],
    );
    expect(grant.rowCount).toBe(1);
    const membership = await pg.query(
      "INSERT INTO tenant_users (tenant_id,user_id,role) VALUES ($1,$2,'member')", [tenant, cashier.id],
    );
    expect(membership.rowCount).toBe(1);
    await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id=$2', [tenant, cashier.id]);

    await page.setViewportSize({ width: 390, height: 844 });
    let logins = 0;
    context.on('request', req => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/auth/login') logins++;
    });
    await page.goto(rootUrl + '/app');
    await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
    const authStart = new URL(page.url());
    expect(authStart.searchParams.get('redirect_uri')).toBe(appOrigin + '/sso');
    expect(authStart.searchParams.get('code_challenge_method')).toBe('S256');
    await page.getByTestId('input-email').fill(cashierEmail);
    await page.getByTestId('input-password').fill(password);
    await page.getByTestId('button-login').click();
    await expect(page).toHaveURL(/^https:\/\/app\.operatoros\.net\//);
    await expect.poll(async () => (await context.cookies(appOrigin)).some(c => c.name === 'operatoros_session')).toBe(true);
    await expect.poll(() => new URL(page.url()).searchParams.has('code')).toBe(false);
    const session = (await context.cookies(appOrigin)).find(c => c.name === 'operatoros_session');
    expect(session).toMatchObject({ domain: 'app.operatoros.net', secure: true, httpOnly: true, sameSite: 'Lax', path: '/' });

    const nav = page.getByTestId('nav-my-apps');
    if (!(await nav.isVisible())) await page.getByTestId('button-open-sidebar').click();
    await nav.click();
    const workspace = page.getByTestId('page-my-apps');
    await expect(workspace).toBeVisible();
    const launch = workspace.locator('a[href="' + workspacePath + '"]').first();
    await expect(launch).toBeVisible();
    await launch.click();
    await expect(page).toHaveURL(appOrigin + workspacePath);

    const api = (method: 'GET' | 'POST' | 'PATCH', path: string, data?: object) =>
      page.evaluate(async ({ path, method, data, tenant }) => {
        const response = await fetch(path, { method, credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'X-Tenant-Id': tenant },
          body: data ? JSON.stringify(data) : undefined,
        });
        return { status: response.status, body: await response.text() };
      }, { path, method, data, tenant });
    const active = await api('GET', operationsPath);
    expect(active.status, active.body).toBe(200);
    expect(JSON.parse(active.body).capabilities).toMatchObject({ manager: false });
    const consignor = await api('POST', operationsPath, {
      kind: 'consignor', title: 'Synthetic checkout consignor', data: { reference: 'QA-' + suffix },
    });
    expect(consignor.status, consignor.body).toBe(201);
    const consignorId: string = JSON.parse(consignor.body).id;
    async function seedStock(title: string, sku: string, askingPriceCents: number): Promise<string> {
      const data = { consignorId, sku, askingPriceCents, consignorShareBps: 6000,
        saleCents: null, saleDate: null, settledDate: null, settlementReference: null };
      const response = await api('POST', operationsPath, { kind: 'stock_item', title, data });
      expect(response.status, response.body).toBe(201);
      const stock: InventoryRecord = JSON.parse(response.body);
      const staged = await api('PATCH', operationsPath + '/' + stock.id, {
        expectedVersion: stock.version, status: 'on_floor', data,
      });
      expect(staged.status, staged.body).toBe(200);
      expect(JSON.parse(staged.body)).toMatchObject({ id: stock.id, status: 'on_floor' });
      return stock.id;
    }
    const dishId = await seedStock('Dish', skuA, 1100);
    const vaseId = await seedStock('Vase', skuB, 2001);
    await page.reload();
    await page.getByRole('button',{name:'Checkout',exact:true}).click();
    const drawerDesk=page.getByRole('region',{name:'Recorded tender checkout'});
    await drawerDesk.getByText('My cash drawer shift',{exact:true}).click();
    const open=drawerDesk.getByRole('form',{name:'Open cash shift'});
    await open.getByLabel('Opening float counted (USD)').fill('10.00');
    await open.getByRole('checkbox',{name:/counted this drawer opening float/}).check();
    const cashOpenPath=operationsPath+'/cash-shift/open';
    const postedOpenStatuses:number[]=[];
    page.on('response',response=>{
      if(new URL(response.url()).pathname===cashOpenPath&&response.request().method()==='POST')postedOpenStatuses.push(response.status());
    });
    await page.evaluate(expected=>{
      const original=window.fetch;
      window.fetch=async(input,init)=>{
        const url=new URL(input instanceof Request?input.url:String(input),location.origin);
        if(url.origin!==location.origin||url.pathname!==expected||init?.method!=='POST')return original(input,init);
        window.fetch=original;
        const committed=await original(input,init);
        if(!committed.ok)return committed;
        await committed.arrayBuffer();
        throw new TypeError('Synthetic lost opening response after the server committed');
      };
    },cashOpenPath);
    await open.getByRole('button',{name:'Open counted cash shift'}).click();
    await expect(drawerDesk.getByText('Verified the original opening float. No second open was submitted.')).toBeVisible();
    await expect(drawerDesk.getByText(/Opening float \$10\.00/)).toBeVisible();
    expect(postedOpenStatuses).toEqual([201]);
    await page.getByRole('button',{name:'Inventory',exact:true}).click();
    const inventory = page.getByRole('region', { name: 'Stock queue' });
    const scan = inventory.getByRole('textbox', { name: 'Scan or enter a tag' });
    await scan.fill(skuA.toLowerCase());
    await scan.press('Enter');
    await expect(inventory.getByText('One exact tag match.')).toBeVisible();
    const downloaded=page.waitForEvent('download');
    await inventory.getByRole('button',{name:'Download 4 × 2-inch tag',exact:true}).click();
    const tag=await downloaded;
    expect(tag.suggestedFilename()).toBe('consignment-stock-tag-4x2.html');
    const file=await tag.path();
    expect(file).toBeTruthy();
    const bytes=await readFile(file!,'utf8');
    expect(bytes).toContain('@page{size:101.6mm 50.8mm;margin:0}');
    expect(bytes).toContain('SKU '+skuA);
    expect(bytes).toContain('$11.00');
    expect(bytes).not.toContain('Synthetic checkout consignor');
    expect(bytes).not.toContain(cashierEmail);
    await page.getByRole('button',{name:'Checkout',exact:true}).click();
    const checkout=page.getByRole('region',{name:'Recorded tender checkout'});
    const scanner=checkout.getByRole('region',{name:'Checkout tag scanner'});
    const checkoutTag=scanner.getByRole('textbox',{name:'Scan or enter checkout tag'});
    await expect(scanner).toHaveCount(1);
    await expect(checkoutTag).toHaveCount(1);
    for(const [sku,title] of [[skuA,'Dish'],[skuB,'Vase']]){
      await checkoutTag.fill(sku.toLowerCase());
      await checkoutTag.press('Enter');
      await expect(scanner.getByText(title,{exact:true})).toBeVisible();
      await scanner.getByRole('button',{name:'Hold and add scanned item'}).click();
      await expect(checkout.getByRole('button',{name:'Remove '+title+' from basket'})).toBeVisible();
      await expect(checkoutTag).toBeFocused();
    }
    await expect(checkout.getByText('Listed item proceeds:', { exact: false })).toContainText('$31.01');
    // Reopen the desk before tender. Restoring the exact saved unpaid basket must not renew holds or restore tender.
    const beforeHolds = JSON.parse((await api('GET', operationsPath)).body).records as Array<InventoryRecord & {data:{holdUntil:string}}>;
    const snapshot = beforeHolds.filter(row=>[dishId,vaseId].includes(row.id)).map(row=>[row.id,row.version,row.data.holdUntil]).sort();
    expect(snapshot).toHaveLength(2);
    let recoveryWrites=0;
    const countRecoveryWrites=(req:import('@playwright/test').Request)=>{
      if(req.url().includes(operationsPath)&&req.method()!=='GET')recoveryWrites++;
    };
    page.on('request',countRecoveryWrites);
    await page.reload();
    await page.getByRole('button',{name:'Checkout',exact:true}).click();
    const restore=checkout.getByRole('region',{name:'Restore unpaid basket'});
    await expect(restore.getByText('Original unpaid basket · 2 held item(s)')).toBeVisible();
    await expect(restore.getByText(/No tender or payment approval will be restored/)).toBeVisible();
    await expect(scanner).toHaveCount(0);
    await expect(restore.getByRole('listitem').filter({hasText:'Dish'})).toContainText(skuA);
    await expect(restore.getByRole('listitem').filter({hasText:'Vase'})).toContainText(skuB);
    await restore.getByRole('button',{name:'Restore exact held basket'}).click();
    await expect(restore).toHaveCount(0);
    await expect(scanner).toBeVisible();
    for(const title of ['Dish','Vase']){
      await expect(checkout.getByRole('button',{name:'Remove '+title+' from basket'})).toBeVisible();
    }
    await expect(checkout.getByRole('combobox',{name:'Already accepted tender'})).toHaveValue('');
    await expect(checkout.getByRole('textbox',{name:'External receipt or unique cash drawer reference'})).toHaveValue('');
    await expect(checkout.getByRole('textbox',{name:'Full tender already accepted (USD)'})).toHaveValue('');
    await expect(checkout.getByRole('checkbox',{name:/verified every held item/})).not.toBeChecked();
    await expect(checkout.getByText('Listed item proceeds:',{exact:false})).toContainText('$31.01');
    const afterHolds = JSON.parse((await api('GET', operationsPath)).body).records as typeof beforeHolds;
    expect(afterHolds.filter(row=>[dishId,vaseId].includes(row.id)).map(row=>[row.id,row.version,row.data.holdUntil]).sort()).toEqual(snapshot);
    page.off('request',countRecoveryWrites);
    expect(recoveryWrites).toBe(0);
    // Returning to Checkout remounts the drawer. Open its read-only details
    // and verify the exact existing float before editing the quote-bound form.
    // No tender is restored, so the cash-specific link is not rendered until
    // the cashier explicitly selects Cash.
    const restoredDrawer=checkout.getByRole('form',{name:'Blind close cash shift'});
    if(!(await restoredDrawer.isVisible()))await checkout.getByText('My cash drawer shift',{exact:true}).click();
    await expect(restoredDrawer.getByText(/Opening float \$10\.00/)).toBeVisible();
    const linkToDrawer=checkout.getByRole('checkbox',{name:/Link this already accepted cash/});
    await expect(linkToDrawer).toHaveCount(0);
    const tenderMethod=checkout.getByRole('combobox', { name: 'Already accepted tender' });
    await tenderMethod.selectOption('cash');
    await expect(linkToDrawer).toBeVisible();
    await expect(linkToDrawer).not.toBeChecked();
    await checkout.getByRole('textbox', { name: 'External receipt or unique cash drawer reference' }).fill(reference);
    await checkout.getByRole('textbox', { name: 'Tax charged externally (USD)' }).fill('1.25');
    await checkout.getByRole('textbox', { name: 'Full tender already accepted (USD)' }).fill('32.26');
    await linkToDrawer.check();
    await checkout.getByRole('checkbox', { name: /verified every held item/ }).check();
    await expect(tenderMethod).toHaveValue('cash');
    let savedReceipt: InventoryRecord | undefined;
    let checkoutWrites=0;
    let browserResponseLost=false;
    const exactCheckout=appOrigin+operationsPath;
    const recoveryPath=exactCheckout+'/checkout-recovery';
    await page.route(exactCheckout,async route=>{
      if(route.request().method()!=='POST'||route.request().postDataJSON()?.kind!=='recorded_cart')return route.fallback();
      checkoutWrites++;
      expect(checkoutWrites).toBe(1);
      // Persist the real authenticated checkout first, then lose only its browser response.
      const posted=await route.fetch({url:webUrl+operationsPath,maxRedirects:0,headers:{
        ...await route.request().allHeaders(),host:'app.operatoros.net',
        'x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
      }});
      expect(posted.status(),await posted.text()).toBe(201);
      savedReceipt=await posted.json() as InventoryRecord;
      await route.abort('failed');
      browserResponseLost=true;
    });
    await checkout.getByRole('button',{name:'Record checkout and create receipt'}).click();
    const recovery=checkout.getByRole('region',{name:'Recover unconfirmed checkout'});
    await expect(recovery.getByText(/Do not take another tender/)).toBeVisible();
    await expect(checkout.getByRole('button',{name:'Record checkout and create receipt'})).toHaveCount(0);
    await expect(scanner).toHaveCount(0);
    // The recovery screen is visible immediately after the durable marker is
    // saved, before the deliberately withheld network response necessarily ends.
    await expect.poll(()=>browserResponseLost && !!savedReceipt?.id,{timeout:30_000}).toBe(true);
    expect(checkoutWrites).toBe(1);
    const created=savedReceipt!;
    const [checked]=await Promise.all([
      page.waitForResponse(res=>res.url()===recoveryPath&&res.request().method()==='POST'),
      recovery.getByRole('button',{name:'Check original recorded checkout'}).click(),
    ]);
    expect(checked.status(),await checked.text()).toBe(200);
    expect(checked.headers()['cache-control']).toContain('no-store');
    expect(await checked.json()).toMatchObject({id:created.id,tenderReference:reference});
    await expect(checkout.getByRole('status').filter({hasText:'Found the original recorded receipt. No checkout or tender was repeated.'})).toBeVisible();
    expect(checkoutWrites).toBe(1);
    await page.unroute(exactCheckout);
    const receipts = page.getByRole('region', { name: 'Recorded checkout receipts' });
    const summary = receipts.locator('summary').filter({ hasText: reference });
    await expect(summary).toContainText('$32.26');
    await expect(receipts.getByText('Receipt ' + created.id + ' · 2 item(s)')).toBeVisible();
    const blind=checkout.getByRole('form',{name:'Blind close cash shift'});
    if(!(await blind.isVisible()))await checkout.getByText('My cash drawer shift',{exact:true}).click();
    await expect(checkout.getByText('Expected: $42.26',{exact:true})).toHaveCount(0);
    const drawerClosePath=/\/cash-shift\/[^/]+\/close$/;
    const closePosts:unknown[]=[];
    page.on('request',req=>{
      if(req.method()==='POST'&&drawerClosePath.test(new URL(req.url()).pathname))closePosts.push(req.postDataJSON());
    });
    await blind.getByText('Count bills and coins',{exact:true}).click();
    await blind.getByLabel('$20 bills',{exact:true}).fill('2');
    await blind.getByLabel('$1 bills',{exact:true}).fill('2');
    await blind.getByLabel('10¢ coins',{exact:true}).fill('2');
    await blind.getByRole('button',{name:'Use physically counted total'}).click();
    await expect(blind.getByLabel('Independently counted drawer (USD)')).toHaveValue('42.20');
    await expect(checkout.getByText('Expected: $42.26',{exact:true})).toHaveCount(0);
    await blind.getByLabel('Count note').fill('Synthetic exact blind cash count.');
    await blind.getByRole('button',{name:'Seal blind cash count'}).click();
    expect(closePosts).toEqual([]);
    await blind.getByRole('checkbox',{name:'I counted the remaining drawer independently. Only separately confirmed sealed custody drops reduce expected cash; refunds and other movements are not represented as linked sales.',exact:true}).check();
    await page.route(drawerClosePath,async route=>{
      if(new URL(route.request().url()).origin!==appOrigin||route.request().method()!=='POST')return route.fallback();
      return route.fulfill({status:400,json:{error:'Record the independently counted drawer and add a count note.'}});
    });
    await blind.getByRole('button',{name:'Seal blind cash count'}).click();
    await expect(checkout.getByRole('alert').filter({hasText:'Record the independently counted drawer and add a count note.'})).toBeVisible();
    await expect(checkout.getByRole('button',{name:'Check original sealed count'})).toHaveCount(0);
    await expect(blind.getByLabel('Independently counted drawer (USD)')).toHaveValue('42.20');
    expect(closePosts).toHaveLength(1);
    await page.unroute(drawerClosePath);
    let closeId='';
    await page.route(drawerClosePath,async route=>{
      const url=new URL(route.request().url());
      if(url.origin!==appOrigin||route.request().method()!=='POST')return route.fallback();
      const posted=await route.fetch({url:webUrl+url.pathname,maxRedirects:0,headers:{
        ...await route.request().allHeaders(),host:'app.operatoros.net',
        'x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
      }});
      expect(posted.status()).toBe(201);
      closeId=(await posted.json()).id;
      return route.abort('failed');
    });
    await blind.getByRole('button',{name:'Seal blind cash count'}).click();
    const sealed=checkout.getByRole('region',{name:'Last sealed cash close'});
    const verifyClose=checkout.getByRole('button',{name:'Check original sealed count'});
    await expect(verifyClose).toBeVisible();
    await expect(blind).toHaveCount(0);
    await expect(sealed).toHaveCount(0);
    await page.context().setOffline(true);
    try{
      await verifyClose.click();
      await expect(checkout.getByRole('alert').filter({hasText:'Could not confirm this exact blind count'})).toBeVisible();
      await expect(sealed).toHaveCount(0);
    }finally{await page.context().setOffline(false);}
    await verifyClose.click();
    await expect(checkout.getByRole('status').filter({hasText:'Verified the original sealed cash count.'})).toBeVisible();
    await expect(sealed.getByText('Close '+closeId,{exact:true})).toBeVisible();
    await page.unroute(drawerClosePath);
    await expect(sealed.getByText('Expected: $42.26',{exact:true})).toBeVisible();
    await expect(sealed.getByText('Variance: -$0.06',{exact:true})).toBeVisible();
    const submittedBlindCount={countedCents:4220,note:'Synthetic exact blind cash count.',verified:true};
    expect(closePosts).toEqual([submittedBlindCount,submittedBlindCount]);

    await page.reload();
    await page.getByRole('button', { name: 'Checkout', exact: true }).click();
    await checkout.getByText('My cash drawer shift',{exact:true}).click();
    await expect(sealed.getByText('Counted: $42.20',{exact:true})).toBeVisible();
    const shiftReadUrl=appOrigin+operationsPath+'/cash-shift';
    const sealedRow=async()=>(await pg.query(
      "SELECT id,version,status,created_by_user_id,data FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug='consignment' AND item_type='industry_v1:cash_shift_close'",
      [tenant,closeId])).rows[0];
    const originalSeal=await sealedRow();
    expect(originalSeal).toMatchObject({id:closeId,version:1,status:'closed',created_by_user_id:cashier.id});
    const exportButton=sealed.getByRole('button',{name:'Download sealed close for internal handoff'});
    const handoffRequests:string[]=[];
    const recordHandoffRequest=(req:import('@playwright/test').Request)=>{
      if(new URL(req.url()).origin===appOrigin&&new URL(req.url()).pathname.startsWith(operationsPath))
        handoffRequests.push(req.method()+':'+req.url());
    };
    page.on('request',recordHandoffRequest);
    try{
      const [read,download]=await Promise.all([
        page.waitForResponse(res=>res.url()===shiftReadUrl&&res.request().method()==='GET'),page.waitForEvent('download'),exportButton.click(),
      ]);
      expect(read.status()).toBe(200);
      expect(read.request().headers()['x-tenant-id']).toBe(tenant);
      expect((await read.json()).lastClose).toMatchObject({id:closeId,shiftId:originalSeal.data.shiftId,
        receiptDigest:originalSeal.data.receiptDigest});
      expect(download.suggestedFilename()).toBe('consignment-drawer-'+closeId+'.json');
      const file=await download.path();
      expect(file).toBeTruthy();
      const bytes=await readFile(file!,'utf8');
      expect(JSON.parse(bytes)).toMatchObject({closeId,shiftId:originalSeal.data.shiftId,shiftDateUtc:originalSeal.data.shiftOn,
        closeDateUtc:originalSeal.data.closedOn,openingFloatCents:1000,linkedCashCents:3226,linkedCashReceiptCount:1,
        expectedCents:4226,countedCents:4220,varianceCents:-6,exactCashReceiptDigest:originalSeal.data.receiptDigest});
      for(const privateValue of [submittedBlindCount.note,reference,cashier.id,tenant])expect(bytes).not.toContain(privateValue);

      await page.route(shiftReadUrl,async route=>{
        const readback=await route.fetch({url:webUrl+operationsPath+'/cash-shift',maxRedirects:0,headers:{
          ...await route.request().allHeaders(),host:'app.operatoros.net',
          'x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
        }});
        expect(readback.status()).toBe(200);
        const ledger=await readback.json();
        expect(ledger.lastClose.id).toBe(closeId);
        return route.fulfill({status:200,json:{...ledger,lastClose:{...ledger.lastClose,id:randomUUID()}}});
      },{times:1});
      const invalidDownloads:unknown[]=[];
      const invalidDownload=(download:unknown)=>invalidDownloads.push(download);
      page.on('download',invalidDownload);
      try{
        await exportButton.click();
        await expect(checkout.getByRole('alert').filter({hasText:'This exact sealed close no longer matches.'})).toBeVisible();
        expect(invalidDownloads).toHaveLength(0);
      } finally {page.off('download',invalidDownload);}
      expect(handoffRequests).toEqual(['GET:'+shiftReadUrl,'GET:'+shiftReadUrl]);
      expect(await sealedRow()).toEqual(originalSeal);
    }finally{page.off('request',recordHandoffRequest);}
    await receipts.getByRole('textbox', { name: 'Find exact external reference' }).fill(reference.toLowerCase());
    await expect(summary).toHaveCount(1);
    await summary.click();
    await expect(receipts.getByText('Receipt ' + created.id + ' · 2 item(s)')).toBeVisible();
    await expect(receipts.getByText(skuA + ' · Dish · $11.00', { exact: true })).toBeVisible();
    await expect(receipts.getByText(skuB + ' · Vase · $20.01', { exact: true })).toBeVisible();
    await expect(receipts.getByText('Item proceeds $31.01 · Tax recorded $1.25')).toBeVisible();
    await expect(receipts.getByText('Internal record of an external tender, not a payment receipt issued by a provider.')).toBeVisible();
    expect(logins).toBe(1);

    const proof = await pg.query(`
      SELECT id,item_type,status,created_by_user_id,data FROM module_workflow_items
      WHERE tenant_id=$1 AND module_slug='consignment' AND deleted_at IS NULL
        AND (id IN ($2,$3) OR (item_type='industry_v1:recorded_cart' AND data->>'tenderReference'=$4))`,
      [tenant, dishId, vaseId, reference],
    );
    expect(proof.rows).toHaveLength(3);
    const receipt = proof.rows.find(row => row.item_type === 'industry_v1:recorded_cart');
    expect(receipt).toMatchObject({ id: created.id, status: 'recorded', created_by_user_id: cashier.id,
      data: { tenderReference: reference, recordedTenderCents: 3226, proceedsCents: 3101, externalTaxCents: 125, itemCount: 2, drawerShiftId:expect.any(String) } });
    expect(JSON.parse(receipt!.data.receiptLines)).toEqual(expect.arrayContaining([
      { id: dishId, sku: skuA, title: 'Dish', proceedsCents: 1100 },
      { id: vaseId, sku: skuB, title: 'Vase', proceedsCents: 2001 },
    ]));
    for (const [id, cents] of [[dishId, 1100], [vaseId, 2001]] as const) {
      expect(proof.rows.find(row => row.id === id)).toMatchObject({ status: 'sold',
        data: { saleCents: cents, consignorShareBps: 6000, checkoutReceiptId: created.id, checkoutTenderRef: reference } });
    }
    const ownerContext=await browser.newContext({viewport:{width:390,height:844}});
    try{
      await ownerContext.route('**/*',route=>permitted.has(new URL(route.request().url()).origin)?
        route.continue({headers:{...route.request().headers(),'x-forwarded-for':'10.79.28.14'}}):route.abort());
      const ownerPage=await ownerContext.newPage();
      await ownerPage.goto(rootUrl+'/app');
      await expect(ownerPage).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
      await ownerPage.getByTestId('input-email').fill(ownerEmail);
      await ownerPage.getByTestId('input-password').fill(password);
      await ownerPage.getByTestId('button-login').click();
      await expect(ownerPage).toHaveURL(/^https:\/\/app\.operatoros\.net\//);
      await expect.poll(async()=>(await ownerContext.cookies(appOrigin)).some(cookie=>cookie.name==='operatoros_session')).toBe(true);
      await ownerPage.goto(appOrigin+workspacePath);
      const ownerDrawer=await ownerPage.evaluate(async ({url,tenant})=>{
        const response=await fetch(url,{credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenant}});
        return {status:response.status,ledger:await response.json()};
      },{url:shiftReadUrl,tenant});
      expect(ownerDrawer).toEqual({status:200,ledger:{active:null,lastClose:null}});
      // Manager-only journal for the exact cashier-close, not a full shop ledger.
      const journalBase=operationsPath+'/drawer-source-review/'+closeId;
      const journalQuery='?version=1&receiptDigest='+originalSeal.data.receiptDigest;
      const cashierJournal=await api('GET',journalBase+'/journal'+journalQuery);
      expect(cashierJournal.status).toBe(403);
      await ownerPage.getByRole('button',{name:'Drawer reviews',exact:true}).click();
      await ownerPage.getByText('Review original receipts for a closed drawer',{exact:true}).click();
      await ownerPage.getByRole('button',{name:'Load recent closed drawers'}).click();
      const archiveForm=ownerPage.getByRole('form',{name:'Verify retained drawer receipts'});
      await archiveForm.getByLabel('Closed drawer').selectOption(closeId);
      await archiveForm.getByRole('button',{name:'Verify original cash receipts'}).click();
      const journal=ownerPage.getByRole('region',{name:'Sealed cash receipt journal'});
      const [previewResponse]=await Promise.all([
        ownerPage.waitForResponse(r=>new URL(r.url()).pathname===journalBase+'/journal'),
        journal.getByRole('button',{name:'Review sealed cash journal'}).click(),
      ]);
      expect(previewResponse.status()).toBe(200);
      const exactJournal=await previewResponse.json();
      expect(exactJournal).toMatchObject({closeId,closeVersion:1,receiptDigest:originalSeal.data.receiptDigest,totals:{
        saleBasisCents:3101,externalTaxCents:125,cashTenderCents:3226,openingCents:1000,countedCents:4220,varianceCents:-6,
        itemCount:2,receiptCount:1}});
      await expect(journal).toContainText('Recorded item sale basis: $31.01');
      await expect(journal).toContainText('External tax recorded: $1.25');
      await expect(journal).toContainText('Recorded cash tender: $32.26');
      await expect(journal).toContainText('Discounts are not captured');
      expect(await ownerPage.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
      const downloadPath=journalBase+'/journal.csv'+journalQuery+'&journalDigest='+exactJournal.journalDigest;
      const [journalResponse,journalFile]=await Promise.all([
        ownerPage.waitForResponse(r=>new URL(r.url()).pathname===journalBase+'/journal.csv'),
        ownerPage.waitForEvent('download'),journal.getByRole('button',{name:'Download verified cash journal CSV'}).click(),
      ]);
      expect(journalResponse.status()).toBe(200);
      expect(journalResponse.request().headers()['x-tenant-id']).toBe(tenant);
      expect(journalResponse.headers()['x-consignment-journal-digest']).toBe(exactJournal.journalDigest);
      expect(journalFile.suggestedFilename()).toBe('consignment-cash-journal-'+closeId+'.csv');
      const journalBytes=await readFile((await journalFile.path())!,'utf8');
      expect(journalBytes).toContain(',3101,125,3226,1000,4226,4220,-6,');
      expect(journalBytes).toContain(created.id);
      expect(journalBytes).toContain(exactJournal.journalDigest);
      for(const privateValue of [reference,submittedBlindCount.note,cashier.id,cashierEmail,ownerEmail,tenant,skuA,skuB,consignorId])
        expect(journalBytes).not.toContain(privateValue);
      async function ownerJournalGet(path:string,shop=tenant){
        return ownerPage.evaluate(async ({path,shop})=>{
          const res=await fetch(path,{credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':shop}});
          return {status:res.status,body:await res.text()};
        },{path,shop});
      }
      expect((await ownerJournalGet(downloadPath.replace(exactJournal.journalDigest,'f'.repeat(64)))).status).toBe(409);
      expect((await ownerJournalGet(downloadPath.replace(closeId,randomUUID()))).status).toBe(404);
      expect([403,404]).toContain((await ownerJournalGet(downloadPath,cashier.tenant_id)).status);
      // Test-only evidence tamper: same sealed cash cents but false item/tax
      // breakdown. Old preview must not produce a partial export.
      await pg.query('UPDATE module_workflow_items SET data=$1 WHERE tenant_id=$2 AND id=$3',
        [JSON.stringify({...receipt!.data,proceedsCents:3100,externalTaxCents:126}),tenant,created.id]);
      try{
        expect((await ownerJournalGet(journalBase+'/journal'+journalQuery)).status).toBe(409);
        expect((await ownerJournalGet(downloadPath)).status).toBe(409);
        await journal.getByRole('button',{name:'Download verified cash journal CSV'}).click();
        await expect(journal.getByRole('alert')).toContainText('No partial journal was exported.');
        await expect(journal.getByRole('button',{name:'Download verified cash journal CSV'})).toHaveCount(0);
      }finally{
        await pg.query('UPDATE module_workflow_items SET data=$1 WHERE tenant_id=$2 AND id=$3',
          [JSON.stringify(receipt!.data),tenant,created.id]);
      }
      await ownerPage.setViewportSize({width:1440,height:1000});
      await journal.getByRole('button',{name:'Review sealed cash journal'}).click();
      await expect(journal).toContainText('Recorded item sale basis: $31.01');
      const [desktopDownload]=await Promise.all([
        ownerPage.waitForEvent('download'),journal.getByRole('button',{name:'Download verified cash journal CSV'}).click(),
      ]);
      expect(await readFile((await desktopDownload.path())!,'utf8')).toBe(journalBytes);
      expect(await sealedRow()).toEqual(originalSeal);
      await ownerPage.setViewportSize({width:390,height:844});

      const today=new Date().toISOString().slice(0,10);
      const receivingTag='INTAKE-'+suffix.toUpperCase(), batchReference='SYN-BATCH-'+suffix.toUpperCase();
      const postNative=async(kind:string,title:string,data:Record<string,unknown>)=>ownerPage.evaluate(async value=>{
        const res=await fetch(value.path,{method:'POST',cache:'no-store',credentials:'same-origin',
          headers:{'Content-Type':'application/json','X-Tenant-Id':value.tenant},body:JSON.stringify(value.payload)});
        return {status:res.status,data:await res.json()};
      },{path:operationsPath,tenant,payload:{kind,title,data}});
      const terms=await postNative('consignor_agreement','Synthetic intake agreement',{consignorId,effectiveOn:today,consignorShareBps:6000});
      expect(terms.status,JSON.stringify(terms.data)).toBe(201);
      const batch=await postNative('batch_intake','Exact native sealed batch',{
        consignorId,reference:batchReference,consignorShareBps:6000,verified:true,rowsB:'[]',
        rowsA:JSON.stringify([{title:'Synthetic receiving item',sku:receivingTag,askingCents:2780,condition:'excellent',category:'Home'}]),
      });
      expect(batch.status,JSON.stringify(batch.data)).toBe(201);
      const [received]=JSON.parse(batch.data.data.receiptRows);
      await ownerPage.reload({waitUntil:'domcontentloaded'});
      await ownerPage.getByRole('button',{name:'Batch intake',exact:true}).click();
      const intakeReceipts=ownerPage.getByRole('region',{name:'Batch intake receipts',exact:true});
      const batchReceipt=intakeReceipts.locator('summary').filter({hasText:batchReference});
      await batchReceipt.click();
      await intakeReceipts.getByText('Review physical intake handoff',{exact:true}).click();
      const form=intakeReceipts.getByRole('form',{name:'Review physical intake handoff',exact:true});
      await form.getByRole('combobox',{name:new RegExp('^'+receivingTag)}).selectOption('tag_mismatch');
      await form.getByLabel('Handoff evidence reference',{exact:true}).fill('SYN-EXACT-HANDOFF');
      await form.getByRole('checkbox').check();
      const [handoffWrite]=await Promise.all([
        ownerPage.waitForResponse(response=>new URL(response.url()).pathname===operationsPath&&response.request().method()==='POST'),
        form.getByRole('button',{name:'Seal intake handoff',exact:true}).click(),
      ]);
      expect(handoffWrite.status(),await handoffWrite.text()).toBe(201);
      await ownerPage.reload({waitUntil:'domcontentloaded'});
      await ownerPage.getByRole('button',{name:'Batch intake',exact:true}).click();
      await batchReceipt.click();
      const handoff=intakeReceipts.getByRole('region',{name:'Sealed intake handoff',exact:true});
      await expect(handoff).toContainText(receivingTag+': Tag does not match');
      const [status]=await pg.query("SELECT status,version,data FROM module_workflow_items WHERE tenant_id=$1 AND id=$2",[tenant,received.id]).then(x=>x.rows);
      expect(status).toMatchObject({status:'received',version:1,data:{sku:receivingTag,askingPriceCents:2780}});
      const cashierListing=await api('GET',operationsPath);
      expect(cashierListing.status).toBe(200);
      expect(JSON.parse(cashierListing.body).records.some((row:{kind:string})=>row.kind==='intake_review')).toBe(false);
    }finally{await ownerContext.close();}
  } finally {
    try {
      if (promotedId) await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND slug='consignment' AND status='beta'", [promotedId]);
    } finally { await pg.end(); }
  }
});
