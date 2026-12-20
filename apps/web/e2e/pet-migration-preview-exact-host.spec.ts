import {expect,test,type Page} from '@playwright/test';
import {randomInt,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';
const {Client}=createRequire(import.meta.url)('pg') as {Client:new(options:{connectionString:string})=>{
  connect():Promise<void>;end():Promise<void>;
  query<T=unknown>(sql:string,parameters:unknown[]):Promise<{rows:T[];rowCount:number|null}>;
}};

const slug='pet-service-manager';
const app='https://app.operatoros.net';
const auth='https://auth.operatoros.net';
const workspace='/app/apps/'+slug;
const operations='/api/modules/'+slug+'/industry-operations';
const rawPort=process.env.E2E_PROXY_PORT??'443';
const proxyPort=/^\d{1,5}$/.test(rawPort)?Number(rawPort):0;
if(proxyPort<1||proxyPort>65535)throw new Error('Invalid isolated exact-host TLS proxy port');

// Canonical hostnames resolve only to the guarded local proxy; no production traffic.
test.use({ignoreHTTPSErrors:true,serviceWorkers:'block',acceptDownloads:true,viewport:{width:390,height:844},launchOptions:{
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
test('Pet exact-host manager previews migration without sending or applying records',async({page,context,request})=>{
  test.setTimeout(90_000);
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const allowed=new Set([rootUrl,app,auth]);
  // Only network containment: allowed requests and responses are not mocked.
  await context.route('**/*',route=>allowed.has(new URL(route.request().url()).origin)?route.continue():route.abort());
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  const suffix=randomUUID().slice(0,12);
  const email='pet-migration-'+suffix+'@example.test';
  const password='Disposable-Pet-Migration-105!';
  const register=await request.post(apiUrl+'/v1/auth/register',{maxRedirects:0,headers:{host:'auth.operatoros.net',
    'x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':'10.88.35.'+randomInt(10,230)},
    data:{email,password,name:'Synthetic Pet Manager'}});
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

    const before=await json<{capabilities:{manager:boolean};records:unknown[]}>(page,tenant,operations);
    expect(before.data.capabilities.manager).toBe(true);
    const scopeCount=()=>pg.query<{count:string}>("SELECT count(*)::text AS count FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2",[tenant,slug]);
    const recordedBefore=(await scopeCount()).rows[0].count;
    await page.goto(app+workspace);
    await expect(page).toHaveURL(app+workspace);
    const desk=page.getByLabel('Private Pet migration preview');
    await desk.getByText('Migration dry run',{exact:true}).click();
    const form=desk.getByRole('form',{name:'Preview a local migration file'});
    const outbound:string[]=[];
    const observe=(r:import('@playwright/test').Request)=>{ if(!['GET','HEAD','OPTIONS'].includes(r.method()) || r.url().includes('Pet-secret')) outbound.push(r.method()); };
    page.on('request',observe);
    const csv=[
      'record_type,external_ref,household_reference,pet_reference,display_name,pet_species,open_credits',
      'household,H-A,,,Pet-secret household,,',
      'pet,P-A,H-A,,Pet-secret name,Dog,',
      'open_credit,C-A,,P-A,,,6',
      'open_credit,C-A,,P-A,,,6',
      'pet,P-B,missing,,Other pet,Cat,',
    ].join('\r\n');
    await form.getByLabel('Local CSV file').setInputFiles({name:'synthetic.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});
    await form.getByRole('button',{name:'Validate locally'}).click();
    const preview=desk.getByRole('region',{name:'Migration preview results'});
    await expect(preview.getByText('3 ready to review · 1 exact repeats · 0 blocked · 1 incomplete')).toBeVisible();
    await expect(preview.getByText('1 households · 1 pets · 6 opening credits in consistent rows (not posted)')).toBeVisible();
    await expect(preview.getByText(/Pet-secret/)).toHaveCount(0);
    await preview.getByText('Compare with source totals',{exact:true}).click();
    const controls=preview.getByRole('form',{name:'Compare source control totals'});
    await controls.getByLabel('Households',{exact:true}).fill('1');
    await controls.getByLabel('Pets',{exact:true}).fill('1');
    await controls.getByLabel('Opening credits',{exact:true}).fill('6');
    await controls.getByRole('button',{name:'Compare totals locally'}).click();
    await expect(preview.getByRole('status')).toContainText('Not reconciled. Fix blocked or incomplete rows');
    await expect(preview.getByRole('status')).toContainText('Opening credits: matches');
    await controls.getByLabel('Opening credits',{exact:true}).fill('7');
    await expect(preview.getByText(/Not reconciled/)).toHaveCount(0);
    await controls.getByRole('button',{name:'Compare totals locally'}).click();
    await expect(preview.getByRole('status')).toContainText('Opening credits: 1 below source total');
    const [correctionDownload]=await Promise.all([page.waitForEvent('download'),
      preview.getByRole('button',{name:'Download correction checklist',exact:true}).click()]);
    expect(correctionDownload.suggestedFilename()).toBe('pet-migration-corrections.csv');
    const stream=await correctionDownload.createReadStream();
    expect(stream).not.toBeNull();
    const parts:Buffer[]=[];
    for await(const part of stream!)parts.push(Buffer.isBuffer(part)?part:Buffer.from(part));
    const correction=Buffer.concat(parts).toString('utf8');
    expect(correction).toBe('source_line,review_status,correction\r\n6,incomplete,"No consistent household row with that exact reference."\r\n');
    expect(correction).not.toMatch(/P-B|Pet-secret|C-A|6 opening credits|missing source/);
    await preview.getByLabel('Show migration rows').selectOption('corrections');
    const line=preview.getByLabel('Exact CSV line');
    await line.fill('6');
    await expect(preview.getByText('1 of 5 source rows shown')).toBeVisible();
    await expect(preview.getByText(/Line 6 · P-B · pet/)).toBeVisible();
    await expect(preview.getByText(/Line 5 ·/)).toHaveCount(0);
    await line.fill('3');
    await expect(preview.getByText('No rows match this line and filter.')).toBeVisible();
    await preview.getByLabel('Show migration rows').selectOption('all');
    await expect(preview.getByText(/Line 3 · P-A · pet/)).toBeVisible();
    await expect(controls.getByLabel('Opening credits',{exact:true})).toHaveValue('7');
    await expect(preview.getByRole('status')).toContainText('Opening credits: 1 below source total');
    await line.fill('03');
    await expect(line).toHaveAttribute('aria-invalid','true');
    await expect(preview.getByText('Enter a CSV line number of 2 or higher.')).toBeVisible();
    expect(outbound).toEqual([]);
    page.off('request',observe);
    expect((await scopeCount()).rows[0].count).toBe(recordedBefore);
    const after=await json<{records:unknown[]}>(page,tenant,operations);
    expect(after.data.records).toEqual(before.data.records);
    await page.reload({waitUntil:'domcontentloaded'});
    await desk.getByText('Migration dry run',{exact:true}).click();
    await expect(preview).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}
    finally{await pg.end();}
  }
});
