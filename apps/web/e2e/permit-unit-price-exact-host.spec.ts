import {expect,test,type Page} from '@playwright/test';
import {randomInt,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';
const {Client}=createRequire(import.meta.url)('pg') as {Client:new(options:{connectionString:string})=>{
  connect():Promise<void>;end():Promise<void>;
  query<T=unknown>(sql:string,parameters:unknown[]):Promise<{rows:T[];rowCount:number|null}>;
}};

const slug='permit-warranty';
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
test('Permit exact-host prices an editable draft from a frozen unit-price template',async({page,context,request})=>{
  test.setTimeout(65_000);
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const allowed=new Set([rootUrl,app,auth]);
  // Only network containment: allowed requests and responses are not mocked.
  await context.route('**/*',route=>allowed.has(new URL(route.request().url()).origin)?route.continue():route.abort());
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  const suffix=randomUUID().slice(0,12);
  const email='permit-pricing-'+suffix+'@example.test';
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

    const date=new Date(Date.now()+14*86_400_000).toISOString().slice(0,10);
    const job=(await json<{id:string}>(page,tenant,operations,'POST',{kind:'project',title:'Unit-price synthetic job',
      data:{site:'Synthetic north worksite',owner:'Synthetic client',targetDate:date}})).data;
    const estimate=(await json<{id:string,version:number}>(page,tenant,operations,'POST',{kind:'job_estimate',title:'Reviewed synthetic estimate',
      data:{projectId:job.id,scope:'Keep this internal scope',laborCents:'100',materialCents:'200',allowanceCents:'300',
        validThrough:date,presentedOn:'',decidedOn:'',decisionBy:'',approvalRef:''}})).data;
    const library='/api/modules/'+slug+'/unit-price-templates';
    const lines=[{label:'Prep',unit:'hour',category:'labor',unitPriceCents:101},
      {label:'Fixture',unit:'piece',category:'material',unitPriceCents:2505}];
    const created=(await json<{template:{templateId:string}}>(page,tenant,library,'POST',
      {requestId:randomUUID(),title:'Synthetic rough-in prices',lines})).data.template;
    await json(page,tenant,library+'/'+created.templateId+'/versions','POST',{requestId:randomUUID(),expectedVersion:1,
      title:'Synthetic revised prices',lines:[{...lines[0],unitPriceCents:700},lines[1]]});
    await page.goto(app+workspace);
    await page.getByRole('button',{name:'Job estimates',exact:true}).click();
    const estimateCard=page.locator('article').filter({has:page.getByRole('heading',{name:'Reviewed synthetic estimate · Draft',exact:true})});
    await estimateCard.getByRole('button',{name:'Unit-price templates',exact:true}).click();
    const desk=estimateCard.getByRole('region',{name:'Reusable unit-price templates'});
    const saved=desk.getByLabel('Saved template');
    await expect(saved.getByRole('option',{name:'Synthetic revised prices',exact:true})).toBeAttached();
    await saved.selectOption({value:created.templateId});
    await desk.getByLabel('Exact template version').selectOption('1');
    await expect(desk.getByText('$1.01 per hour · labor',{exact:false})).toBeVisible();
    await desk.getByLabel('Quantity for Prep',{exact:true}).fill('0.500');
    await desk.getByLabel('Quantity for Fixture',{exact:true}).fill('1.250');
    await expect(desk.getByText('Draft price preview: $31.82',{exact:true})).toBeVisible();
    const submit=desk.getByRole('button',{name:'Apply selected prices to draft',exact:true});
    await expect(submit).toBeDisabled();
    await desk.getByRole('checkbox',{name:/Replace these three draft pricing categories/}).check();
    await submit.click();
    const snapshotPath='/api/modules/'+slug+'/projects/'+job.id+'/estimates/'+estimate.id+'/unit-price-snapshots';
    await expect.poll(async()=>(await json<{snapshots:{packet:object}[]}>(page,tenant,snapshotPath)).data.snapshots.map(s=>s.packet))
      .toEqual([expect.objectContaining({amount:3182,templateVersion:1,totals:{labor:51,material:3131,allowance:0}})]);
    const records=await json<{records:{id:string,status:string,version:number,data:Record<string,unknown>}[]}>(page,tenant,operations);
    expect(records.data.records.find(row=>row.id===estimate.id)).toMatchObject({version:estimate.version+1,status:'draft',
      data:{scope:'Keep this internal scope',laborCents:'51',materialCents:'3131',allowanceCents:'0',approvalRef:''}});
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  } finally {
    try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}
    finally{await pg.end();}
  }
});
