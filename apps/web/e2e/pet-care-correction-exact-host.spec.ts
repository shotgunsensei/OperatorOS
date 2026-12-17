import {expect,test,type BrowserContext,type Page} from '@playwright/test';
import {randomInt,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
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

test('Pet exact-host assigned worker completes care and independent manager corrects it without changing the shared report',async({browser,request})=>{
  test.setTimeout(135_000);
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const browserOptions={ignoreHTTPSErrors:true,serviceWorkers:'block' as const,viewport:{width:390,height:844},acceptDownloads:true};
  const allowed=new Set([rootUrl,app,auth]);
  const managerEmail='pet-correct-manager-'+randomUUID()+'@example.test';
  const assignedEmail='pet-correct-assigned-'+randomUUID()+'@example.test';
  const unrelatedEmail='pet-correct-unassigned-'+randomUUID()+'@example.test';
  const password='Isolated-Pet-Correction-958!'+randomUUID(),workerName='Synthetic qualified completing worker';
  const visitTitle='Synthetic care correction appointment',privateFollowUp='Internal synthetic marker never copied '+randomUUID();
  const privateLocation='Private synthetic agenda location',ownerSummary='Practiced calmly with the trainer.';
  const pg=new Client({connectionString:database.url});
  let promoted:string|undefined,connected=false;
  type State=Awaited<ReturnType<BrowserContext['storageState']>>;
  let live:BrowserContext|null=null;
  const pageErrors:string[]=[];
  async function openActor(state?:State){
    if(live)throw new Error('Close the prior actor context before opening another');
    live=await browser.newContext({...browserOptions,...(state?{storageState:state}:{})});
    await live.route('**/*',route=>allowed.has(new URL(route.request().url()).origin)?route.continue():route.abort());
    const page=await live.newPage();
    page.on('pageerror',error=>pageErrors.push(error.message));
    return page;
  }
  async function actorState(){
    if(!live)throw new Error('No signed actor context to preserve');
    // In memory only; these cookies/local storage come from the actual PKCE login.
    return live.storageState();
  }
  async function closeActor(){
    const actor=live;live=null;
    if(actor)await actor.close();
  }
  async function checkPhoneWidth(target:Page){
    await expect.poll(()=>target.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  }
  try{
    for(const [email,name] of [[managerEmail,'Synthetic independent care manager'],[assignedEmail,workerName],[unrelatedEmail,'Synthetic unrelated Pet worker']]){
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

    const managerSetup=await openActor();
    await login(managerSetup,rootUrl,managerEmail,password);
    const create=async(kind:string,title:string,data:object)=>{
      const row=await sameOrigin(managerSetup,tenant,operations,'POST',{kind,title,data});
      expect(row.status,JSON.stringify(row.body)).toBe(201);return row.body as Row;
    };
    const date=(offset:number)=>new Date(Date.now()+offset*86_400_000).toISOString().slice(0,10);
    const serviceDate=date(7);
    const household=await create('household','Synthetic care household',{handoff:'Private synthetic intake'});
    const pet=await create('pet_profile','Synthetic Moss',{householdId:household.id,species:'Dog',handling:'Private synthetic handling'});
    const qualification=await create('worker_qualification',workerName,{workerId:worker.id,effectiveFrom:date(-1),validThrough:date(20)});
    const booked=await create('service_booking',visitTitle,{petId:pet.id,date:serviceDate,startTime:'09:00',duration:45,
      staff:workerName,location:privateLocation,instruction:'Private synthetic appointment instructions',followUp:'',workerQualificationId:qualification.id});

    const privateEligibilityNote='Synthetic eligibility review never shared '+randomUUID();
    await create('eligibility_review','Synthetic post-booking hold',{petId:pet.id,effectiveFrom:date(6),
      decision:'hold',validThrough:null,reviewNote:privateEligibilityNote});

    const managerState=await actorState();
    await closeActor();
    let writer=await openActor();
    await login(writer,rootUrl,assignedEmail,password);
    await writer.goto(app+workspace);
    await expect(writer).toHaveURL(app+workspace);
    expect(await writer.evaluate(()=>isSecureContext)).toBe(true);
    async function openVisit(p:Page,recorded=false){
      const agenda=p.getByRole('region',{name:'Visit agenda'});
      await agenda.getByLabel('Agenda date',{exact:true}).fill(serviceDate);
      if(recorded)await agenda.getByRole('button',{name:'Include completed and cancelled',exact:true}).click();
      return agenda.getByRole('article',{name:visitTitle,exact:true});
    }
    let workerVisit=await openVisit(writer);
    const writes:{method:string;path:string}[]=[];
    function watchWrites(p:Page){
      p.on('request',req=>{
        const url=new URL(req.url());
        if(url.pathname.startsWith(operations)&&req.method()!=='GET'){
          expect(url.origin).toBe(app);writes.push({method:req.method(),path:url.pathname});
        }
      });
    }
    watchWrites(writer);
    const visitPath=operations+'/'+booked.id;
    const nextVisitWrite=()=>writer.waitForResponse(res=>new URL(res.url()).pathname===visitPath&&res.request().method()==='PATCH');
    const [blocked]=await Promise.all([nextVisitWrite(),workerVisit.getByRole('button',{name:'Check in',exact:true}).click()]);
    expect(blocked.status()).toBe(409);
    expect(JSON.stringify(await blocked.json())).toContain('not cleared for the selected visit date');
    const [untouched]= (await pg.query<Row>(`SELECT id,status,version,data FROM module_workflow_items
      WHERE tenant_id=$1 AND module_slug=$2 AND id=$3`,[tenant,slug,booked.id])).rows;
    expect(untouched).toMatchObject({status:'booked',version:booked.version});
    expect(untouched.data.actualArrivalWorkerId).toBeFalsy();
    await expect(writer.getByRole('button',{name:'Download owner report',exact:true})).toHaveCount(0);

    const beforeClearWorkerState=await actorState();
    await closeActor();
    const clearingManager=await openActor(managerState);
    await clearingManager.goto(app+workspace);
    const clearance=await sameOrigin(clearingManager,tenant,operations,'POST',{kind:'eligibility_review',
      title:'Synthetic current dated clearance',data:{petId:pet.id,effectiveFrom:serviceDate,decision:'cleared',
        validThrough:serviceDate,reviewNote:privateEligibilityNote}});
    expect(clearance.status,JSON.stringify(clearance.body)).toBe(201);
    await closeActor();
    writer=await openActor(beforeClearWorkerState);
    await writer.goto(app+workspace);
    workerVisit=await openVisit(writer);
    watchWrites(writer);
    const [checkedIn]=await Promise.all([nextVisitWrite(),workerVisit.getByRole('button',{name:'Check in',exact:true}).click()]);
    expect(checkedIn.status()).toBe(200);
    const arrived=await checkedIn.json() as Row;
    expect(arrived.data.actualArrivalWorkerId).toBe(worker.id);
    await workerVisit.getByRole('button',{name:'Record completion',exact:true}).click();
    const completion=workerVisit.getByRole('form',{name:'Complete visit',exact:true});
    await completion.getByLabel('Follow-up for staff',{exact:true}).fill(privateFollowUp);
    await completion.getByLabel('Add an owner-facing visit report').check();
    await completion.getByLabel('Record the care I provided on this visit').check();
    await completion.getByLabel('Water',{exact:true}).selectOption('offered');
    await completion.getByLabel('Planned activity',{exact:true}).selectOption('completed');
    await completion.getByLabel('End-of-visit observation',{exact:true}).selectOption('settled');
    await completion.getByLabel('Include these observations and the timestamp in the owner report').check();
    await completion.getByRole('combobox',{name:'Visit outcome',exact:true}).selectOption('as_planned');
    await completion.getByRole('textbox',{name:'Summary to share with owner',exact:true}).fill(ownerSummary);
    const [finished]=await Promise.all([nextVisitWrite(),completion.getByRole('button',{name:'Complete visit',exact:true}).click()]);
    expect(finished.status()).toBe(200);
    const completed=await finished.json() as Row;
    expect(completed.version).toBe(booked.version+2);
    expect(completed.data).toMatchObject({actualCompletionWorkerId:worker.id,careRecordedBy:worker.id,shareCareChecklist:true,careActivity:'completed'});
    const snapshot=async()=>(await pg.query<Row>(`SELECT id,status,version,data FROM module_workflow_items
      WHERE tenant_id=$1 AND module_slug=$2 AND id=$3`,[tenant,slug,booked.id])).rows[0];
    const original=await snapshot();
    expect(original.data).toMatchObject({ownerSummary,followUp:privateFollowUp,careActivity:'completed'});

    const correctionPath=operations+'/completed-care-handoff/correction';
    const exact={visitId:completed.id,expectedVersion:completed.version};
    const query=correctionPath+'?'+new URLSearchParams({visitId:completed.id,expectedVersion:String(completed.version)});
    await checkPhoneWidth(writer);
    const workerState=await actorState();
    await closeActor();
    const outsider=await openActor();
    await login(outsider,rootUrl,unrelatedEmail,password);
    const unassignedOps=await sameOrigin(outsider,tenant,operations);
    expect(unassignedOps.status).toBe(200);
    expect(unassignedOps.body.capabilities.manager).toBe(false);
    expect(unassignedOps.body.records.some((row:Row)=>row.id===booked.id)).toBe(false);
    const denied=await sameOrigin(outsider,tenant,query);
    expect(denied.status).toBe(404);
    expect(denied.cache).toContain('no-store');
    expect(Object.keys(denied.body)).toEqual(['error']);
    await closeActor();
    async function report(p:Page){
      await p.goto(app+workspace);
      const history=p.getByText('Owner visit reports',{exact:true});
      await history.click();
      const report=p.getByRole('article',{name:'Visit report from '+serviceDate,exact:true});
      const [download]=await Promise.all([p.waitForEvent('download'),report.getByRole('button',{name:'Download owner report',exact:true}).click()]);
      expect(download.suggestedFilename()).toBe('pet-visit-'+serviceDate+'.txt');
      const path=await download.path();expect(path).not.toBeNull();
      return readFile(path!);
    }
    const managerBefore=await openActor(managerState);
    const originalReport=await report(managerBefore);
    await closeActor();
    expect(originalReport.toString()).toContain(ownerSummary);
    expect(originalReport.toString()).toContain('Planned activity: Completed');
    expect(originalReport.toString()).not.toContain(privateFollowUp);
    expect(originalReport.toString()).not.toContain(privateLocation);
    expect(originalReport.toString()).not.toContain(privateEligibilityNote);
    expect(originalReport.toString()).not.toContain(worker.id);

    writer=await openActor(workerState);
    await writer.goto(app+workspace);
    await expect(writer).toHaveURL(app+workspace);
    watchWrites(writer);
    const workerCard=(await openVisit(writer,true)).getByRole('region',{name:'Internal completed checklist correction',exact:true});
    await workerCard.getByRole('button',{name:'Check checklist correction',exact:true}).click();
    const proposalForm=workerCard.getByRole('form',{name:'Propose exact checklist correction',exact:true});
    await proposalForm.getByRole('combobox',{name:/^Checklist field/}).selectOption('activity');
    await proposalForm.getByRole('combobox',{name:/^Corrected choice/}).selectOption('adapted');
    await proposalForm.getByRole('checkbox').check();
    const [proposed]=await Promise.all([writer.waitForResponse(res=>new URL(res.url()).pathname===correctionPath&&res.request().method()==='POST'),
      proposalForm.getByRole('button',{name:'Submit internal correction',exact:true}).click()]);
    expect(proposed.status()).toBe(201);
    expect(proposed.headers()['cache-control']).toContain('no-store');
    const first=await proposed.json();
    expect(first.proposal).toMatchObject({field:'activity',original:'completed',corrected:'adapted'});
    expect(JSON.stringify(first)).not.toContain(privateFollowUp);
    await expect(workerCard.getByRole('status')).toHaveText('Worker correction awaiting independent manager review');
    await expect(workerCard.getByRole('button',{name:'Approve internal correction'})).toHaveCount(0);
    const duplicateProposal=await sameOrigin(writer,tenant,correctionPath,'POST',{...exact,action:'propose',field:'activity',value:'adapted',verified:true});
    expect(duplicateProposal.status).toBe(200);
    expect(duplicateProposal.body.proposal.id).toBe(first.proposal.id);
    const self=await sameOrigin(writer,tenant,correctionPath,'POST',{...exact,action:'decide',outcome:'approved',proposalId:first.proposal.id});
    expect(self.status).toBe(404);
    expect(await snapshot()).toEqual(original);
    const oldPending=await pg.query<{item_type:string;created_by_user_id:string;data:Record<string,unknown>}>(`SELECT item_type,created_by_user_id,data
      FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2
      AND item_type in ('industry_v1:private_care_correction','industry_v1:private_care_correction_decision')
      AND data->>'visitId'=$3`,[tenant,slug,booked.id]);
    expect(oldPending.rows).toHaveLength(1);
    expect(oldPending.rows[0].created_by_user_id).toBe(worker.id);

    await checkPhoneWidth(writer);
    await closeActor();
    const page=await openActor(managerState);
    await page.goto(app+workspace);
    await expect(page).toHaveURL(app+workspace);
    watchWrites(page);
    const managerCard=(await openVisit(page,true)).getByRole('region',{name:'Internal completed checklist correction',exact:true});
    await managerCard.getByRole('button',{name:'Check checklist correction',exact:true}).click();
    await expect(managerCard.getByText('Planned activity: Completed → Adapted',{exact:true})).toBeVisible();
    await expect(managerCard).not.toContainText(privateFollowUp);
    const [approved]=await Promise.all([page.waitForResponse(res=>new URL(res.url()).pathname===correctionPath&&res.request().method()==='POST'),
      managerCard.getByRole('button',{name:'Approve internal correction',exact:true}).click()]);
    expect(approved.status()).toBe(201);
    expect(JSON.stringify(await approved.json())).not.toContain(privateFollowUp);
    await expect(managerCard.getByRole('status')).toHaveText('Internal correction approved');
    const download=page.waitForEvent('download');
    await managerCard.getByRole('button',{name:'Download owner checklist addendum',exact:true}).click();
    const localAddendum=await (await download).path();
    if(!localAddendum)throw new Error('Owner addendum download missing');
    const addendum=await readFile(localAddendum,'utf8');
    expect(addendum).toContain('Planned activity: Completed → Adapted');
    expect(addendum).toContain('Keep the original visit report with it.');
    expect(addendum).not.toContain(privateFollowUp);
    expect(addendum).not.toContain(workerName);
    expect(addendum).not.toContain(tenant);

    const replay=await sameOrigin(page,tenant,correctionPath,'POST',{...exact,action:'decide',outcome:'approved',proposalId:first.proposal.id});
    expect(replay.status).toBe(200);
    expect(replay.body.state).toBe('approved');
    const verified=await pg.query<{item_type:string;created_by_user_id:string;data:Record<string,unknown>}>(`SELECT item_type,created_by_user_id,data
      FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2
      AND item_type in ('industry_v1:private_care_correction','industry_v1:private_care_correction_decision')
      AND data->>'visitId'=$3 ORDER BY item_type`,[tenant,slug,booked.id]);
    expect(verified.rows).toHaveLength(2);
    expect(verified.rows[0]).toEqual(oldPending.rows[0]);
    expect(verified.rows[1].created_by_user_id).toBe(manager.id);
    expect(verified.rows[1].data.proposalId).toBe(first.proposal.id);
    expect(JSON.stringify(verified.rows)).not.toContain(privateFollowUp);
    expect(await snapshot()).toEqual(original);
    expect((await report(page)).equals(originalReport)).toBe(true);
    expect(writes.filter(item=>item.path===visitPath)).toEqual(Array.from({length:3},()=>({method:'PATCH',path:visitPath})));
    expect(writes.every(item=>item.path===visitPath||item.path===correctionPath)).toBe(true);
    expect(pageErrors).toEqual([]);
    await checkPhoneWidth(page);
  }finally{
    try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}
    finally{try{if(connected)await pg.end();}finally{await closeActor();}}
  }
});
