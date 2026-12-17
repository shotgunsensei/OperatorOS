import { expect, test } from '@playwright/test';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { assertLocalBrowserTestEnvironment } from '../../../scripts/parity/lib/database.mjs';

const appOrigin = 'https://app.operatoros.net';
const authOrigin = 'https://auth.operatoros.net';
const workspacePath = '/app/apps/consignment';
const operationsPath = '/api/modules/consignment/industry-operations';

test('Consignment exact-host manager reviews a mapped register file, reloads its redacted receipt and blocks cashier creation', async ({ request, browser }) => {
  test.setTimeout(150_000);
  const { database, apiUrl, rootUrl } = assertLocalBrowserTestEnvironment(process.env, { requireExactHosts: true });
  const suffix = randomUUID().slice(0, 12);
  const ownerEmail = 'consignment-owner-' + suffix + '@example.test';
  const cashierEmail = 'consignment-cashier-' + suffix + '@example.test';
  const password = 'Consignment-Disposable-Only-89!';
  const tag = 'SYNTHETIC-MAPPED-' + suffix;
  const permitted = new Set([rootUrl, appOrigin, authOrigin]);
  for (const [i, email] of [ownerEmail, cashierEmail].entries()) {
    const registered = await request.post(apiUrl + '/v1/auth/register', {
      maxRedirects: 0,
      headers: { host: 'auth.operatoros.net', 'x-forwarded-host': 'auth.operatoros.net',
        'x-forwarded-proto': 'https', 'x-forwarded-for': '10.79.' + (20 + i) + '.' + randomInt(10, 230) },
      data: { email, password, name: 'Disposable Consignment Actor ' + i },
    });
    expect(registered.status(), await registered.text()).toBe(202);
  }

  const pg = new Client({ connectionString: database.url });
  await pg.connect();
  const contexts: import('@playwright/test').BrowserContext[] = [];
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
    const joined = await pg.query("INSERT INTO tenant_users (tenant_id,user_id,role) VALUES ($1,$2,'member')", [tenant, cashier.id]);
    expect(joined.rowCount).toBe(1);
    await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id=$2', [tenant, cashier.id]);

    async function signIn(email:string, index:number) {
      const context = await browser.newContext({viewport:{width:390,height:844}});
      contexts.push(context);
      const ip = '10.81.' + (30 + index) + '.' + randomInt(10,230);
      await context.route('**/*', route => permitted.has(new URL(route.request().url()).origin)
        ? route.continue({headers:{...route.request().headers(),'x-forwarded-for':ip}}) : route.abort());
      const page=await context.newPage();
      await page.goto(rootUrl+'/app');
      await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
      expect(new URL(page.url()).searchParams.get('redirect_uri')).toBe(appOrigin+'/sso');
      expect(new URL(page.url()).searchParams.get('code_challenge_method')).toBe('S256');
      await page.getByTestId('input-email').fill(email);
      await page.getByTestId('input-password').fill(password);
      const [login]=await Promise.all([
        page.waitForResponse(res=>new URL(res.url()).origin===authOrigin&&new URL(res.url()).pathname==='/api/auth/login'&&res.request().method()==='POST'),
        page.getByTestId('button-login').click(),
      ]);
      expect(login.status()).toBe(200);
      await expect(page).toHaveURL(/^https:\/\/app\.operatoros\.net\//);
      const getSession=async()=> (await context.cookies(appOrigin)).find(c=>c.name==='operatoros_session');
      await expect.poll(async()=>Boolean(await getSession())).toBe(true);
      expect(await getSession()).toMatchObject({domain:'app.operatoros.net',secure:true,httpOnly:true,sameSite:'Lax',path:'/'});
      await expect(page).toHaveURL(appOrigin+'/');
      await expect.poll(()=>new URL(page.url()).searchParams.has('code')).toBe(false);
      // Cookie issuance can precede the SSO callback's final navigation.
      // Use the signed-in shell's ordinary launcher only after the callback settles.
      const nav=page.getByTestId('nav-my-apps');
      if(!(await nav.isVisible()))await page.getByTestId('button-open-sidebar').click();
      await nav.click();
      const workspace=page.getByTestId('page-my-apps');
      await expect(workspace).toBeVisible();
      const launch=workspace.locator('a[href="'+workspacePath+'"]').first();
      await expect(launch).toBeVisible();
      await launch.click();
      await expect(page).toHaveURL(appOrigin+workspacePath);
      await expect(page.getByRole('button',{name:'Inventory',exact:true})).toBeVisible();
      return page;
    }
    type Page=import('@playwright/test').Page;
    const api=(page:Page,method:'GET'|'POST'|'PATCH',url:string,workspace:string,data?:object)=>
      page.evaluate(async ({method,url,workspace,data})=>{
        const response=await fetch(url,{method,cache:'no-store',credentials:'same-origin',
          headers:{'Content-Type':'application/json','X-Tenant-Id':workspace},body:data?JSON.stringify(data):undefined});
        return {status:response.status,body:await response.text()};
      },{method,url,workspace,data});
    const requireCapability=async(page:Page,workspace:string,manager:boolean)=>{
      const r=await api(page,'GET',operationsPath,workspace);
      expect(r.status,r.body).toBe(200);
      expect(JSON.parse(r.body).capabilities).toMatchObject({manager});
    };
    const waitForWrite=(page:Page,path=operationsPath)=>page.waitForResponse(r=>new URL(r.url()).origin===appOrigin&&
      new URL(r.url()).pathname===path&&r.request().method()==='POST');
    const managerPage = await signIn(ownerEmail, 0);
    await requireCapability(managerPage, tenant, true);
    const party = await api(managerPage,'POST',operationsPath,tenant,{kind:'consignor',title:'Synthetic import consignor',
      data:{reference:'MAPPED-'+suffix}});
    expect(party.status,party.body).toBe(201);
    const item = await api(managerPage,'POST',operationsPath,tenant,{kind:'stock_item',title:'Synthetic import item',
      data:{consignorId:JSON.parse(party.body).id,sku:tag,askingPriceCents:2500,consignorShareBps:6000,
        saleCents:null,saleDate:null,settledDate:null,settlementReference:null}});
    expect(item.status,item.body).toBe(201);
    const stock = JSON.parse(item.body);
    await managerPage.reload({waitUntil:'domcontentloaded'});
    await managerPage.getByRole('button',{name:'POS review',exact:true}).click();
    const desk = managerPage.getByRole('region',{name:'POS reconciliation review'});
    await desk.getByText('Map headers from another register',{exact:true}).click();
    const content = Buffer.from('Transaction ID,SKU,UTC timestamp,Net Sales,Tax,Quantity,Event Type,Customer Name\n'
      +'SYN-REGISTER-ROW-A,'+tag+',2026-11-30T19:00:00-05:00,$20.03,$1.25,1,Payment,Synthetic Private Person\n'
      +'SYN-REGISTER-ROW-B,'+tag+',2026-11-30T19:00:00-05:00,$20.03,$1.25,2,Payment,Synthetic Second Person');
    const digest=createHash('sha256').update(content).digest('hex');
    await desk.getByLabel('Mapped register CSV').setInputFiles({name:'synthetic-register.csv',mimeType:'text/csv',buffer:content});
    const map=desk.getByRole('form',{name:'Confirm register column mapping'});
    await map.getByLabel('Source date format').selectOption('offset');
    await map.getByLabel('Source amount format').selectOption('usd_symbol');
    await map.getByRole('checkbox').check();
    await map.getByRole('button',{name:'Preview mapped register rows'}).click();
    const preview=desk.getByRole('region',{name:'Register preview'});
    await expect(preview.getByText(/1 matched .*1 invalid/)).toBeVisible();
    await expect(preview.getByRole('listitem').filter({hasText:'Row 3 · invalid'})).toContainText('Quantity is not exactly one.');
    await expect(preview.getByText(/Synthetic (Private|Second) Person|SYN-REGISTER-ROW/)).toHaveCount(0);
    const [write]=await Promise.all([waitForWrite(managerPage),preview.getByRole('button',{name:'Save manager review receipt'}).click()]);
    const sent=write.request().postDataJSON();
    expect(JSON.stringify(sent)).not.toMatch(/SYN-REGISTER-ROW|Synthetic (Private|Second) Person|SYNTHETIC-MAPPED|Quantity is not exactly one/);
    expect(write.status(),await write.text()).toBe(201);
    const receipt=await write.json();
    expect(receipt.data).toMatchObject({mappingVersion:'mapped-pos-sales-v1',sourceSha256:digest,reviewed:1,invalid:1,saleBasisCents:2003});
    await managerPage.reload({waitUntil:'domcontentloaded'});
    await managerPage.getByRole('button',{name:'POS review',exact:true}).click();
    await desk.getByText('POS review · '+digest.slice(0,12),{exact:false}).click();
    await expect(desk.getByText('SHA-256: '+digest,{exact:true})).toBeVisible();
    await expect(desk.getByText(/Reviewed sales \$20.03/)).toBeVisible();
    const replay=await api(managerPage,'POST',operationsPath,tenant,sent);
    expect(replay.status,replay.body).toBe(200);
    expect(JSON.parse(replay.body).id).toBe(receipt.id);
    const handoffReference='SYN-HANDOFF-'+suffix.toUpperCase();
    const batchTags=['RUN-'+suffix.toUpperCase()+'-1','RUN-'+suffix.toUpperCase()+'-10'];
    const batch=await api(managerPage,'POST',operationsPath,tenant,{kind:'batch_intake',title:'Synthetic receiving handoff',
      data:{consignorId:JSON.parse(party.body).id,reference:handoffReference,consignorShareBps:6000,
        rowsA:JSON.stringify(batchTags.map(sku=>({title:'Synthetic physical item '+sku,sku,askingCents:800,condition:'excellent',category:'Home'}))),
        rowsB:'[]',verified:true}});
    expect(batch.status,batch.body).toBe(201);
    const sealed=JSON.parse(batch.body);
    const originalLines=JSON.parse(sealed.data.receiptRows) as {id:string;sku:string}[];
    expect(originalLines.map(row=>row.sku)).toEqual(batchTags);
    await managerPage.reload({waitUntil:'domcontentloaded'});
    await managerPage.getByRole('button',{name:'Batch intake',exact:true}).click();
    const receiving=managerPage.getByRole('region',{name:'Batch intake receipts',exact:true});
    await receiving.getByText(new RegExp('^'+handoffReference+' · 2 received')).click();
    await receiving.getByText('Review physical intake handoff',{exact:true}).click();
    const scanner=receiving.getByRole('form',{name:'Scan a received batch tag'});
    const field=scanner.getByRole('textbox',{name:'Scan an original handoff tag'});
    const handoff=receiving.getByRole('form',{name:'Review physical intake handoff'});
    const first=handoff.getByRole('combobox',{name:batchTags[0],exact:true});
    const second=handoff.getByRole('combobox',{name:batchTags[1],exact:true});
    await field.fill(batchTags[0]);await field.press('Enter');
    await expect(first).toBeFocused();
    await expect(first).toHaveValue('');
    await expect(second).toHaveValue('');
    const reviews=async()=>await pg.query<{id:string;data:Record<string,unknown>}>(
      "SELECT id,data FROM module_workflow_items WHERE tenant_id=$1 AND item_type='industry_v1:intake_review' AND data->>'batchId'=$2",[tenant,sealed.id]);
    expect((await reviews()).rows).toHaveLength(0);
    await first.selectOption('damaged');
    await field.fill(batchTags[1]);await field.press('Enter');
    await expect(second).toBeFocused();
    await expect(second).toHaveValue('');
    await second.selectOption('present');
    await handoff.getByLabel('Handoff evidence reference').fill(handoffReference+'-REVIEW');
    await handoff.getByRole('checkbox').check();
    const [reviewedHandoff]=await Promise.all([waitForWrite(managerPage),
      handoff.getByRole('button',{name:'Seal intake handoff',exact:true}).click()]);
    expect(reviewedHandoff.status(),await reviewedHandoff.text()).toBe(201);
    await managerPage.reload({waitUntil:'domcontentloaded'});
    await managerPage.getByRole('button',{name:'Batch intake',exact:true}).click();
    await receiving.getByText(new RegExp('^'+handoffReference+' · 2 received')).click();
    const sealedHandoff=receiving.getByRole('region',{name:'Sealed intake handoff',exact:true});
    await expect(sealedHandoff.getByRole('listitem').filter({hasText:batchTags[0]+': Damaged'})).toBeVisible();
    await expect(sealedHandoff.getByRole('listitem').filter({hasText:batchTags[1]+': Present and matched'})).toBeVisible();
    const receiptRows=(await reviews()).rows;
    expect(receiptRows).toHaveLength(1);
    expect(receiptRows[0].data).toMatchObject({batchId:sealed.id,batchVersion:sealed.version,discrepancies:1});
    const retainedBatch=await pg.query<{status:string;version:number;data:Record<string,unknown>}>(
      "SELECT status,version,data FROM module_workflow_items WHERE tenant_id=$1 AND id=ANY($2::text[]) ORDER BY data->>'sku'",
      [tenant,originalLines.map(row=>row.id)]);
    expect(retainedBatch.rows).toHaveLength(2);
    for(const stockRow of retainedBatch.rows)expect(stockRow).toMatchObject({status:'received',version:1,
      data:{saleCents:null,settlementReference:null}});
    const pickupTag='PICKUP-'+suffix.toUpperCase();
    const pickupStock=await api(managerPage,'POST',operationsPath,tenant,{kind:'stock_item',title:'Exact pickup tag fixture',
      data:{consignorId:JSON.parse(party.body).id,sku:pickupTag,askingPriceCents:2100,consignorShareBps:6000,
        saleCents:null,saleDate:null,settledDate:null,settlementReference:null}});
    expect(pickupStock.status,pickupStock.body).toBe(201);
    const picked=JSON.parse(pickupStock.body);
    const floor=await api(managerPage,'PATCH',operationsPath+'/'+picked.id,tenant,{expectedVersion:picked.version,status:'on_floor'});
    expect(floor.status,floor.body).toBe(200);
    const start=new Date().toISOString().slice(0,10),deadline=new Date(Date.now()+2*86400000).toISOString().slice(0,10);
    const withdrawn=await api(managerPage,'PATCH',operationsPath+'/'+picked.id,tenant,{expectedVersion:JSON.parse(floor.body).version,
      status:'withdrawn',data:{custodyCause:'consignor_request',noticeSentOn:start,noticeReference:'SYN-PICKUP-NOTICE-'+suffix,pickupDueOn:deadline}});
    expect(withdrawn.status,withdrawn.body).toBe(200);
    const custody=JSON.parse(withdrawn.body);
    await managerPage.reload({waitUntil:'domcontentloaded'});
    await managerPage.getByRole('button',{name:'Pickup queue',exact:true}).click();
    const pickup=managerPage.getByRole('region',{name:'Internal pickup queue',exact:true});
    const scan=pickup.getByRole('textbox',{name:'Scan or enter a pickup tag',exact:true});
    await scan.fill(pickupTag.toLowerCase());await scan.press('Enter');
    await expect(pickup.getByRole('status').filter({hasText:'Exact tag found'})).toBeVisible();
    await expect(pickup.getByText('Original pickup deadline: '+deadline+' UTC',{exact:true})).toBeVisible();
    await expect(pickup.getByRole('form',{name:'Review pickup '+pickupTag,exact:true})).toBeVisible();
    const {rows:[retainedCustody]}=await pg.query<{status:string;version:number;data:Record<string,unknown>}>(
      'SELECT status,version,data FROM module_workflow_items WHERE tenant_id=$1 AND id=$2',[tenant,picked.id]);
    expect(retainedCustody).toMatchObject({status:'withdrawn',version:custody.version,data:custody.data});
    const cashierPage=await signIn(cashierEmail,1);
    await requireCapability(cashierPage,tenant,false);
    await expect(cashierPage.getByRole('button',{name:'POS review',exact:true})).toHaveCount(0);
    await expect(cashierPage.getByRole('button',{name:'Pickup queue',exact:true})).toHaveCount(0);
    const denied=await api(cashierPage,'POST',operationsPath,tenant,sent);
    expect(denied.status,denied.body).toBe(403);
    const persisted=await pg.query<{id:string;data:Record<string,unknown>}>(
      "SELECT id,data FROM module_workflow_items WHERE tenant_id=$1 AND module_slug='consignment' AND item_type='industry_v1:pos_evidence_review' AND data->>'sourceSha256'=$2",[tenant,digest]);
    expect(persisted.rows).toHaveLength(1);
    expect(persisted.rows[0]).toMatchObject({id:receipt.id,data:{reviewed:1,invalid:1,saleBasisCents:2003}});
    expect(JSON.stringify(persisted.rows[0].data)).not.toMatch(/SYN-REGISTER-ROW|Synthetic (Private|Second) Person|SYNTHETIC-MAPPED|Quantity is not exactly one/);
    const persistedStock=await pg.query<{status:string;data:Record<string,unknown>}>(
      "SELECT status,data FROM module_workflow_items WHERE tenant_id=$1 AND id=$2",[tenant,stock.id]);
    expect(persistedStock.rows).toEqual([{status:stock.status,data:stock.data}]);
  } finally {
    await Promise.allSettled(contexts.map(context=>context.close()));
    try {
      if(promotedId)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND slug='consignment' AND status='beta'",[promotedId]);
    } finally {await pg.end();}
  }
});
