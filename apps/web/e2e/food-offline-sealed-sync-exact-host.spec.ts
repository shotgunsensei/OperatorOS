import { expect, test as base } from '@playwright/test';
import { randomInt, randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { assertLocalBrowserTestEnvironment } from '../../../scripts/parity/lib/database.mjs';

const test=base.extend<{foodRegisterCatalog:boolean}>({
  foodRegisterCatalog:async ({},use)=>{
    const {database}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
    const connection=new Client({connectionString:database.url});
    await connection.connect();
    let promoted=false;
    try{
      // Activate just the seeded canonical Food Truck row inside the
      // disposable suite. Do not flip all six offerings for unrelated tests.
      const changed=await connection.query(`UPDATE modules SET status='beta'
        WHERE slug='food-truck-ops' AND base_url='/app/apps/food-truck-ops'
          AND category='industry' AND plan_min='operatoros-v2' AND archived_at IS NULL
          AND entitlement_webhook_url IS NULL AND status='coming_soon'`);
      promoted=changed.rowCount===1;
      await use(promoted);
    }finally{
      try{
        if(promoted)await connection.query(`UPDATE modules SET status='coming_soon'
          WHERE slug='food-truck-ops' AND base_url='/app/apps/food-truck-ops'
            AND category='industry' AND plan_min='operatoros-v2' AND archived_at IS NULL
            AND entitlement_webhook_url IS NULL AND status='beta'`);
      }finally{await connection.end();}
    }
  },
});
test.use({ actionTimeout: 12_000 });

test('Food Truck exact-host sealed offline cash retry preserves the original batch',async({page,request,context,foodRegisterCatalog})=>{
  void foodRegisterCatalog;
  test.setTimeout(115_000);
  const {database,apiUrl,rootUrl,webUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const pilotTenant=process.env.OPERATOROS_FOOD_REGISTER_OFFLINE_PILOT_TENANT_ID;
  if(!pilotTenant)throw new Error('A verified disposable offline pilot tenant is required.');
  expect(pilotTenant).toMatch(/^[a-f0-9-]{36}$/);
  const email='food-sealed-sync-'+randomUUID()+'@example.test', password='Disposable-Sealed-Sync-Only-53!';
  const registered=await request.post(apiUrl+'/v1/auth/register',{
    headers:{host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net',
      'x-forwarded-proto':'https','x-forwarded-for':'10.78.92.'+randomInt(10,230)},
    data:{email,password,name:'Synthetic Food Truck offline cashier'},
  });
  expect(registered.status(),await registered.text()).toBe(202);
  const pg=new Client({connectionString:database.url});
  await pg.connect();
  let actor:{id:string;tenant_id:string};
  try{
    const user=await pg.query<{id:string;tenant_id:string}>('SELECT id,current_tenant_id AS tenant_id FROM users WHERE email=$1',[email]);
    expect(user.rows).toHaveLength(1);actor=user.rows[0];
    await pg.query('INSERT INTO tenants(id,name,slug,type,owner_user_id) VALUES ($1,$2,$3,$4,$5)',
      [pilotTenant,'Synthetic Offline Recovery','register-recovery-'+pilotTenant,'company',actor.id]);
    await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES ($1,$2,'owner')",[pilotTenant,actor.id]);
    await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id=$2',[pilotTenant,actor.id]);
    actor.tenant_id=pilotTenant;
    const grant=await pg.query(`INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members)
      SELECT $1,id,'enabled','admin',true FROM modules WHERE slug='food-truck-ops' AND status IN ('beta','live','active')
      ON CONFLICT (tenant_id,module_id) DO UPDATE SET status='enabled',source='admin',allow_all_members=true`,[actor.tenant_id]);
    expect(grant.rowCount).toBe(1);
  }finally{await pg.end();}
  const appOrigin='https://app.operatoros.net';
  const origins=new Set([rootUrl,appOrigin,'https://auth.operatoros.net']);
  await context.route('**/*',route=>origins.has(new URL(route.request().url()).origin)?route.continue():route.abort());
  await page.setViewportSize({width:390,height:844});
  await page.goto(appOrigin+'/app/apps/food-truck-ops');
  await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(password);
  await page.getByTestId('button-login').click();
  await expect(page).toHaveURL(appOrigin+'/app/apps/food-truck-ops');
  await expect.poll(async()=>(await context.cookies(appOrigin)).some(cookie=>cookie.name==='operatoros_session'&&cookie.httpOnly&&cookie.secure)).toBe(true);
  const write = async (path: string, data: object) => {
    const result = await page.evaluate(async ({ path, data, tenant }) => {
      const response = await fetch(path, {
        method:'PUT', headers:{ 'Content-Type':'application/json', 'X-Tenant-Id':tenant },
        credentials:'same-origin', body:JSON.stringify(data),
      });
      return { status:response.status, body:await response.text() };
    }, { path, data, tenant:actor.tenant_id });
    expect(result.status, result.body).toBe(201);
  };
  const stationId=randomUUID(),drawer=randomUUID(),station='/api/modules/food-truck-ops/register/stations/'+stationId;
  await write(station,{label:'Synthetic offline recovery',cashierId:actor.id});
  await write(station+'/menus/'+randomUUID(),{label:'Offline menu',taxBasisPoints:0,effectiveAt:null,favoriteItemIds:['tea'],
    items:[{id:'tea',name:'Iced tea',prepLane:'cold',allergyNotes:'',variants:[{id:'standard',name:'Standard',priceCents:250}],modifierGroups:[]}]});
  await write(station+'/drawers/'+drawer,{floatCents:1000});
  await test.step('Recover only the original sealed payment after its response is lost',async()=>{
    const pg=new Client({connectionString:database.url});
    await pg.connect();
    const launcherPath='/food-register-offline/index.html';
    const bundle=await build({stdin:{
      resolveDir:resolve(import.meta.dirname,'../src/components/industry'),loader:'ts',
      contents:`import * as cash from './food-offline-session';
        if (location.href==='https://app.operatoros.net/food-register-offline/index.html')
          Object.assign(globalThis,{foodPilot:cash});
        `,
    },bundle:true,write:false,format:'iife',platform:'browser'});
    await context.addInitScript({content:bundle.outputFiles[0].text});
    let launcher=await context.newPage();
    try{
      const menu=(await pg.query<{id:string}>(`SELECT id FROM food_register_menus
        WHERE tenant_id=$1 AND station_id=$2 AND effective_at<=statement_timestamp() ORDER BY effective_at DESC LIMIT 1`,
      [actor.tenant_id,stationId])).rows[0].id;
      const scope={tenant:actor.tenant_id,actor:actor.id,drawer};
      const sale={orderId:randomUUID().toString(),expectedTotalCents:250,receivedCents:300,tipCents:0,
        lines:[{itemId:'tea',variantId:'standard',quantity:1,modifierIds:[]}]};
      type Pilot=typeof import('../src/components/industry/food-offline-session');
      const path='/api/modules/food-truck-ops/register/drawers/'+drawer;
      const put=(path:string,body:unknown)=>page.evaluate(async ({path,body,tenant})=>{
        const res=await fetch(path,{method:'PUT',credentials:'same-origin',
          headers:{'Content-Type':'application/json','X-Tenant-Id':tenant},body:JSON.stringify(body)});
        return {status:res.status,cache:res.headers.get('cache-control'),body:await res.json()};
      },{path,body,tenant:actor.tenant_id});
      await launcher.goto(appOrigin+'/app/apps/food-truck-ops');
      await launcher.getByRole('button',{name:'Open register'}).click();
      await launcher.getByRole('button',{name:'Open offline test drawer'}).click();
      await expect(launcher).toHaveURL(appOrigin+launcherPath);
      await expect(launcher.locator('.status[role="status"]')).toHaveText('Offline screen verified');
      await expect(launcher.evaluate(async ()=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        const original=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(...args:Parameters<IDBObjectStore['put']>){
          const request=original.apply(this,args);
          if(this.name==='current')this.transaction.abort();
          return request;
        };
        try {return await foodPilot.prepareStagedOfflineRegister();}
        finally{IDBObjectStore.prototype.put=original;}
      })).rejects.toThrow('OFFLINE_SELECTION_NOT_SAVED');
      const premature=await pg.query('SELECT 1 FROM food_register_offline_grants WHERE tenant_id=$1 AND drawer_id=$2',
        [scope.tenant,drawer]);
      expect(premature.rowCount).toBe(0);
      const enrollPath=appOrigin+path+'/offline/enrollment';
      const enrollmentAttempts:string[]=[];
      await launcher.route(enrollPath,async route=>{
        enrollmentAttempts.push(route.request().postData()??'');
        const response=await route.fetch({url:webUrl+path+'/offline/enrollment',maxRedirects:0,headers:{
          ...await route.request().allHeaders(),host:'app.operatoros.net',
          'x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
        }});
        expect(response.status()).toBe(200);
        await route.abort('failed');
      },{times:1});
      await launcher.getByRole('button',{name:'Prepare test drawer',exact:true}).click();
      await expect(launcher.getByRole('alert')).toContainText('Could not confirm the last action');
      const selected=()=>launcher.evaluate(()=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.inspectOfflineSelection();
      });
      const pendingSelection=await selected();
      expect(pendingSelection).toEqual({...scope,grantId:expect.any(String),menu,station:stationId,state:'linking'});
      const grantId=pendingSelection!.grantId;
      await expect(launcher.evaluate(({scope,sale})=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.beginOfflineRegisterHandoff(scope,sale);
      },{scope,sale})).rejects.toThrow('OFFLINE_ENROLLMENT_UNCONFIRMED');
      await launcher.close();
      launcher=await context.newPage();
      await launcher.goto(appOrigin+'/app/apps/food-truck-ops');
      await launcher.getByRole('button',{name:'Open register'}).click();
      await expect(launcher.getByRole('button',{name:'Open offline test drawer'})).toHaveCount(0);
      await expect(launcher.getByText(/An offline test drawer is already pending/)).toBeVisible();
      const recovery=launcher.getByRole('button',{name:'Resume original offline test drawer'});
      await recovery.click();
      await expect(launcher).toHaveURL(appOrigin+launcherPath);
      await expect(launcher.locator('.status[role="status"]')).toHaveText('Offline screen verified');
      await expect(launcher.getByRole('button',{name:'Prepare test drawer',exact:true})).toHaveCount(0);
      expect(await selected()).toEqual({...scope,grantId,menu,station:stationId,state:'linking'});
      await launcher.route(enrollPath,route=>{
        enrollmentAttempts.push(route.request().postData()??'');
        return route.continue();
      },{times:1});
      await launcher.getByRole('button',{name:'Retry original drawer setup',exact:true}).click();
      await expect(launcher.getByRole('combobox',{name:'Menu item'})).toBeVisible();
      expect(enrollmentAttempts).toEqual([enrollmentAttempts[0],enrollmentAttempts[0]]);
      expect(await selected()).toEqual({...scope,grantId,menu,station:stationId,state:'linked'});
      await expect(launcher.evaluate(({scope,menu,stationId,grantId})=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.prepareOfflineRegister({...scope,drawer:crypto.randomUUID()},menu,stationId,grantId);
      },{scope,menu,stationId,grantId})).rejects.toThrow('OFFLINE_DRAWER_ALREADY_SELECTED');
      const locked=await put(path+'/close',{countedCents:1000});
      expect(locked).toMatchObject({status:409,body:{code:'REGISTER_DRAWER_OFFLINE_PENDING'}});

      await context.setOffline(true);
      expect(await launcher.evaluate(()=>navigator.onLine)).toBe(false);
      await launcher.getByRole('combobox',{name:'Menu item'}).selectOption('tea');
      await launcher.getByRole('button',{name:'Quote test sale'}).click();
      await expect(launcher.getByText('Total $2.50',{exact:true})).toBeVisible();
      await launcher.getByLabel('Quantity',{exact:true}).fill('2');
      await expect(launcher.getByText('Total $2.50',{exact:true})).toHaveCount(0);
      await launcher.getByLabel('Quantity',{exact:true}).fill('1');
      const tender=launcher.getByLabel('Test cash tendered (USD)',{exact:true});
      await tender.fill('2.00');
      await launcher.getByRole('button',{name:'Prepare to collect test cash'}).click();
      await expect(launcher.getByRole('alert')).toHaveText('Test cash is $0.50 short of the $2.50 total. Do not collect yet.');
      await expect(launcher.getByRole('button',{name:'Confirm test cash received'})).toHaveCount(0);
      expect(await launcher.evaluate(({scope})=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.inspectOfflineRegister(scope);
      },{scope})).toEqual({state:'active',orderIds:[]});
      await tender.fill('3.00');
      await launcher.getByRole('button',{name:'Prepare to collect test cash'}).click();
      await expect(launcher.getByText('Collect test cash $3.00 and give $0.50 change.')).toBeVisible();
      await launcher.getByRole('button',{name:'Confirm test cash received'}).click();
      await expect(launcher.getByText('Saved on this device: 1 · Not sent to kitchen.')).toBeVisible();
      const journal=await launcher.evaluate(({scope})=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.inspectOfflineRegister(scope);
      },{scope});
      expect(journal.orderIds).toHaveLength(1);
      const orderId=journal.orderIds[0];
      sale.orderId=orderId;
      const before=await pg.query('SELECT 1 FROM food_register_orders WHERE tenant_id=$1 AND drawer_id=$2 AND id=$3',
        [actor.tenant_id,drawer,orderId]);
      expect(before.rowCount).toBe(0);
      await launcher.close();
      launcher=await context.newPage();
      await launcher.goto(appOrigin+launcherPath);
      await expect(launcher.locator('.status[role="status"]')).toHaveText('Offline screen verified');
      expect(await launcher.evaluate(({scope})=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.inspectOfflineRegister(scope);
      },{scope})).toEqual({state:'active',orderIds:[orderId]});
      // A reloaded launcher and its service worker can briefly share the
      // selection lock. Retry only the exact journaled sale when it's busy.
      await expect.poll(async()=>{
        try {
          return await launcher.evaluate(({scope,sale})=>{
            const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
            return foodPilot.beginOfflineRegisterHandoff(scope,sale);
          },{scope,sale});
        } catch (error) {
          if (error instanceof Error && error.message.includes('OFFLINE_SELECTION_BUSY')) return 'busy';
          throw error;
        }
      },{timeout:4_000}).toBe('recorded');
      // Cashier's next sale crosses the physical handoff boundary. Closing
      // the tab before confirmation must never offer fresh collection on
      // restart, post cash automatically or admit a third sale.
      await launcher.getByRole('combobox',{name:'Menu item'}).selectOption('tea');
      await launcher.getByRole('button',{name:'Add configured item to test cart'}).click();
      await expect(launcher.getByRole('region',{name:'Unsent test cart'})).toContainText('1 saved test lines. No cash recorded.');
      await launcher.getByRole('combobox',{name:'Menu item'}).selectOption('tea');
      await launcher.getByRole('button',{name:'Add configured item to test cart'}).click();
      await expect(launcher.getByRole('region',{name:'Unsent test cart'})).toContainText('2 saved test lines. No cash recorded.');
      await expect(launcher.getByRole('button',{name:'Sync test cash now'})).toBeDisabled();
      await expect(launcher.evaluate(({scope,orderId})=>{const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};return foodPilot.syncOfflineRegister(scope,[orderId]);},{scope,orderId})).rejects.toThrow('UNSENT_DRAFT_PRESENT');
      await launcher.close();launcher=await context.newPage();await launcher.setViewportSize({width:390,height:844});await launcher.goto(appOrigin+launcherPath);
      await expect(launcher.locator('.status[role="status"]')).toHaveText('Offline screen verified');
      await expect(launcher.getByRole('region',{name:'Unsent test cart'})).toContainText('2 saved test lines. No cash recorded.');
      expect(await launcher.evaluate(()=>navigator.onLine)).toBe(false);
      await launcher.getByRole('button',{name:'Quote test sale'}).click();
      await expect(launcher.getByText('Total $5.00',{exact:true})).toBeVisible();
      await launcher.getByLabel('Test cash tendered (USD)',{exact:true}).fill('10.00');
      await launcher.getByRole('button',{name:'Prepare to collect test cash'}).click();
      await expect(launcher.getByText('Collect test cash $10.00 and give $5.00 change.')).toBeVisible();
      const pending=await launcher.evaluate(({scope})=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.inspectOfflineRegister(scope);
      },{scope});
      expect(pending).toEqual({state:'handoff_pending',orderIds:[orderId],pendingOrderId:expect.any(String)});
      const secondId=pending.pendingOrderId!;
      const secondSale={...sale,orderId:secondId,expectedTotalCents:500,receivedCents:1000,
        lines:[{...sale.lines[0],quantity:1},{...sale.lines[0],quantity:1}]};
      expect(secondId).not.toBe(orderId);
      await launcher.close();
      launcher=await context.newPage();
      await launcher.setViewportSize({width:390,height:844});
      await launcher.goto(appOrigin+launcherPath);
      await expect(launcher.locator('.status[role="status"]')).toHaveText('Offline screen verified');
      expect(await launcher.evaluate(()=>navigator.onLine)).toBe(false);
      await expect(launcher.getByText('Cash may already have changed hands. Do not collect it again.')).toBeVisible();
      await expect(launcher.getByText('Original total $5.00 · tender $10.00 · change $5.00')).toBeVisible();
      await expect(launcher.getByRole('button',{name:'Prepare to collect test cash'})).toHaveCount(0);
      await expect(launcher.getByRole('button',{name:'Sync test cash now'})).toHaveCount(0);
      await expect(launcher.evaluate(({scope,secondSale})=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.beginOfflineRegisterHandoff(scope,{...secondSale,orderId:crypto.randomUUID()});
      },{scope,secondSale})).rejects.toThrow('HANDOFF_PENDING');
      await expect(launcher.evaluate(({scope,orderId})=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.syncOfflineRegister(scope,[orderId]);
      },{scope,orderId})).rejects.toThrow('HANDOFF_PENDING');
      expect((await pg.query('SELECT id FROM food_register_orders WHERE tenant_id=$1 AND drawer_id=$2',[scope.tenant,drawer])).rowCount).toBe(0);
      // The attended confirmation records the original marker exactly once.
      await launcher.getByRole('button',{name:'Confirm original test cash was received'}).click();
      await expect(launcher.getByText('Saved on this device: 2 · Not sent to kitchen.')).toBeVisible();
      await expect(launcher.getByRole('region',{name:'Unsent test cart'})).toContainText('Add configured lines to keep a multi-item test cart on this device.');
      await expect(launcher.getByRole('button',{name:'Remove saved test line 1'})).toHaveCount(0);
      expect(await launcher.evaluate(({scope,secondSale})=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.recordReceivedOfflineCash(scope,secondSale);
      },{scope,secondSale})).toEqual({sequence:2,replayed:true});
      expect(await launcher.evaluate(({scope})=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.inspectOfflineRegister(scope);
      },{scope})).toEqual({state:'active',orderIds:[orderId,secondId]});
      expect((await pg.query('SELECT id FROM food_register_orders WHERE tenant_id=$1 AND drawer_id=$2',[scope.tenant,drawer])).rowCount).toBe(0);
      await context.setOffline(false);

      const requests:string[]=[];
      let committed:{sales:Array<{orderId:string;receiptId:string;appliedCents:number;changeCents:number}>}|undefined;
      await launcher.route(appOrigin+path+'/offline/cash',async route=>{
        requests.push(route.request().postData()??'');
        if(requests.length>1)return route.continue();
        const response=await route.fetch({url:webUrl+path+'/offline/cash',maxRedirects:0,headers:{
          ...await route.request().allHeaders(),host:'app.operatoros.net',
          'x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
        }});
        expect(response.status(),await response.text()).toBe(200);
        committed=await response.json();
        return route.abort('failed');
      });
      await launcher.getByRole('button',{name:'Sync test cash now'}).click();
      await expect(launcher.getByRole('alert')).toContainText('Could not confirm the last action');
      expect(committed?.sales).toEqual([{orderId,appliedCents:250,changeCents:50,receiptId:expect.any(String)},{orderId:secondId,appliedCents:500,changeCents:500,receiptId:expect.any(String)}]);
      expect(committed!.sales[0].receiptId).not.toBe(committed!.sales[1].receiptId);
      const release=()=>launcher.evaluate(({scope})=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.releaseSettledOfflineSelection(scope);
      },{scope});
      await expect(release()).rejects.toThrow('OFFLINE_SETTLEMENT_REQUIRED');
      await expect(launcher.getByRole('button',{name:'Prepare to collect test cash'})).toHaveCount(0);
      await expect(launcher.getByText(/This batch is sealed/)).toBeVisible();
      await launcher.getByRole('button',{name:'Retry original test cash sync'}).click();
      await expect(launcher.getByText('Receipt '+committed!.sales[0].receiptId,{exact:false})).toBeVisible();
      await expect(launcher.getByText('Receipt '+committed!.sales[1].receiptId,{exact:false})).toBeVisible();
      await launcher.reload();
      await expect(launcher.getByText('Test cash synced. Routed tickets still need review in Kitchen before prep.')).toBeVisible();
      const done=launcher.getByRole('button',{name:'Done with this test drawer'});
      await done.click();
      await expect(done).toHaveCount(0);
      expect(await selected()).toBeNull();
      expect(requests).toEqual([requests[0],requests[0]]);
      const proof=await pg.query(`SELECT
        (SELECT count(*)::int FROM food_register_cash_postings WHERE tenant_id=$1 AND drawer_id=$2 AND order_id=$3) AS cash,
        (SELECT count(*)::int FROM food_register_kitchen_tickets WHERE tenant_id=$1 AND drawer_id=$2 AND order_id=$3 AND lane='cold') AS prep`,
      [actor.tenant_id,drawer,orderId]);
      expect(proof.rows).toEqual([{cash:1,prep:1}]);
      const secondProof=await pg.query(`SELECT
        (SELECT count(*)::int FROM food_register_cash_postings WHERE tenant_id=$1 AND drawer_id=$2 AND order_id=$3) AS cash,
        (SELECT count(*)::int FROM food_register_kitchen_tickets WHERE tenant_id=$1 AND drawer_id=$2 AND order_id=$3 AND lane='cold') AS prep`,
      [actor.tenant_id,drawer,secondId]);
      expect(secondProof.rows).toEqual([{cash:1,prep:1}]);
      const total=await pg.query(`SELECT count(*)::int n FROM food_register_cash_postings WHERE tenant_id=$1 AND drawer_id=$2`,[scope.tenant,drawer]);
      expect(total.rows).toEqual([{n:2}]);
      const close=await put(path+'/close',{countedCents:1750});
      expect(close).toMatchObject({status:201,body:{drawerId:drawer,openingFloatCents:1000,appliedCashCents:750,expectedCents:1750,countedCents:1750,varianceCents:0}});
      const replay=await put(path+'/close',{countedCents:1750});
      expect(replay).toMatchObject({status:200,body:close.body});
      const discrepancy=await put(path+'/close',{countedCents:1800});
      expect(discrepancy.status).toBe(409);
      expect((await pg.query('SELECT drawer_id FROM food_register_closes WHERE tenant_id=$1 AND drawer_id=$2',[scope.tenant,drawer])).rowCount).toBe(1);
    }finally{await context.setOffline(false); await launcher.close(); await pg.end();}
  });
});
