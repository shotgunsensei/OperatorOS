import {expect,test} from '@playwright/test';
import {randomInt,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';
const {Client}=createRequire(import.meta.url)('pg') as {Client:new(options:{connectionString:string})=>{
  connect():Promise<void>;end():Promise<void>;
  query<T=unknown>(sql:string,parameters:unknown[]):Promise<{rows:T[];rowCount:number|null}>;
}};

const slug='hoa-property-management';
const app='https://app.operatoros.net';
const auth='https://auth.operatoros.net';
const workspace='/app/apps/'+slug;

const rawPort=process.env.E2E_PROXY_PORT??'443';
const proxyPort=/^\d{1,5}$/.test(rawPort)?Number(rawPort):0;
if(proxyPort<1||proxyPort>65535)throw new Error('Invalid isolated exact-host TLS proxy port');

// Canonical hostnames resolve only to the guarded local proxy; no production traffic.
test.use({ignoreHTTPSErrors:true,serviceWorkers:'block',acceptDownloads:true,actionTimeout:12_000,viewport:{width:390,height:844},launchOptions:{
  executablePath:process.env.OPOS_TEST_CHROMIUM||undefined,
  args:['--no-proxy-server','--disable-background-networking','--ignore-certificate-errors',
    '--host-resolver-rules=MAP operatoros.net 127.0.0.1:'+proxyPort+', MAP *.operatoros.net 127.0.0.1:'+proxyPort+', EXCLUDE localhost'],
}});

test('HOA exact-host manager recovers committed preventive batch after changed schedule',async({page,context,request})=>{
  test.setTimeout(65_000);
  const {database,apiUrl,rootUrl,webUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const allowed=new Set([rootUrl,app,auth]);
  // Only network containment: allowed requests and responses are not mocked.
  await context.route('**/*',route=>allowed.has(new URL(route.request().url()).origin)?route.continue():route.abort());
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  const suffix=randomUUID().slice(0,12);
  const email='hoa-batch-test-'+suffix+'@example.test';
  const password='Disposable-Permit-Readiness-94!';
  const register=await request.post(apiUrl+'/v1/auth/register',{maxRedirects:0,headers:{host:'auth.operatoros.net',
    'x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':'10.88.35.'+randomInt(10,230)},
    data:{email,password,name:'Synthetic HOA Manager'}});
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

    const schedule='/api/modules/'+slug+'/preventive-maintenance';
    const batch='/api/modules/'+slug+'/preventive-work-orders/batches';
    const unitIds=[randomUUID(),randomUUID()];
    const planIds=[randomUUID(),randomUUID()];
    const clock=(await pg.query<{today:string}>("SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today",[])).rows[0].today;
    for(const [i,unitId] of unitIds.entries()){
      await pg.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
        VALUES($1,$2,$3,$4,'industry_v1:unit',$5,'active',$6::jsonb)`,[unitId,tenant,manager.id,slug,'Synthetic building '+i,JSON.stringify({propertyName:'Synthetic property',unitCode:'TEST-'+i})]);
      const status=await page.evaluate(async({schedule,tenant,planId,unitId,clock,i})=>(await fetch(schedule+'/'+planId,{method:'PUT',credentials:'same-origin',headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},body:JSON.stringify({unitId,assetLabel:'Test asset '+i,checkScope:'Actual synthetic inspection record',firstDue:clock,intervalDays:14})})).status,{schedule,tenant,planId:planIds[i],unitId,clock,i});
      expect(status).toBe(201);
    }
    let writes=0,readbacks=0;
    await page.route('**'+batch,async route=>{
      expect(route.request().method()).toBe('PUT');writes++;
      const actual=await route.fetch({url:webUrl+batch,maxRedirects:0,maxRetries:0,headers:{...await route.request().allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});expect(actual.status()).toBe(201);
      await route.abort('failed'); // the local native commit happened, but the browser never receives its response
    });
    await page.route('**'+batch+'/recover',async route=>{readbacks++;expect(route.request().method()).toBe('POST');await route.continue();});
    await page.goto(app+workspace);
    await page.getByRole('button',{name:'Preventive maintenance',exact:true}).click();
    const desk=page.getByRole('region',{name:'Internal preventive work-order batch'});
    for(let i=0;i<2;i++)await desk.getByRole('checkbox',{name:new RegExp('Test asset '+i)}).check();
    await desk.getByRole('button',{name:'Review selected inspections'}).click();
    await desk.getByRole('checkbox',{name:/I reviewed these exact inspections/}).check();
    await desk.getByRole('button',{name:'Create 2 internal work orders'}).click();
    await expect(desk.getByRole('alert')).toContainText('result is unconfirmed');
    const records=()=>pg.query<{work_key:string;source_digest:string}>(`SELECT work_key,source_digest FROM hoa_preventive_work_order_receipts WHERE tenant_id=$1 ORDER BY work_key`,[tenant]);
    const before=await records();expect(before.rows).toHaveLength(2);
    const completed=await page.evaluate(async({schedule,tenant,planId,clock})=>(await fetch(schedule+'/'+planId+'/completions/'+clock,{method:'PUT',credentials:'same-origin',headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},body:JSON.stringify({observation:'Performed actual synthetic inspection.'})})).status,{schedule,tenant,planId:planIds[0],clock});
    expect(completed).toBe(201);
    await page.getByRole('button',{name:'Refresh inspection queue'}).click();
    await expect(desk.getByText('The source selection changed.',{exact:false})).toBeVisible();
    await expect(desk.getByRole('button',{name:'Retry the same work-order batch'})).toHaveCount(0);
    await desk.getByRole('button',{name:'Check exact batch receipt'}).click();
    await expect(desk.getByRole('status')).toContainText('2 original internal work-order receipts recovered. No new orders were created by this check.');
    const recovered=desk.getByRole('region',{name:'Recorded batch work orders'});
    await expect(recovered).toContainText('Test asset 0');await expect(recovered).toContainText('Test asset 1');
    expect((await records()).rows).toEqual(before.rows);
    expect(writes).toBe(1);expect(readbacks).toBe(1);
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await page.setViewportSize({width:1440,height:1000});
    await recovered.getByRole('button',{name:'Open Test asset 1 work order'}).click();
    await expect(page.getByText('Preventive inspection work order',{exact:true}).first()).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}
    finally{await pg.end();}
  }
});
