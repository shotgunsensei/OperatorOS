import { expect, test } from '@playwright/test';
import { randomInt, randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { assertLocalBrowserTestEnvironment } from '../../../scripts/parity/lib/database.mjs';

const appOrigin = 'https://app.operatoros.net';
const authOrigin = 'https://auth.operatoros.net';
const workspacePath = '/app/apps/consignment';
const operationsPath = '/api/modules/consignment/industry-operations';
type InventoryRecord = { id: string; version: number; status: string };

test('Consignment exact-host clerk sale, manager quarantine, independent custody and protected history', async ({ request, browser }) => {
  test.setTimeout(180_000);
  const { database, apiUrl, rootUrl, webUrl } = assertLocalBrowserTestEnvironment(process.env, { requireExactHosts: true });
  const suffix = randomUUID().slice(0, 12);
  const ownerEmail = 'consignment-owner-' + suffix + '@example.test';
  const cashierEmail = 'consignment-cashier-' + suffix + '@example.test';
  const witnessEmail = 'consignment-witness-' + suffix + '@example.test';
  const foreignEmail = 'consignment-foreign-' + suffix + '@example.test';
  const password = 'Consignment-Disposable-Only-89!';
  const refundReference = 'SYN-REFUND-' + suffix.toUpperCase();
  const custodyReference = randomUUID();
  const reference = 'RECORD-ONLY-' + suffix.toUpperCase();
  const skuA = 'DISH-' + suffix.toUpperCase();
  const skuB = 'VASE-' + suffix.toUpperCase();
  const permitted = new Set([rootUrl, appOrigin, authOrigin]);
  for (const [i, email] of [ownerEmail, cashierEmail, witnessEmail, foreignEmail].entries()) {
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
      [[ownerEmail, cashierEmail, witnessEmail, foreignEmail]],
    );
    expect(actors.rows).toHaveLength(4);
    const owner = actors.rows.find(row => row.email === ownerEmail)!;
    const cashier = actors.rows.find(row => row.email === cashierEmail)!;
    const tenant = owner.tenant_id;
    const witness = actors.rows.find(row => row.email === witnessEmail)!;
    const foreign = actors.rows.find(row => row.email === foreignEmail)!;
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
    const extra = await pg.query(`
      INSERT INTO tenant_modules (tenant_id,module_id,status,source,allow_all_members)
      SELECT $1,id,'enabled','admin',true FROM modules WHERE slug='consignment'
        AND base_url=$2 AND archived_at IS NULL AND status IN ('beta','live','active')
      ON CONFLICT (tenant_id,module_id) DO UPDATE SET status='enabled',source='admin',allow_all_members=true
    `, [foreign.tenant_id, workspacePath]);
    expect(extra.rowCount).toBe(1);
    for (const actor of [cashier, witness]) {
      const row = await pg.query("INSERT INTO tenant_users (tenant_id,user_id,role) VALUES ($1,$2,'member')", [tenant, actor.id]);
      expect(row.rowCount).toBe(1);
      await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id=$2', [tenant, actor.id]);
    }
    const elevated = await pg.query(`
      INSERT INTO tenant_user_module_access (tenant_id,user_id,module_id,access_level)
      SELECT $1,$2,id,'manager' FROM modules WHERE slug='consignment'
        AND base_url=$3 AND archived_at IS NULL AND status IN ('beta','live','active')
    `, [tenant, witness.id, workspacePath]);
    expect(elevated.rowCount).toBe(1);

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
    const cashierPage=await signIn(cashierEmail,1);
    await requireCapability(cashierPage,tenant,false);
    await expect(cashierPage.getByRole('button',{name:'Pickup queue',exact:true})).toHaveCount(0);
    const consignor=await api(cashierPage,'POST',operationsPath,tenant,{kind:'consignor',title:'Synthetic return consignor',
      data:{reference:'SYN-RETURN-CONSIGNOR-'+suffix}});
    expect(consignor.status,consignor.body).toBe(201);
    const consignorId=JSON.parse(consignor.body).id;
    async function seedStock(title:string,sku:string,askingPriceCents:number){
      const data={consignorId,sku,askingPriceCents,consignorShareBps:6000,saleCents:null,saleDate:null,
        settledDate:null,settlementReference:null};
      const create=await api(cashierPage,'POST',operationsPath,tenant,{kind:'stock_item',title,data});
      expect(create.status,create.body).toBe(201);
      const stock:InventoryRecord=JSON.parse(create.body);
      const move=await api(cashierPage,'PATCH',operationsPath+'/'+stock.id,tenant,{expectedVersion:stock.version,status:'on_floor',data});
      expect(move.status,move.body).toBe(200);
      return stock.id;
    }
    const returnedId=await seedStock('Dish',skuA,1101), keptId=await seedStock('Vase',skuB,2001);
    await cashierPage.reload({waitUntil:'domcontentloaded'});
    const inventory=cashierPage.getByRole('region',{name:'Stock queue'});
    const scan=inventory.getByRole('textbox',{name:'Scan or enter a tag'});
    for(const sku of [skuA,skuB]){
      await scan.fill(sku.toLowerCase());
      await scan.press('Enter');
      await expect(inventory.getByText('One exact tag match.')).toBeVisible();
      await cashierPage.getByRole('button',{name:'Hold and add to checkout',exact:true}).click();
      await expect(cashierPage.getByRole('button',{name:'In checkout',exact:true})).toBeVisible();
    }
    async function openCheckout(page:Page){
      await page.getByRole('button',{name:'Checkout',exact:true}).click();
      return page.getByRole('region',{name:'Recorded checkout receipts'});
    }
    const receipts=await openCheckout(cashierPage);
    const checkout=cashierPage.getByRole('region',{name:'Recorded tender checkout'});
    await expect(checkout.getByText('Listed item proceeds:',{exact:false})).toContainText('$31.02');
    await checkout.getByLabel('Already accepted tender').selectOption('external_card');
    await checkout.getByLabel('External receipt or unique cash drawer reference').fill(reference);
    await checkout.getByLabel('Tax charged externally (USD)').fill('0.00');
    await checkout.getByLabel('Full tender already accepted (USD)').fill('31.02');
    await checkout.getByRole('checkbox',{name:/verified every held item/}).check();
    const [checkoutWrite]=await Promise.all([waitForWrite(cashierPage),checkout.getByRole('button',{name:'Record checkout and create receipt'}).click()]);
    expect(checkoutWrite.status(),await checkoutWrite.text()).toBe(201);
    const checkoutId=(await checkoutWrite.json()).id;
    await expect(receipts.getByText('Receipt '+checkoutId+' · 2 item(s)')).toBeVisible();
    const native=async(id:string,slug='consignment')=>(await pg.query(`
      SELECT id,item_type,status,version,created_by_user_id,data FROM module_workflow_items
      WHERE tenant_id=$1 AND module_slug=$2 AND id=$3 AND deleted_at IS NULL
    `,[tenant,slug,id])).rows[0];
    const original=await native(checkoutId);
    expect(original).toMatchObject({status:'recorded',created_by_user_id:cashier.id,data:{itemCount:2,externalTaxCents:0,
      recordedTenderCents:3102,tenderMethod:'external_card',tenderReference:reference}});
    expect(original.data.drawerShiftId).toBeUndefined();
    const retained=await native(keptId);
    expect(retained).toMatchObject({status:'sold',data:{checkoutReceiptId:checkoutId,saleCents:2001}});
    const returning=await native(returnedId);
    expect(returning).toMatchObject({status:'sold',data:{checkoutReceiptId:checkoutId,saleCents:1101}});

    async function openReceipt(page:Page) {
      const area=await openCheckout(page);
      await area.getByLabel('Find exact external reference').fill(reference.toLowerCase());
      const summary=area.locator('summary').filter({hasText:reference});
      await expect(summary).toHaveCount(1);
      await summary.click();
      await expect(area.getByText('Receipt '+checkoutId+' · 2 item(s)')).toBeVisible();
      return area;
    }
    const ownerPage=await signIn(ownerEmail,0);
    await requireCapability(ownerPage,tenant,true);
    // Signed manager opens the real pickup queue over persisted source and review records.
    const utcNow=new Date();
    await ownerPage.clock.setFixedTime(utcNow);
    const utcDate=(offset:number)=>new Date(+utcNow+offset*86_400_000).toISOString().slice(0,10);
    const pickupTitles=['Due internal pickup follow-up','Unverified pickup source','Future pickup already reviewed'];
    for(const [index,title] of pickupTitles.entries()){
      const data={consignorId,sku:'PICKUP-'+index+'-'+suffix,askingPriceCents:1599,consignorShareBps:6000,
        saleCents:null,saleDate:null,settledDate:null,settlementReference:null};
      const listed=await api(ownerPage,'POST',operationsPath,tenant,{kind:'stock_item',title,data});
      expect(listed.status,listed.body).toBe(201);
      const item:InventoryRecord=JSON.parse(listed.body);
      const out=await api(ownerPage,'PATCH',operationsPath+'/'+item.id,tenant,{expectedVersion:item.version,status:'withdrawn',
        data:{custodyCause:'consignor_request',noticeSentOn:utcDate(-14),noticeReference:'SYN-NOTICE-'+index+'-'+suffix,
          pickupDueOn:utcDate(14)}});
      expect(out.status,out.body).toBe(200);
      const withdrawn:InventoryRecord=JSON.parse(out.body);
      if(index===1){
        // Deliberately incomplete historical evidence: normal writes correctly refuse this shape.
        const fixture=await pg.query("UPDATE module_workflow_items SET data=data-'noticeReference' WHERE tenant_id=$1 AND id=$2 AND module_slug='consignment' AND status='withdrawn'",
          [tenant,item.id]);
        expect(fixture.rowCount).toBe(1);
        continue;
      }
      const review=await api(ownerPage,'POST',operationsPath,tenant,{kind:'pickup_queue_review',title:'Internal pickup follow-up',
        data:{stockId:item.id,expectedVersion:withdrawn.version,lastReviewId:null,nextCheckOn:utcDate(index===0?0:7),
          outcome:'awaiting_pickup',reference:'SYN-FOLLOW-'+index+'-'+suffix,reason:'Verified synthetic counter follow-up evidence.',reviewed:true}});
      expect(review.status,review.body).toBe(201);
    }
    const pickupSnapshot=async()=>(await pg.query(
      "SELECT id,status,version,data FROM module_workflow_items WHERE tenant_id=$1 AND module_slug='consignment' ORDER BY id",[tenant])).rows;
    const beforePickup=await pickupSnapshot();
    const queueWrites:string[]=[];
    const trackPickupWrites=(request:import('@playwright/test').Request)=>{
      if(new URL(request.url()).pathname.startsWith(operationsPath)&&request.method()!=='GET')
        queueWrites.push(request.method());
    };
    ownerPage.on('request',trackPickupWrites);
    try {
      await ownerPage.getByRole('button',{name:'Refresh records',exact:true}).click();
      await ownerPage.getByRole('button',{name:'Pickup queue',exact:true}).click();
      const pickup=ownerPage.getByRole('region',{name:'Internal pickup queue'});
      await pickup.getByLabel('Pickup queue view').selectOption('attention');
      const dueCase=pickup.locator('summary').filter({hasText:pickupTitles[0]});
      const missingCase=pickup.locator('summary').filter({hasText:pickupTitles[1]});
      await expect(dueCase).toContainText('Internal follow-up due today.');
      await expect(missingCase).toContainText('Original deadline evidence needs review.');
      await expect(pickup.getByText(pickupTitles[2],{exact:false})).toHaveCount(0);
      await pickup.getByLabel('Pickup queue view').selectOption('upcoming');
      await expect(pickup.locator('summary').filter({hasText:pickupTitles[2]})).toContainText('Internal follow-up due '+utcDate(7)+' UTC.');
      await expect(dueCase).toHaveCount(0);
      await expect(missingCase).toHaveCount(0);
      await pickup.getByLabel('Pickup queue view').selectOption('attention');
      await dueCase.click();
      const duePanel=dueCase.locator('..');
      await duePanel.getByRole('button',{name:'Open original custody record'}).click();
      await expect(ownerPage.getByRole('region',{name:'Selected stock item'}).getByRole('heading',{name:pickupTitles[0]})).toBeVisible();
      expect(queueWrites).toEqual([]);
      expect(await pickupSnapshot()).toEqual(beforePickup);
    } finally {
      ownerPage.off('request',trackPickupWrites);
    }
    const managerReceipt=await openReceipt(ownerPage);
    const drawer=managerReceipt.getByRole('region',{name:'Original checkout line returns'});
    await drawer.getByText('Record one original receipt item return',{exact:true}).click();
    const form=drawer.getByRole('form',{name:'Record one original receipt item return'});
    await form.getByLabel('Original receipt item').selectOption(returnedId);
    await expect(form.getByLabel('Exact externally refunded item amount (USD)')).toHaveValue('11.01');
    await form.getByLabel('Completed external refund reference').fill(refundReference);
    const date=String(original.data.recordedOn);
    await form.getByLabel('Actual external refund date (UTC)').fill(date);
    await form.getByLabel('Observed stock disposition').selectOption('quarantine');
    await form.getByLabel('Refund evidence note').fill('Verified synthetic external refund and physically segregated the exact tag.');
    await form.getByRole('checkbox',{name:/verified this line/}).check();
    let lostResult:{id:string;command:Record<string,unknown>&{data:Record<string,unknown>}}|undefined;
    let posts=0, refuseNextRead=false;
    const exactReturnRoute=appOrigin+operationsPath;
    await ownerPage.route(exactReturnRoute,route=>route.request().method()==='POST'
      ? route.fulfill({status:400,json:{error:'Synthetic validation refused before saving.'}})
      : route.fallback());
    await form.getByRole('button',{name:'Record original item return'}).click();
    await expect(drawer.getByRole('alert')).toHaveText('Synthetic validation refused before saving.');
    await expect(drawer.getByRole('button',{name:'Check original return'})).toHaveCount(0);
    await expect(form.getByRole('button',{name:'Record original item return'})).toBeEnabled();
    await ownerPage.unroute(exactReturnRoute);
    await ownerPage.route(exactReturnRoute,async route=>{
      if(route.request().method()==='GET'&&refuseNextRead){
        refuseNextRead=false;
        return route.fulfill({status:503,json:{error:'Synthetic fresh read unavailable.'}});
      }
      if(route.request().method()!=='POST')return route.fallback();
      posts++;
      const posted=await route.fetch({url:webUrl+operationsPath,maxRedirects:0,headers:{
        ...await route.request().allHeaders(),host:'app.operatoros.net',
        'x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
      }});
      expect(posted.status()).toBe(201);
      lostResult={id:(await posted.json()).id,command:route.request().postDataJSON()};
      return route.abort('failed');
    });
    await form.getByRole('button',{name:'Record original item return'}).click();
    const checkReturn=drawer.getByRole('button',{name:'Check original return'});
    await expect(checkReturn).toBeVisible();
    const originalReturn=lostResult!.id,originalCommand=lostResult!.command;
    await expect(form.getByRole('button',{name:'Record original item return'})).toBeDisabled();
    refuseNextRead=true;
    await checkReturn.click();
    await expect(drawer.getByRole('alert')).toContainText('Could not confirm this exact return.');
    await expect(form.getByRole('button',{name:'Record original item return'})).toBeDisabled();
    expect(posts).toBe(1);
    await checkReturn.click();
    await expect(drawer.getByRole('status')).toHaveText('Saved original return '+originalReturn+
      '. Refresh records to open its receipt. No refund was sent by this check.');
    expect(posts).toBe(1);
    await ownerPage.unroute(exactReturnRoute);
    const replay=await api(ownerPage,'POST',operationsPath,tenant,originalCommand);
    expect(replay.status,replay.body).toBe(200);
    expect(JSON.parse(replay.body).id).toBe(originalReturn);

    // Even a valid second line cannot use the first line's external refund evidence.
    const reusedEvidence=await api(ownerPage,'POST',operationsPath,tenant,{
      ...originalCommand,data:{...originalCommand.data,stockId:keptId,expectedVersion:retained.version,
        refundedItemCents:2001,refundReference:refundReference.toLowerCase()},
    });
    expect(reusedEvidence.status,reusedEvidence.body).toBe(409);
    expect(reusedEvidence.body).toContain('This refund reference already identifies a different recorded return.');
    const readReturn=async(page:Page,workspace:string)=>{
      const result=await api(page,'GET',operationsPath,workspace);
      expect(result.status,result.body).toBe(200);
      const body=JSON.parse(result.body);
      return {manager:body.capabilities.manager,record:body.records.find((record:InventoryRecord)=>record.id===originalReturn)};
    };
    const ownedReturn=await readReturn(ownerPage,tenant);
    expect(ownedReturn).toMatchObject({manager:true,record:{id:originalReturn,kind:'checkout_line_return',
      status:'recorded',data:{recordedByMe:true}}});
    expect(JSON.stringify(ownedReturn.record)).not.toContain(owner.id);
    expect(await readReturn(cashierPage,tenant)).toEqual({manager:false,record:undefined});
    const quarantinePath=operationsPath+'/return-quarantine/'+originalReturn;
    const ownQuarantine=await api(ownerPage,'GET',quarantinePath,tenant);
    expect(ownQuarantine.status,ownQuarantine.body).toBe(200);
    expect(JSON.parse(ownQuarantine.body)).toMatchObject({canRecord:false,handoff:null});
    const financialReturn=await native(originalReturn);
    const quarantined=await native(returnedId);
    expect(financialReturn).toMatchObject({created_by_user_id:owner.id,data:{checkoutId,stockId:returnedId,refundedItemCents:1101,
      consignorShareReversalCents:661,shopShareReversalCents:440,disposition:'quarantine',refundReference}});
    expect(quarantined).toMatchObject({status:'sale_returned',data:{returnReceiptId:originalReturn,returnDisposition:'quarantine',returnConsignorCents:661}});
    expect(await native(checkoutId)).toEqual(original);
    expect(await native(keptId)).toEqual(retained);

    await ownerPage.context().close();
    const witnessPage=await signIn(witnessEmail,2);
    await requireCapability(witnessPage,tenant,true);
    const peerReturn=await readReturn(witnessPage,tenant);
    expect(peerReturn).toMatchObject({manager:true,record:{id:originalReturn,data:{recordedByMe:false}}});
    expect(JSON.stringify(peerReturn.record)).not.toContain(owner.id);
    const witnessReceipt=await openReceipt(witnessPage);
    const returnSummary=witnessReceipt.locator('summary').filter({hasText:refundReference});
    await returnSummary.click();
    await expect(witnessReceipt.getByText('Consignor payable reversed: $6.61')).toBeVisible();
    await witnessReceipt.getByText('Complete quarantine custody record',{exact:true}).click();
    await witnessReceipt.getByRole('button',{name:'Load quarantine custody'}).click();
    await witnessReceipt.getByLabel('Scan actual returned tag').fill(skuA);
    await witnessReceipt.getByLabel('Verified original consignor reference').fill('SYN-RETURN-CONSIGNOR-'+suffix);
    await witnessReceipt.getByLabel('Actual handoff date (UTC)').fill(date);
    await witnessReceipt.getByLabel('Opaque custody evidence UUID').fill(custodyReference);
    await witnessReceipt.getByRole('checkbox',{name:/witnessed handoff/}).check();
    const [handoffWrite]=await Promise.all([waitForWrite(witnessPage,quarantinePath),
      witnessReceipt.getByRole('button',{name:'Seal verified handoff'}).click()]);
    expect(handoffWrite.status(),await handoffWrite.text()).toBe(201);
    const handoffId=(await handoffWrite.json()).handoff.id;
    await expect(witnessReceipt.getByText(/Physical handoff to original consignor recorded/)).toContainText(custodyReference);
    const saved=await native(handoffId,'consignment-quarantine-custody-private');
    expect(saved).toMatchObject({created_by_user_id:witness.id,data:{returnId:originalReturn,stockId:returnedId,checkoutId,
      originalConsignorId:consignorId,reference:custodyReference,physicalTag:skuA,consignorReference:'SYN-RETURN-CONSIGNOR-'+suffix}});
    expect(await native(returnedId)).toEqual(quarantined);
    expect(await native(originalReturn)).toEqual(financialReturn);
    expect(await native(checkoutId)).toEqual(original);
    expect(await native(keptId)).toEqual(retained);
    await witnessPage.reload({waitUntil:'domcontentloaded'});
    const reopened=await openReceipt(witnessPage);
    await reopened.locator('summary').filter({hasText:refundReference}).click();
    await reopened.getByText('Complete quarantine custody record',{exact:true}).click();
    await reopened.getByRole('button',{name:'Load quarantine custody'}).click();
    await expect(reopened.getByText(/Physical handoff to original consignor recorded/)).toContainText(custodyReference);
    await witnessPage.context().setOffline(true);
    try {
      await reopened.getByRole('button',{name:'Load quarantine custody'}).click();
      await expect(reopened.getByRole('alert')).toBeVisible();
      await expect(reopened.getByText(/Physical handoff to original consignor recorded/)).toHaveCount(0);
      await expect(reopened.getByRole('button',{name:'Seal verified handoff'})).toHaveCount(0);
    } finally {
      await witnessPage.context().setOffline(false);
    }
    await reopened.getByRole('button',{name:'Load quarantine custody'}).click();
    await expect(reopened.getByText(/Physical handoff to original consignor recorded/)).toContainText(custodyReference);
    expect(await native(handoffId,'consignment-quarantine-custody-private')).toEqual(saved);
    expect(await witnessPage.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await witnessPage.context().close();
    await cashierPage.reload({waitUntil:'domcontentloaded'});
    const cashierHistory=await openReceipt(cashierPage);
    await expect(cashierHistory.getByText(skuA+' · Dish · $11.01',{exact:true})).toBeVisible();
    await expect(cashierHistory.getByText(skuB+' · Vase · $20.01',{exact:true})).toBeVisible();
    await expect(cashierHistory.getByRole('region',{name:'Original checkout line returns'})).toHaveCount(0);
    expect((await api(cashierPage,'GET',quarantinePath,tenant)).status).toBe(403);
    await cashierPage.context().close();
    const foreignPage=await signIn(foreignEmail,3);
    await requireCapability(foreignPage,foreign.tenant_id,true);
    const foreignReceipt=await openCheckout(foreignPage);
    await foreignReceipt.getByLabel('Find exact external reference').fill(reference);
    await expect(foreignReceipt.getByText('No recorded receipt matches that reference.')).toBeVisible();
    expect((await api(foreignPage,'GET',quarantinePath,foreign.tenant_id)).status).toBe(404);
  } finally {
    await Promise.allSettled(contexts.map(context=>context.close()));
    try {
      if(promotedId)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND slug='consignment' AND status='beta'",[promotedId]);
    } finally {await pg.end();}
  }
});
