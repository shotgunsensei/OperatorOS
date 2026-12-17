import {expect,test,type Page} from '@playwright/test';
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

async function json<T>(page:Page,tenant:string,path:string,method:'GET'|'POST'='GET',body?:object) {
  const result=await page.evaluate(async({tenant,path,method,body})=>{
    const response=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
      headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
    return {status:response.status,text:await response.text(),cache:response.headers.get('cache-control')};
  },{tenant,path,method,body});
  expect(result.status,result.text).toBe(method==='POST'?201:200);
  return {data:JSON.parse(result.text) as T,cache:result.cache};
}
test('HOA exact-host manager saves planning amounts but cannot approve their own draft',async({page,context,request})=>{
  test.setTimeout(65_000);
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const allowed=new Set([rootUrl,app,auth]);
  // Only network containment: allowed requests and responses are not mocked.
  await context.route('**/*',route=>allowed.has(new URL(route.request().url()).origin)?route.continue():route.abort());
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  const suffix=randomUUID().slice(0,12);
  const email='hoa-budget-test-'+suffix+'@example.test';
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

    const budget='/api/modules/'+slug+'/governance-budget';
    expect((await json<{enabled:boolean}>(page,tenant,budget+'/access')).data).toEqual({enabled:true});
    await page.goto(app+workspace);
    await page.getByRole('button',{name:'Governance budget plan',exact:true}).click();
    const desk=page.getByRole('region',{name:'Internal HOA governance budget plan'});
    await desk.getByRole('button',{name:'Draft a governance plan',exact:true}).click();
    await desk.getByLabel('Plan title',{exact:true}).fill('Synthetic fixed governance plan');
    await desk.getByLabel('Plan start date',{exact:true}).fill('2027-01-01');
    await desk.getByLabel('Plan end date',{exact:true}).fill('2027-12-31');
    const operating=desk.getByRole('group',{name:'Planning line 1',exact:true});
    await operating.getByRole('combobox',{name:'Planned direction'}).selectOption('planned_inflow');
    await operating.getByLabel('Category',{exact:true}).fill('Annual planning');
    await operating.getByLabel('Planned amount (USD)',{exact:true}).fill('1200.01');
    const reserve=desk.getByRole('group',{name:'Planning line 2',exact:true});
    await reserve.getByLabel('Category',{exact:true}).fill('Gate refurbishment');
    await reserve.getByLabel('Planned amount (USD)',{exact:true}).fill('90.02');
    await desk.getByRole('checkbox',{name:/These are plan assumptions only/}).check();
    await desk.getByRole('button',{name:'Save frozen plan revision',exact:true}).click();
    await expect(desk.getByRole('region',{name:'Operating plan',exact:true})).toContainText('Planned inflows: $1200.01');
    await expect(desk.getByRole('region',{name:'Reserve plan',exact:true})).toContainText('Planned uses: $90.02');
    await expect(desk.getByText('Another eligible manager must review this frozen revision.')).toBeVisible();
    await expect(desk.getByRole('button',{name:'Approve exact planning revision',exact:true})).toHaveCount(0);
    const plans=await json<{plans:{id:string,title:string}[]}>(page,tenant,budget);
    expect(plans.data.plans).toEqual([expect.objectContaining({title:'Synthetic fixed governance plan'})]);
    const revision=await json<{current:{approvedAt:null,digest:string,planned:object},canApprove:boolean}>(page,tenant,budget+'/'+plans.data.plans[0].id);
    expect(revision.data).toMatchObject({canApprove:false,current:{approvedAt:null,planned:{
      operating:{plannedInflowCents:120001,plannedUseCents:0},reserve:{plannedInflowCents:0,plannedUseCents:9002}}}});
    expect(revision.data.current).not.toHaveProperty('actual');
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  } finally {
    try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}
    finally{await pg.end();}
  }
});
