import {expect,test,type Page} from '@playwright/test';
import {randomInt,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';

const {Client}=createRequire(import.meta.url)('pg') as {Client:new(options:{connectionString:string})=>{
  connect():Promise<void>;end():Promise<void>;
  query<T=unknown>(sql:string,parameters:unknown[]):Promise<{rows:T[];rowCount:number|null}>;
}};

const slug='pet-service-manager', app='https://app.operatoros.net', auth='https://auth.operatoros.net';
const workspace='/app/apps/'+slug, operations='/api/modules/'+slug+'/industry-operations';
const rawPort=process.env.E2E_PROXY_PORT??'443';
const proxyPort=/^\d{1,5}$/.test(rawPort)?Number(rawPort):0;
if(proxyPort<1||proxyPort>65535)throw new Error('Invalid isolated exact-host TLS proxy port');
test.use({ignoreHTTPSErrors:true,serviceWorkers:'block',acceptDownloads:true,trace:'off',video:'off',viewport:{width:390,height:844},launchOptions:{
  executablePath:process.env.OPOS_TEST_CHROMIUM||undefined,
  // The guarded cloud runner has ample /dev/shm but very little /tmp.
  // Do not make Chromium put shared-memory allocations on the scratch disk.
  ignoreDefaultArgs:['--disable-dev-shm-usage'],
  args:['--no-proxy-server','--disable-background-networking','--ignore-certificate-errors',
    '--host-resolver-rules=MAP operatoros.net 127.0.0.1:'+proxyPort+', MAP *.operatoros.net 127.0.0.1:'+proxyPort+', EXCLUDE localhost'],
}});

type Identity={email:string;id:string;tenantId:string};
type Row={id:string;version:number;status:string;data:Record<string,unknown>};
async function sameOrigin(page:Page,tenant:string,path:string,method='GET',payload?:object){
  return page.evaluate(async({tenant,path,method,payload})=>{
    const response=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
      headers:{'X-Tenant-Id':tenant,...(payload?{'Content-Type':'application/json'}:{})},body:payload?JSON.stringify(payload):undefined});
    return {status:response.status,cache:response.headers.get('cache-control'),body:await response.json()};
  },{tenant,path,method,payload});
}
async function login(page:Page,root:string,email:string,password:string){
  await page.goto(root+'/app');
  await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
  expect(new URL(page.url()).searchParams.get('code_challenge_method')).toBe('S256');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(password);
  const [submitted]=await Promise.all([
    page.waitForResponse(response=>response.request().method()==='POST'
      &&response.url()==='https://auth.operatoros.net/api/auth/login',{timeout:15_000}),
    page.getByTestId('button-login').click(),
  ]);
  expect(submitted.status(),submitted.status()===429
    ?'Exact-host login returned 429; this disposable shard exhausted the shared sign-in budget.'
    :'Exact-host sign-in must return HTTP 200 before S256 redirect.').toBe(200);
  await expect(page).toHaveURL(/^https:\/\/app\.operatoros\.net\//);
  await expect.poll(async()=>(await page.context().cookies(app)).some(cookie=>
    cookie.name==='operatoros_session'&&cookie.domain==='app.operatoros.net'&&cookie.secure&&cookie.httpOnly&&cookie.sameSite==='Lax')).toBe(true);
  // The SSO callback can remove its query code before its final redirect.
  // Wait for the actual signed shell before using its same-origin workspace API.
  await expect(page).toHaveURL(app+'/');
  await expect.poll(()=>new URL(page.url()).searchParams.has('code')).toBe(false);
  const nav=page.getByTestId('nav-my-apps');
  if(!(await nav.isVisible()))await page.getByTestId('button-open-sidebar').click();
  await nav.click();
  await expect(page.getByTestId('page-my-apps')).toBeVisible();
  expect(new URL(page.url()).pathname).not.toBe('/sso');
}

test('Pet exact-host manager closes a historical dispatch without overwriting a genuinely changed visit',async({browser,request})=>{
  test.setTimeout(135_000);
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const browserOptions={ignoreHTTPSErrors:true,serviceWorkers:'block' as const,viewport:{width:390,height:844},acceptDownloads:true};
  const allowed=new Set([rootUrl,app,auth]);
  const managerEmail='pet-dispatch-manager-'+randomUUID()+'@example.test';
  const assignedEmail='pet-dispatch-assigned-'+randomUUID()+'@example.test';
  const unrelatedEmail='pet-dispatch-unassigned-'+randomUUID()+'@example.test';
  const password='Isolated-Pet-Dispatch-958!'+randomUUID(),workerName='Synthetic qualified completing worker';
  const spareWorkerName='Synthetic unrelated Pet worker';
  const visitTitle='Synthetic exact dispatch appointment';
  const privateLocation='Synthetic testing location';
  const pg=new Client({connectionString:database.url});
  let promoted:string|undefined,connected=false;
  const context=await browser.newContext(browserOptions);
  try{
    await context.route('**/*',route=>allowed.has(new URL(route.request().url()).origin)?route.continue():route.abort());
    for(const [email,name] of [[managerEmail,'Synthetic independent care manager'],[assignedEmail,workerName],[unrelatedEmail,spareWorkerName]]){
      const response=await request.post(apiUrl+'/v1/auth/register',{maxRedirects:0,headers:{
        host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https',
        'x-forwarded-for':'10.88.88.'+randomInt(10,230)},data:{email,password,name}});
      expect(response.status()).toBe(202);
    }
    await pg.connect();connected=true;
    const users=await pg.query<Identity>('SELECT email,id,current_tenant_id AS "tenantId" FROM users WHERE email=ANY($1)',
      [[managerEmail,assignedEmail,unrelatedEmail]]);
    expect(users.rows).toHaveLength(3);
    const manager=users.rows.find(row=>row.email===managerEmail)!,worker=users.rows.find(row=>row.email===assignedEmail)!;
    const unrelated=users.rows.find(row=>row.email===unrelatedEmail)!,tenant=manager.tenantId;
    const modules=await pg.query<{id:string;status:string}>(`SELECT id,status FROM modules
      WHERE slug=$1 AND base_url=$2 AND archived_at IS NULL AND entitlement_webhook_url IS NULL`,[slug,workspace]);
    expect(modules.rows).toHaveLength(1);
    const module=modules.rows[0];
    if(module.status==='coming_soon'){
      const changed=await pg.query<{id:string}>("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon' RETURNING id",[module.id]);
      promoted=changed.rows[0]?.id;expect(promoted).toBe(module.id);
    }else expect(['beta','live','active']).toContain(module.status);
    await pg.query(`INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members)
      VALUES ($1,$2,'enabled','admin',false)
      ON CONFLICT(tenant_id,module_id) DO UPDATE SET status='enabled',source='admin',allow_all_members=false`,[tenant,module.id]);
    await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'member'),($1,$3,'member')",[tenant,worker.id,unrelated.id]);
    await pg.query('UPDATE users SET current_tenant_id=$1,updated_at=NOW() WHERE id=ANY($2)',[tenant,[worker.id,unrelated.id]]);
    await pg.query(`INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level)
      VALUES($1,$2,$3,'manager'),($1,$4,$3,'user'),($1,$5,$3,'user')`,[tenant,manager.id,module.id,worker.id,unrelated.id]);

    const managerSetup=await context.newPage();
    await login(managerSetup,rootUrl,managerEmail,password);
    const create=async(kind:string,title:string,data:object)=>{
      const row=await sameOrigin(managerSetup,tenant,operations,'POST',{kind,title,data});
      expect(row.status,JSON.stringify(row.body)).toBe(201);return row.body as Row;
    };
    const startedAt=Date.now();
    const date=(offset:number)=>new Date(startedAt+offset*86_400_000).toISOString().slice(0,10);
    const serviceDate=date(7);
    const household=await create('household','Synthetic care household',{handoff:'Private synthetic intake'});
    const pet=await create('pet_profile','Synthetic Moss',{householdId:household.id,species:'Dog',handling:'Private synthetic handling'});
    const qualification=await create('worker_qualification',workerName,{workerId:worker.id,effectiveFrom:date(-1),validThrough:date(20)});
    const visitDetails={petId:pet.id,date:serviceDate,startTime:'09:00',duration:45,staff:workerName,
      location:privateLocation,instruction:'Private synthetic appointment instructions',followUp:'',workerQualificationId:qualification.id};
    const booked=await create('service_booking',visitTitle,visitDetails);
    const backup=await create('worker_qualification',spareWorkerName,{
      workerId:unrelated.id,effectiveFrom:date(-1),validThrough:date(20)});
    const finalWeekTitle='Synthetic agenda final day', afterWeekTitle='Synthetic agenda after cutoff';
    const differentWorkerTitle='Synthetic same-week spare worker';
    await create('service_booking',finalWeekTitle,{...visitDetails,date:date(13)});
    await create('service_booking',afterWeekTitle,{...visitDetails,date:date(14)});
    await create('service_booking',differentWorkerTitle,{...visitDetails,date:date(9),
      staff:spareWorkerName,workerQualificationId:backup.id});
    const incident=await create('visit_dispatch','Synthetic missed-visit dispatch',{
      visitId:booked.id,expectedVisitVersion:booked.version,
      incident:'missed',incidentNote:'Synthetic original incident.'});
    expect(incident).toMatchObject({status:'open',data:{visitId:booked.id,
      originalBookingVersion:booked.version,originalQualificationId:qualification.id}});
    const incidentPath=operations+'/'+incident.id,bookingPath=operations+'/'+booked.id;
    const page=managerSetup;
    async function openDispatch(){
      await page.goto(app+workspace);
      await expect(page).toHaveURL(app+workspace);
      const summary=page.getByText('Visit dispatch',{exact:true});
      await summary.click();
      return page.getByRole('article',{name:serviceDate+' dispatch',exact:true});
    }
    const originalCard=await openDispatch();
    await expect(originalCard.getByLabel('Backup worker').locator('option[value="'+backup.id+'"]')).toHaveCount(1);

    // Signed records exercise the calendar boundary in the actual deployed-form UI,
    // using the manager session already needed for dispatch (no extra sign-in).
    const weekSnapshot=async()=>(await pg.query<Row>(`SELECT id,status,version,data FROM module_workflow_items
      WHERE tenant_id=$1 AND module_slug=$2 AND item_type='industry_v1:service_booking' AND deleted_at IS NULL ORDER BY id`,[tenant,slug])).rows;
    const beforeWeek=await weekSnapshot();
    expect(beforeWeek).toHaveLength(4);
    const weekWrites:string[]=[];
    const watchWeek=(request:import('@playwright/test').Request)=>{
      const url=new URL(request.url());
      if(url.origin===app&&url.pathname.startsWith(operations)&&request.method()!=='GET')weekWrites.push(request.method());
    };
    page.on('request',watchWeek);
    const agenda=page.getByRole('region',{name:'Visit agenda'});
    await agenda.getByLabel('Agenda date').fill(serviceDate);
    await agenda.getByLabel('Assigned staff filter').selectOption({label:workerName});
    await agenda.getByRole('button',{name:'Show 7 days',exact:true}).click();
    await expect(agenda.getByRole('article',{name:visitTitle,exact:true})).toBeVisible();
    await expect(agenda.getByRole('article',{name:finalWeekTitle,exact:true})).toBeVisible();
    await expect(agenda.getByRole('article',{name:afterWeekTitle,exact:true})).toHaveCount(0);
    await expect(agenda.getByRole('article',{name:differentWorkerTitle,exact:true})).toHaveCount(0);
    expect(await weekSnapshot()).toEqual(beforeWeek);
    expect(weekWrites).toEqual([]);
    page.off('request',watchWeek);

    // Change the original booking through the normal, authenticated customer API.
    const moved=await sameOrigin(page,tenant,bookingPath,'PATCH',{
      expectedVersion:booked.version,data:{...booked.data,startTime:'11:00'}});
    expect(moved.status,JSON.stringify(moved.body)).toBe(200);
    expect(moved.body).toMatchObject({id:booked.id,status:'booked',version:booked.version+1,
      data:{date:serviceDate,startTime:'11:00',workerQualificationId:qualification.id,staff:workerName}});
    const bookingSnapshot=async()=>(await pg.query<Row>(`SELECT id,status,version,data FROM module_workflow_items
      WHERE tenant_id=$1 AND module_slug=$2 AND id=$3 AND deleted_at IS NULL`,[tenant,slug,booked.id])).rows;
    const beforeClose=await bookingSnapshot();
    expect(beforeClose).toHaveLength(1);
    expect(beforeClose[0]).toMatchObject({id:booked.id,status:'booked',version:booked.version+1,data:{startTime:'11:00'}});

    const writes:string[]=[];
    page.on('request',req=>{
      const url=new URL(req.url());
      if(url.origin===app&&url.pathname.startsWith(operations)&&req.method()!=='GET')writes.push(req.method()+' '+url.pathname);
    });
    const card=await openDispatch();
    await expect(card.getByText('Visit changed since this incident was opened. Review the current appointment before assigning coverage.',
      {exact:true})).toBeVisible();
    const decision=card.getByLabel('Dispatch decision');
    await expect(decision.getByRole('option',{name:'Assign qualified backup',exact:true})).toHaveAttribute('disabled','');
    await expect(card.getByLabel('Backup worker')).toHaveCount(0);
    const submit=card.getByRole('button',{name:'Record dispatch decision',exact:true});
    await expect(submit).toBeDisabled();
    expect(writes).toEqual([]);

    const reason='Scheduled visit was moved separately; retain incident history.';
    await decision.selectOption('closed_no_change');
    await card.getByLabel('Decision reason').fill(reason);
    const [closed]=await Promise.all([
      page.waitForResponse(res=>new URL(res.url()).pathname===incidentPath&&res.request().method()==='PATCH'),
      submit.click()
    ]);
    expect(closed.status(),await closed.text()).toBe(200);
    await expect(card.getByText('Closed without changing visit.',{exact:true})).toBeVisible();
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

    const fresh=await sameOrigin(page,tenant,operations);
    expect(fresh.status).toBe(200);
    expect(fresh.body.capabilities.manager).toBe(true);
    const saved=(fresh.body.records as Row[]).filter(row=>row.id===incident.id);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({status:'closed_no_change',version:incident.version+1,data:{
      incident:'missed',incidentNote:'Synthetic original incident.',visitId:booked.id,
      originalBookingVersion:booked.version,originalQualificationId:qualification.id,resolutionNote:reason}});
    expect(saved[0].data.reassignedBookingVersion).toBeUndefined();
    const freshBooking=(fresh.body.records as Row[]).find(row=>row.id===booked.id);
    expect(freshBooking).toMatchObject(beforeClose[0]);
    expect(await bookingSnapshot()).toEqual(beforeClose);
    expect(writes).toEqual(['PATCH '+incidentPath]);
  }finally{
    try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}
    finally{try{if(connected)await pg.end();}finally{await context.close();}}
  }
});
