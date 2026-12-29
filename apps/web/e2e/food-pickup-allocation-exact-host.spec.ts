import {expect,test,type Page} from '@playwright/test';
import {randomInt,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';
const {Client}=createRequire(import.meta.url)('pg') as {Client:new(options:{connectionString:string})=>{
  connect():Promise<void>;end():Promise<void>;
  query<T=unknown>(sql:string,parameters:unknown[]):Promise<{rows:T[];rowCount:number|null}>;
}};

const slug='food-truck-ops';
const app='https://app.operatoros.net';
const auth='https://auth.operatoros.net';
const workspace='/app/apps/'+slug;
const operations='/api/modules/'+slug+'/industry-operations';
const rawPort=process.env.E2E_PROXY_PORT??'443';
const proxyPort=/^\d{1,5}$/.test(rawPort)?Number(rawPort):0;
if(proxyPort<1||proxyPort>65535)throw new Error('Invalid isolated exact-host TLS proxy port');

// Canonical hostnames resolve only to the guarded local proxy; no production traffic.
test.use({ignoreHTTPSErrors:true,serviceWorkers:'block',acceptDownloads:true,actionTimeout:12_000,viewport:{width:390,height:844},launchOptions:{
  executablePath:process.env.OPOS_TEST_CHROMIUM||undefined,
  args:['--no-proxy-server','--disable-background-networking','--ignore-certificate-errors',
    '--host-resolver-rules=MAP operatoros.net 127.0.0.1:'+proxyPort+', MAP *.operatoros.net 127.0.0.1:'+proxyPort+', EXCLUDE localhost'],
}});

async function json<T>(page:Page,tenant:string,path:string,method:'GET'|'POST'='GET',body?:object) {
  const result=await page.evaluate(async({tenant,path,method,body})=>{
    const response=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
      headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
    return {status:response.status,text:await response.text(),cache:response.headers.get('cache-control')};
  },{tenant,path,method,body});
  expect(result.status,result.text).toBe(method==='POST'?201:200);
  return {data:JSON.parse(result.text) as T,cache:result.cache};
}
test('Food exact-host held tickets share one private pickup slot and release without payment',async({page,context,request})=>{
  test.setTimeout(65_000);
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const allowed=new Set([rootUrl,app,auth]);
  // Only network containment: allowed requests and responses are not mocked.
  await context.route('**/*',route=>allowed.has(new URL(route.request().url()).origin)?route.continue():route.abort());
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  const suffix=randomUUID().slice(0,12);
  const email='food-pickup-allocation-'+suffix+'@example.test';
  const password='Disposable-Permit-Readiness-94!';
  const register=await request.post(apiUrl+'/v1/auth/register',{maxRedirects:0,headers:{host:'auth.operatoros.net',
    'x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':'10.88.35.'+randomInt(10,230)},
    data:{email,password,name:'Synthetic Permit Manager'}});
  expect(register.status(),await register.text()).toBe(202);
  const pg=new Client({connectionString:database.url});
  await pg.connect();
  let promoted:string|undefined;
  try {
    const identity=await pg.query<{id:string;tenant_id:string}>('SELECT id,current_tenant_id AS tenant_id FROM users WHERE email=$1',[email]);
    expect(identity.rows).toHaveLength(1);
    const manager=identity.rows[0],tenant=manager.tenant_id;
    const module=await pg.query<{id:string;status:string}>(`SELECT id,status FROM modules
      WHERE slug=$1 AND base_url=$2 AND archived_at IS NULL AND entitlement_webhook_url IS NULL`,[slug,workspace]);
    expect(module.rows).toHaveLength(1);
    const moduleId=module.rows[0].id;
    if(module.rows[0].status==='coming_soon'){
      const updated=await pg.query<{id:string}>("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon' RETURNING id",[moduleId]);
      promoted=updated.rows[0]?.id;
      expect(promoted).toBe(moduleId);
    }else expect(['beta','live','active']).toContain(module.rows[0].status);
    await pg.query(`INSERT INTO tenant_modules (tenant_id,module_id,status,source,allow_all_members)
      VALUES ($1,$2,'enabled','admin',false) ON CONFLICT (tenant_id,module_id) DO UPDATE SET status='enabled',source='admin',allow_all_members=false`,
      [tenant,moduleId]);
    const access=await pg.query("INSERT INTO tenant_user_module_access (tenant_id,user_id,module_id,access_level) VALUES ($1,$2,$3,'manager')",
      [tenant,manager.id,moduleId]);
    expect(access.rowCount).toBe(1);

    await page.goto(rootUrl+'/app');
    await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
    expect(new URL(page.url()).searchParams.get('code_challenge_method')).toBe('S256');
    await page.getByTestId('input-email').fill(email);
    await page.getByTestId('input-password').fill(password);
    await page.getByTestId('button-login').click();
    await expect(page).toHaveURL(/^https:\/\/app\.operatoros\.net\//);
    await expect.poll(async()=>(await context.cookies(app)).find(cookie=>cookie.name==='operatoros_session'))
      .toMatchObject({domain:'app.operatoros.net',secure:true,httpOnly:true,sameSite:'Lax'});
    await expect.poll(()=>new URL(page.url()).searchParams.has('code')).toBe(false);
    expect(new URL(page.url()).origin).toBe(app);

    async function write(path:string,data:object){
      const result=await page.evaluate(async({tenant,path,data})=>{
        const response=await fetch(path,{method:'PUT',credentials:'same-origin',headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},
          body:JSON.stringify(data)});
        return {status:response.status,error:await response.text()};
      },{tenant,path,data});
      expect([200,201],result.error).toContain(result.status);
    }
    const staffStation=randomUUID(),staffStop=randomUUID(),staffDrawer=randomUUID(),staffMenu=randomUUID();
    const staffOrderA=randomUUID(),staffOrderB=randomUUID(),staffDate='2089-12-12';
    const stationPath='/api/modules/food-truck-ops/register/stations/'+staffStation;
    const planPath='/api/modules/food-truck-ops/register/stops/'+staffStop+'/stations/'+staffStation+'/pickup-plan';
    const orderBase='/api/modules/food-truck-ops/register/drawers/'+staffDrawer+'/orders/';
    const prepDb=new Client({connectionString:database.url});
    await prepDb.connect();
    try{
      await prepDb.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
        VALUES ($1,$2,$3,'food-truck-ops','industry_v1:service_event','Phone private allocation stop','planned',$4::jsonb)`,
        [staffStop,tenant,manager.id,JSON.stringify({date:staffDate,startTime:'17:00',location:'Disposable fixture',lead:'Fixture staff',
          brief:'',ordersServed:null,closeout:''})]);
    }finally{await prepDb.end();}
    await write(stationPath,{label:'Phone private allocation window',cashierId:manager.id});
    await write(stationPath+'/menus/'+staffMenu,{label:'Fixture pickup menu',effectiveAt:null,taxBasisPoints:0,favoriteItemIds:['fixture-tea'],
      items:[{id:'fixture-tea',name:'Fixture tea',allergyNotes:'',variants:[{id:'standard',name:'Standard',priceCents:250}],modifierGroups:[]}]});
    await write(stationPath+'/drawers/'+staffDrawer,{floatCents:1000});
    for(const held of [staffOrderA,staffOrderB])await write(orderBase+held,{expectedMenuId:staffMenu,channel:'pickup',note:'Private test note',
      tipCents:0,lines:[{itemId:'fixture-tea',variantId:'standard',quantity:1,modifierIds:[]}]});
    await write(planPath+'/'+randomUUID(),{date:staffDate,timezone:'UTC',stopVersion:1,baseRevision:0,paused:false,reviewed:true,
      slots:[{start:'17:15',end:'17:30',limit:1},{start:'17:30',end:'17:45',limit:1},{start:'17:45',end:'18:00',limit:1}]});
    await write(planPath+'/menu-review/'+randomUUID(),{planRevision:1,menuId:staffMenu,reviewed:true});
    await page.goto(app+workspace);
    await page.getByRole('region',{name:'Stop schedule'}).getByRole('button',{name:/Phone private allocation stop/}).click();
    await page.getByText('Private pickup slot plan',{exact:true}).click();
    const heldDesk=page.getByRole('region',{name:'Private pickup slot plan',exact:true});
    await heldDesk.getByRole('button',{name:'Load pickup stations'}).click();
    await heldDesk.getByLabel('Pickup planning station').selectOption({label:'Phone private allocation window'});
    await heldDesk.getByRole('button',{name:'View pickup plan',exact:true}).click();
    const assigning=heldDesk.getByRole('region',{name:'Assign held pickup ticket'});
    await assigning.getByRole('button',{name:'Load held pickup tickets'}).click();
    await assigning.getByLabel('Held pickup ticket').selectOption(staffDrawer+':'+staffOrderA);
    await assigning.getByRole('combobox',{name:'Pickup slot',exact:true}).selectOption('17:15');
    await assigning.getByRole('button',{name:'Assign pickup slot',exact:true}).click();
    await expect(assigning.getByText('Recorded slot 17:15 local · Plan revision 1',{exact:true})).toBeVisible();
    await assigning.getByLabel('Held pickup ticket').selectOption(staffDrawer+':'+staffOrderB);
    await assigning.getByRole('combobox',{name:'Pickup slot',exact:true}).selectOption('17:15');
    await assigning.getByRole('button',{name:'Assign pickup slot',exact:true}).click();
    await expect(assigning.getByRole('alert')).toContainText('This slot is at its planned limit');
    await assigning.getByLabel('Held pickup ticket').selectOption(staffDrawer+':'+staffOrderA);
    if(process.env.OPERATOROS_FOOD_STOP_STOCK_CAP_ENABLED==='1'){
      const cap=randomUUID();
      await write(stationPath+'/availability/fixture-tea',{expectedMenuId:staffMenu,revision:0,soldOut:false,countedUnits:1,commandId:randomUUID()});
      await write(planPath+'/stock-plans/'+cap,{menuId:staffMenu,itemId:'fixture-tea',planRevision:1,countRevision:1,quantity:1,internalOnly:true});
      await write(planPath+'/stock-claims/'+staffDrawer+'/'+staffOrderA+'/'+randomUUID(),{action:'claim',capId:cap,orderVersion:1,allocationRevision:1});
      await assigning.getByRole('button',{name:'Refresh held pickup tickets'}).click();
      await expect(assigning.getByRole('status').filter({hasText:'Release this ticket’s private stock claim'})).toBeVisible();
      await expect(assigning.getByRole('button',{name:'Release pickup slot',exact:true})).toHaveCount(0);
      await expect(assigning.getByRole('button',{name:'Move pickup slot',exact:true})).toHaveCount(0);
      await heldDesk.getByText('Private stop stock planning',{exact:true}).click();
      const planning=heldDesk.getByRole('region',{name:'Private stop stock planning'});
      await planning.getByRole('button',{name:'Load stop stock planning'}).click();
      await planning.getByRole('button',{name:'Release planning claim',exact:true}).click();
      await expect(planning.getByText('Planning claim released. No physical stock was added.')).toBeVisible();
      await assigning.getByRole('button',{name:'Refresh held pickup tickets'}).click();
    }
    await assigning.getByRole('button',{name:'Release pickup slot',exact:true}).click();
    await expect(assigning.getByText('Internal slot released.',{exact:true})).toBeVisible();
    await assigning.getByLabel('Held pickup ticket').selectOption(staffDrawer+':'+staffOrderB);
    await assigning.getByRole('combobox',{name:'Pickup slot',exact:true}).selectOption('17:15');
    await assigning.getByRole('button',{name:'Assign pickup slot',exact:true}).click();
    await expect(assigning.getByText('Recorded slot 17:15 local · Plan revision 1',{exact:true})).toBeVisible();
    await expect(assigning.getByText('Private test note')).toHaveCount(0);
    // A stale second action must roll back the first release, even with a
    // full slot. Then release B and assign A in one exact native transaction.
    const batchPath=planPath+'/allocation-batches/'+randomUUID();
    const rejected=await page.evaluate(async({tenant,path,drawer,a,b,ids})=>{
      const response=await fetch(path,{method:'PUT',credentials:'same-origin',headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},body:JSON.stringify({reviewed:true,entries:[
        {drawerId:drawer,orderId:b,operationId:ids[0],input:{action:'release',orderVersion:1,revision:1}},
        {drawerId:drawer,orderId:a,operationId:ids[1],input:{action:'allocate',orderVersion:2,revision:2,planRevision:1,slotStart:'17:15'}}]})});
      return response.status;
    },{tenant,path:batchPath,drawer:staffDrawer,a:staffOrderA,b:staffOrderB,ids:[randomUUID(),randomUUID()]});
    expect(rejected).toBe(409);
    await assigning.getByRole('button',{name:'Refresh held pickup tickets'}).click();
    await expect(assigning.getByText('Recorded slot 17:15 local · Plan revision 1',{exact:true})).toBeVisible();
    await assigning.getByText('Batch pickup slot changes',{exact:true}).click();
    const batch=assigning.getByRole('region',{name:'Batch pickup slot changes'});
    await batch.getByRole('combobox',{name:'Batch action for ticket '+staffOrderB.slice(-6).toUpperCase()}).selectOption('release');
    await batch.getByRole('combobox',{name:'Batch action for ticket '+staffOrderA.slice(-6).toUpperCase()}).selectOption('allocate:17:15');
    await batch.getByLabel('I reviewed every selected ticket and slot change.').check();
    const submitted=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/allocation-batches/'));
    await batch.getByRole('button',{name:'Record reviewed pickup slot batch'}).click();
    const committed=await submitted;expect(committed.status()).toBe(201);const wire=await committed.json();
    expect(wire.results.map((r:{orderId:string;value:{action:string;revision:number}})=>({orderId:r.orderId,action:r.value.action,revision:r.value.revision}))).toEqual([
      {orderId:staffOrderB,action:'release',revision:2},{orderId:staffOrderA,action:'allocate',revision:3}]);
    await expect(batch).toContainText('Original pickup batch recorded: 2 internal slots');
    const replay=await page.evaluate(async({tenant,url,body})=>{const r=await fetch(url,{method:'PUT',credentials:'same-origin',headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},body:JSON.stringify(body)});return {status:r.status,wire:await r.json()};},
      {tenant,url:committed.url(),body:committed.request().postDataJSON()});
    expect(replay).toEqual({status:200,wire});
    await assigning.getByLabel('Held pickup ticket').selectOption(staffDrawer+':'+staffOrderA);
    await expect(assigning.getByText('Recorded slot 17:15 local · Plan revision 1',{exact:true})).toBeVisible();
    // Cancel the exact reserved unpaid A ticket with an explicit capacity release.
    await assigning.getByText('Cancel reserved unpaid pickup',{exact:true}).click();
    const cancellation=assigning.getByRole('region',{name:'Cancel reserved unpaid pickup'});
    await cancellation.getByLabel('Pickup cancellation reason').fill('Customer changed their plan');
    await cancellation.getByLabel(/I verified this unpaid pickup should be cancelled/).check();
    const cancelResponse=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/cancel-reservation/'));
    await cancellation.getByRole('button',{name:'Cancel pickup and release reservation'}).click();
    const cancelled=await cancelResponse;expect(cancelled.status()).toBe(201);const cancelledWire=await cancelled.json();
    expect(cancelledWire).toMatchObject({orderId:staffOrderA,allocation:{action:'release',revision:4},voidReceipt:{orderId:staffOrderA,version:2}});
    await expect(cancellation).toContainText('Original unpaid ticket cancelled and its reserved pickup window released.');
    const cancelReplay=await page.evaluate(async({tenant,url,body})=>{const r=await fetch(url,{method:'PUT',credentials:'same-origin',headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},body:JSON.stringify(body)});return {status:r.status,wire:await r.json()};},
      {tenant,url:cancelled.url(),body:cancelled.request().postDataJSON()});
    expect(cancelReplay).toEqual({status:200,wire:cancelledWire});
    // A second exact held order can now occupy the newly released window.
    await assigning.getByLabel('Held pickup ticket').selectOption(staffDrawer+':'+staffOrderB);
    await assigning.getByRole('combobox',{name:'Pickup slot',exact:true}).selectOption('17:15');
    await assigning.getByRole('button',{name:'Assign pickup slot',exact:true}).click();
    await expect(assigning.getByText(/Recorded slot 17:15 local/)).toBeVisible();
    // Actual registered held tickets can be scheduled across the observed free windows.
    const staffOrderC=randomUUID(),staffOrderD=randomUUID();
    for(const held of [staffOrderC,staffOrderD])await write(orderBase+held,{expectedMenuId:staffMenu,channel:'pickup',note:'',tipCents:0,lines:[{itemId:'fixture-tea',variantId:'standard',quantity:1,modifierIds:[]}]});
    await assigning.getByRole('button',{name:'Refresh held pickup tickets'}).click();
    const planner=batch.getByRole('region',{name:'Plan selected unassigned pickup tickets'});
    const refC=staffOrderC.slice(-6).toUpperCase(),refD=staffOrderD.slice(-6).toUpperCase();
    await planner.getByLabel('Select unassigned pickup '+refD,{exact:true}).check();
    await planner.getByLabel('Select unassigned pickup '+refC,{exact:true}).check();
    await planner.getByRole('button',{name:'Draft earliest available pickup windows'}).click();
    await expect(batch.getByRole('combobox',{name:'Batch action for ticket '+refD})).toHaveValue('allocate:17:30');
    await expect(batch.getByRole('combobox',{name:'Batch action for ticket '+refC})).toHaveValue('allocate:17:45');
    await expect(batch.getByRole('button',{name:'Record reviewed pickup slot batch'})).toBeDisabled();
    await batch.getByLabel('I reviewed every selected ticket and slot change.').check();
    const proposedWrite=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/allocation-batches/'));
    await batch.getByRole('button',{name:'Record reviewed pickup slot batch'}).click();
    const proposedResult=await proposedWrite;expect(proposedResult.status()).toBe(201);
    expect((await proposedResult.json()).results.map((r:{orderId:string;value:{localStart:string;action:string}})=>({id:r.orderId,slot:r.value.localStart,action:r.value.action}))).toEqual([
      {id:staffOrderD,slot:'17:30',action:'allocate'},{id:staffOrderC,slot:'17:45',action:'allocate'}]);
    await expect(batch).toContainText('Original pickup batch recorded: 2 internal slots');
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  } finally {
    try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}
    finally{await pg.end();}
  }
});
