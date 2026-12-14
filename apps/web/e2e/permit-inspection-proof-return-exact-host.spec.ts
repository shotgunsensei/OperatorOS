import {expect,test,type BrowserContext,type Page,type APIRequestContext,type Browser} from '@playwright/test';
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
test.use({trace:'off',video:'off',ignoreHTTPSErrors:true,serviceWorkers:'block',acceptDownloads:true,viewport:{width:390,height:844},launchOptions:{
  executablePath:process.env.OPOS_TEST_CHROMIUM||undefined,
  args:['--no-proxy-server','--disable-background-networking','--ignore-certificate-errors',
    '--host-resolver-rules=MAP operatoros.net 127.0.0.1:'+proxyPort+', MAP *.operatoros.net 127.0.0.1:'+proxyPort+', EXCLUDE localhost'],
}});


type Native={id:string;version:number;status:string;data:Record<string,string>};
type Actor={id:string;tenant:string;email:string};
const password='Disposable-Permit-Correction-53!';
const sameOrigin=async (page:Page,tenant:string,path:string,method:'GET'|'POST'|'PATCH',body?:object)=>{
  return page.evaluate(async({tenant,path,method,body})=>{
    const response=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
      headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
    return {status:response.status,text:await response.text(),cache:response.headers.get('cache-control')};
  },{tenant,path,method,body});
};
async function send<T>(page:Page,tenant:string,path:string,method:'GET'|'POST'|'PATCH',status:number,body?:object):Promise<T>{
  const r=await sameOrigin(page,tenant,path,method,body);
  expect(r.status,r.text).toBe(status);
  return JSON.parse(r.text) as T;
}
async function register(request:APIRequestContext,apiUrl:string,email:string){
  const forwarded='10.86.53.'+randomInt(20,230);
  const response=await request.post(apiUrl+'/v1/auth/register',{maxRedirects:0,headers:{host:'auth.operatoros.net',
    'x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':forwarded},
    data:{email,password,name:'Synthetic Permit service verifier'}});
  expect(response.status(),await response.text()).toBe(202);
}
async function constrain(context:BrowserContext,root:string,ip:string){
  const allowed=new Set([root,app,auth]);
  await context.route('**/*',route=>{
    const r=route.request(),u=new URL(r.url());
    if(!allowed.has(u.origin))return route.abort();
    if(u.origin===auth&&u.pathname==='/api/auth/login'&&r.method()==='POST'){
      return route.continue({headers:{...r.headers(),'x-forwarded-for':ip}});
    }
    return route.continue();
  });
}
async function login(page:Page,context:BrowserContext,root:string,actor:Actor){
  await page.goto(root+'/app');
  await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
  await page.getByTestId('input-email').fill(actor.email);
  await page.getByTestId('input-password').fill(password);
  const [signed]=await Promise.all([
    page.waitForResponse(r=>r.url()===auth+'/api/auth/login'&&r.request().method()==='POST'),
    page.getByTestId('button-login').click(),
  ]);
  expect(signed.status(),'Exact synthetic sign-in').toBe(200);
  await expect(page).toHaveURL(/^https:\/\/app\.operatoros\.net\//);
  await expect.poll(async()=>(await context.cookies(app)).find(c=>c.name==='operatoros_session'))
    .toMatchObject({domain:'app.operatoros.net',secure:true,httpOnly:true,sameSite:'Lax'});
  // The callback can issue a cookie and remove its code before its final redirect.
  // Wait for the destination and open the genuine signed shell before any API call.
  await expect(page).toHaveURL(app+'/');
  await expect.poll(()=>new URL(page.url()).searchParams.has('code')).toBe(false);
  // The exact app root is canonical here. Verify the real signed actor via
  // the browser's no-cache same-origin read instead of racing the optional UI
  // sidebar; the dedicated launchpad proof owns that interaction.
  await page.waitForLoadState('domcontentloaded');
  const identity=await send<{user:{id:string;email:string}}>(page,actor.tenant,'/api/auth/me','GET',200);
  expect(identity.user).toMatchObject({id:actor.id,email:actor.email});
  const settled=new URL(page.url());
  expect(settled.origin).toBe(app);
  expect(settled.pathname).not.toBe('/sso');
  expect(settled.searchParams.has('code')).toBe(false);
}

test('signed Permit worker replaces returned exact inspection proof while authority history is preserved',async({browser,request},testInfo)=>{
  test.setTimeout(150_000);
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const suffix=randomUUID().slice(0,12);
  const emails=['permit-proof-manager-'+suffix+'@example.test','permit-proof-technician-'+suffix+'@example.test'];
  await register(request,apiUrl,emails[0]);await register(request,apiUrl,emails[1]);
  type StorageState=NonNullable<Parameters<Browser['newContext']>[0]>['storageState'];
  const sessions=new Map<string,StorageState>();
  let active:BrowserContext|undefined,activeActor:string|undefined;
  let page:Page;
  async function openActor(actor:Actor,ip:string,onFirstSignIn?:(p:Page)=>Promise<unknown>){
    if(active&&activeActor===actor.id)return page;
    if(active){
      const previous=active;
      if(activeActor)sessions.set(activeActor,await previous.storageState());
      active=undefined;activeActor=undefined;
      await previous.close();
    }
    const saved=sessions.get(actor.id);
    active=await browser.newContext({ignoreHTTPSErrors:true,serviceWorkers:'block',viewport:{width:390,height:844},storageState:saved});
    activeActor=actor.id;
    await constrain(active,rootUrl,ip);
    page=await active.newPage();
    if(saved){
      await page.goto(app+workspace);
      await expect(page).toHaveURL(app+workspace);
      await expect.poll(async()=>(await active!.cookies(app)).find(c=>c.name==='operatoros_session'))
        .toMatchObject({domain:'app.operatoros.net',secure:true,httpOnly:true,sameSite:'Lax'});
    }else{
      await login(page,active,rootUrl,actor);
      if(onFirstSignIn)await onFirstSignIn(page);
    }
    return page;
  }
  const pg=new Client({connectionString:database.url});
  await pg.connect();
  let promoted:string|undefined;
  try{
    const identities=await pg.query<Actor>('SELECT id,current_tenant_id AS tenant,email FROM users WHERE email=ANY($1)',[emails]);
    expect(identities.rows).toHaveLength(2);
    const manager=identities.rows.find(a=>a.email===emails[0])!,technician=identities.rows.find(a=>a.email===emails[1])!;
    const tenant=manager.tenant;
    const module=await pg.query<{id:string;status:string}>(`SELECT id,status FROM modules
      WHERE slug=$1 AND base_url=$2 AND archived_at IS NULL AND entitlement_webhook_url IS NULL`,[slug,workspace]);
    expect(module.rows).toHaveLength(1);
    const moduleId=module.rows[0].id;
    if(module.rows[0].status==='coming_soon'){
      const p=await pg.query<{id:string}>("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon' RETURNING id",[moduleId]);
      promoted=p.rows[0]?.id;expect(promoted).toBe(moduleId);
    }else expect(['beta','live','active']).toContain(module.rows[0].status);
    await pg.query(`INSERT INTO tenant_modules (tenant_id,module_id,status,source,allow_all_members)
      VALUES ($1,$2,'enabled','admin',false) ON CONFLICT (tenant_id,module_id) DO UPDATE SET status='enabled',source='admin',allow_all_members=false`,[tenant,moduleId]);
    await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES ($1,$2,'member')",[tenant,technician.id]);
    expect((await pg.query(`INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level)
      VALUES ($1,$2,$4,'manager'),($1,$3,$4,'user')`,[tenant,manager.id,technician.id,moduleId])).rowCount).toBe(2);
    const useManager=()=>openActor(manager,'10.83.67.'+(10+testInfo.retry));
    const useTechnician=()=>openActor(technician,'10.83.68.'+(10+testInfo.retry),
      p=>send(p,tenant,'/api/tenants/'+tenant+'/switch','POST',200));
    page=await useManager();


    const day=(offset:number)=>new Date(Date.now()+offset*86_400_000).toISOString().slice(0,10);
    const job=await send<Native>(page,tenant,operations,'POST',201,{kind:'project',title:'Synthetic inspection proof revision job',
      data:{site:'Synthetic worksite',owner:'Synthetic customer',targetDate:day(14)}});
    const permit=await send<Native>(page,tenant,operations,'POST',201,{kind:'permit',title:'Synthetic permit for proof review',
      data:{projectId:job.id,number:'',authority:'Synthetic jurisdiction',nextDate:day(3),note:''}});
    const inspection=await send<Native>(page,tenant,operations,'POST',201,{kind:'inspection',title:'Synthetic bracket inspection',
      data:{permitId:permit.id,date:day(-4),inspector:'',result:''}});
    const failure=await send<Native>(page,tenant,operations,'POST',201,{kind:'inspection_attempt',title:'Synthetic failed bracket inspection',
      data:{inspectionId:inspection.id,occurred:day(-3),inspector:'Synthetic inspector',outcome:'corrections_required',
        findings:'Synthetic bracket needs proper rework',correctionDue:day(3),reference:'SYN-ORIGINAL-FAILURE'}});
    const path='/api/modules/'+slug+'/projects/'+job.id+'/inspection-corrections';
    const readiness='/api/modules/'+slug+'/projects/'+job.id+'/inspections/'+inspection.id+'/internal-readiness';
    const board=async (actorPage:Page)=>{
      if(actorPage.url()!==app+workspace)await actorPage.goto(app+workspace);
      await expect(actorPage.getByRole('heading',{name:'Project Control Desk'})).toBeVisible();
      await actorPage.getByRole('combobox',{name:/^Current project/}).selectOption(job.id);
      return actorPage.getByRole('region',{name:'Assigned inspection corrections'});
    };
    const managerBoard=await board(page);
    await managerBoard.getByLabel('Failed inspection visit').selectOption(failure.id);
    await managerBoard.getByLabel('Accountable team member').selectOption(technician.id);
    await managerBoard.getByLabel('Repair instructions').fill('Check the synthetic bracket and file an exact proof reference.');
    const [assignedRsp]=await Promise.all([
      page.waitForResponse(res=>new URL(res.url()).pathname===path&&res.request().method()==='POST'),
      managerBoard.getByRole('button',{name:'Assign correction',exact:true}).click(),
    ]);
    expect(assignedRsp.status(),await assignedRsp.text()).toBe(201);
    const assigned=(await assignedRsp.json() as {record:Native}).record;
    expect(assigned.data.assigneeId).toBe(technician.id);
    const workPath=path+'/'+assigned.id;
    const visibleInspection=(actorPage:Page)=>actorPage.locator('article').filter({
      has:actorPage.getByRole('heading',{name:'Synthetic bracket inspection',exact:true}),
    });
    async function recordAndSubmit(title:string,reference:string,expectedVersion:number,loseResponse=false){
      const technicianPage=await useTechnician();
      const workerBoard=await board(technicianPage);
      if(expectedVersion===assigned.version){
        await technicianPage.getByRole('button',{name:'Job exceptions',exact:true}).click();
        const exceptions=technicianPage.getByRole('region',{name:'Cross-job exception desk',exact:true});
        const window=exceptions.getByLabel('Deadline window');
        await expect(window).toBeEnabled();
        const [read]=await Promise.all([technicianPage.waitForResponse(res=>{
          const url=new URL(res.url());
          return url.pathname==='/api/modules/permit-warranty/exception-desk'&&url.searchParams.get('urgency')==='due_soon';
        }),window.selectOption('due_soon')]);
        expect(read.status()).toBe(200);
        expect(read.request().method()).toBe('GET');
        expect(read.headers()['cache-control']).toContain('no-store');
        await expect(exceptions.getByLabel('Show exceptions')).toHaveCount(0);
        expect(await read.json()).toMatchObject({manager:false,rows:[{id:assigned.id,jobId:job.id,kind:'correction',status:'assigned',urgency:'due_soon'}]});
        await exceptions.getByRole('button',{name:/Open Synthetic failed bracket inspection in Synthetic inspection proof revision job/}).click();
        await expect(exceptions).toHaveCount(0);
        await expect(workerBoard).toBeVisible();
      }
      await expect(workerBoard.getByRole('button',{name:'Review this repair for reinspection',exact:true})).toHaveCount(0);
      const card=visibleInspection(technicianPage);
      const evidenceDesk=card.locator('details').filter({has:technicianPage.getByText(/^Field evidence \(/)});
      await workerBoard.getByRole('button',{name:'Open this inspection’s evidence register',exact:true}).click();
      await expect(evidenceDesk.getByLabel('Evidence title')).toBeFocused();
      await evidenceDesk.getByLabel('Evidence title').fill(title);
      await evidenceDesk.getByLabel('Observed').fill(day(-2));
      await evidenceDesk.getByLabel('Evidence type').selectOption('correction');
      await evidenceDesk.getByLabel('Observation',{exact:true}).fill('Synthetic bracket repair verification.');
      await evidenceDesk.getByLabel('Document or photo reference').fill(reference);
      const [file]=await Promise.all([
        technicianPage.waitForResponse(res=>new URL(res.url()).pathname===operations&&res.request().method()==='POST'),
        evidenceDesk.getByRole('button',{name:'Record field evidence'}).click(),
      ]);
      expect(file.status(),await file.text()).toBe(201);
      const evidence=(await file.json()) as Native;
      await workerBoard.getByLabel('Your recorded repair reference').selectOption(evidence.id);
      if(loseResponse){
        let saved:Native|undefined;
        let writes=0;
        const intercept=app+workPath;
        const cdp=await technicianPage.context().newCDPSession(technicianPage);
        let captureError:unknown;
        cdp.on('Fetch.requestPaused',async({requestId,request,responseStatusCode})=>{
          if(request.method!=='PATCH'||request.url!==intercept){
            await cdp.send('Fetch.continueRequest',{requestId}).catch(error=>{captureError=error;});
            return;
          }
          writes++;
          try{
            expect(JSON.parse(request.postData??'{}')).toEqual({action:'submit',expectedVersion,evidenceId:evidence.id});
            expect(responseStatusCode).toBe(200);
            const response=await cdp.send('Fetch.getResponseBody',{requestId});
            saved=(JSON.parse(response.base64Encoded?Buffer.from(response.body,'base64').toString():response.body) as {record:Native}).record;
          }catch(error){captureError=error;}
          finally{await cdp.send('Fetch.failRequest',{requestId,errorReason:'ConnectionReset'}).catch(error=>{captureError=error;});}
        });
        await cdp.send('Fetch.enable',{patterns:[{urlPattern:intercept,requestStage:'Response'}]});
        try{
          await workerBoard.getByRole('button',{name:'Submit repair proof'}).click();
          await expect(workerBoard.getByRole('status')).toHaveText('Proof recorded for manager review. Confirmed from the saved assignment.');
          await expect(workerBoard.getByRole('alert')).toHaveCount(0);
          if(captureError)throw captureError;
          expect(writes).toBe(1);
          if(!saved)throw new Error('The real API did not save the original submission');
          return {evidence,submitted:saved};
        }finally{await cdp.send('Fetch.disable');await cdp.detach();}
      }
      const [submittedRsp]=await Promise.all([
        technicianPage.waitForResponse(res=>new URL(res.url()).pathname===workPath&&res.request().method()==='PATCH'),
        workerBoard.getByRole('button',{name:'Submit repair proof'}).click(),
      ]);
      expect(submittedRsp.status(),await submittedRsp.text()).toBe(200);
      expect(submittedRsp.request().postDataJSON()).toEqual({action:'submit',expectedVersion,evidenceId:evidence.id});
      return {evidence,submitted:(await submittedRsp.json() as {record:Native}).record};
    }
    const original=await recordAndSubmit('Synthetic old proof', 'SYN-PROOF-ORIGINAL',assigned.version,true);
    const managerRead=async ()=>{
      await useManager();
      const corrections=await board(page);
      await corrections.getByRole('button',{name:'Review this repair for reinspection',exact:true}).click();
      const panel=visibleInspection(page).locator('details').filter({has:page.getByText('Internal reinspection readiness',{exact:true})});
      await expect(panel.locator('summary')).toBeFocused();
      return panel;
    };
    async function signPreview(reference:string,note:string){
      const panel=await managerRead();
      await expect(panel).toContainText(reference);
      await panel.getByRole('checkbox',{name:/I checked the latest failure/}).check();
      await panel.getByRole('checkbox',{name:/The submitted reference matches/}).check();
      await panel.getByRole('checkbox',{name:/The referenced proof addresses/}).check();
      await panel.getByLabel('Supervisor review note').fill(note);
      const [confirmation]=await Promise.all([
        page.waitForResponse(r=>new URL(r.url()).pathname===readiness&&r.request().method()==='POST'),
        panel.getByRole('button',{name:'Sign exact internal review'}).click(),
      ]);
      expect(confirmation.status(),await confirmation.text()).toBe(201);
      await expect(panel).toContainText('An independent manager signed the current internal source.');
      return (await confirmation.json() as {receipt:{id:string;proofId:string}}).receipt;
    }
    const before=await signPreview('SYN-PROOF-ORIGINAL','Synthetic initial readiness reviewed.');
    expect(before.proofId).toBe(original.evidence.id);
    const correction=page.getByRole('region',{name:'Assigned inspection corrections'});
    await correction.getByText('Return submitted proof for correction',{exact:true}).click();
    await correction.getByLabel('Reason for returning this proof').fill('Link a clearer synthetic document after reviewing the old proof.');
    const [returnedResponse]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname===workPath&&r.request().method()==='PATCH'),
      correction.getByRole('button',{name:'Return exact proof'}).click(),
    ]);
    expect(returnedResponse.status(),await returnedResponse.text()).toBe(200);
    expect(returnedResponse.request().postDataJSON()).toMatchObject({action:'return',expectedVersion:original.submitted.version,
      expectedEvidenceId:original.evidence.id,expectedEvidenceVersion:original.evidence.version});
    const returned=(await returnedResponse.json() as {record:Native&{returned:{id:string}}}).record;
    expect(returned.status).toBe('assigned');
    await expect(correction.getByRole('status')).toContainText('No authority record or deadline changed.');
    const rehearsed=await send<{state:string;current:null;history:{id:string}[]}>(page,tenant,readiness,'GET',200);
    expect(rehearsed).toMatchObject({state:'proof_required',current:null,history:[{id:before.id}]});
    await send(await useTechnician(),tenant,workPath,'PATCH',409,{action:'submit',expectedVersion:returned.version,evidenceId:original.evidence.id});
    const replaced=await recordAndSubmit('Synthetic replacement proof','SYN-PROOF-REPLACEMENT',returned.version);
    const after=await signPreview('SYN-PROOF-REPLACEMENT','Reviewed only the new exact repair reference.');
    expect(after.proofId).toBe(replaced.evidence.id);expect(after.id).not.toBe(before.id);
    const verified=await send<{current:{id:string};history:{id:string}[]}>(page,tenant,readiness,'GET',200);
    expect(verified.current.id).toBe(after.id);
    expect(verified.history.map(r=>r.id)).toEqual([after.id,before.id]);
    const managerCorrections=page.getByRole('region',{name:'Assigned inspection corrections'});
    await expect(managerCorrections.getByRole('button',{name:'Verify repair & reinspection'})).toHaveCount(0);
    const attemptHistory=visibleInspection(page).locator('details').filter({has:page.getByText(/^Inspection attempt history/)}).first();
    await attemptHistory.locator('summary').click();
    await attemptHistory.getByLabel('Attempt title').fill('Synthetic passing bracket reinspection');
    await attemptHistory.getByLabel('Visit date').fill(day(-1));
    await attemptHistory.getByLabel('Inspector or authority').fill('Synthetic inspector');
    await attemptHistory.getByLabel('Recorded outcome').selectOption('passed');
    await attemptHistory.getByLabel('Findings or required corrections').fill('Synthetic rework was inspected and passed.');
    await attemptHistory.getByLabel('Authority reference').fill('SYN-RECORDED-PASS');
    const [passingResponse]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname===operations&&r.request().method()==='POST'),
      attemptHistory.getByRole('button',{name:'Record completed attempt'}).click(),
    ]);
    expect(passingResponse.status(),await passingResponse.text()).toBe(201);
    const passing=await passingResponse.json() as Native;
    expect(passing.data).toMatchObject({inspectionId:inspection.id,outcome:'passed',reference:'SYN-RECORDED-PASS'});
    const verify={action:'verify',expectedVersion:replaced.submitted.version,reinspectionId:passing.id};
    await send(await useTechnician(),tenant,workPath,'PATCH',403,verify);
    await useManager();
    const managerReview=await board(page);
    const recordedPass=managerReview.getByRole('combobox',{name:'Passing reinspection',exact:true});
    await expect(recordedPass.getByRole('option',{name:'Synthetic passing bracket reinspection · SYN-RECORDED-PASS',exact:true})).toHaveAttribute('value',passing.id);
    await recordedPass.selectOption({value:passing.id},{timeout:15_000});
    await expect(recordedPass).toHaveValue(passing.id);
    const [verifiedResponse]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname===workPath&&r.request().method()==='PATCH'),
      managerReview.getByRole('button',{name:'Verify repair & reinspection'}).click(),
    ]);
    expect(verifiedResponse.status(),await verifiedResponse.text()).toBe(200);
    expect(verifiedResponse.request().postDataJSON()).toEqual(verify);
    await managerReview.getByRole('button',{name:'Open recorded passing visit',exact:true}).click();
    await expect(visibleInspection(page).getByRole('listitem').filter({hasText:'Authority reference: SYN-RECORDED-PASS'})).toBeFocused();
    const final=await send<{records:Native[]}>(page,tenant,operations,'GET',200);
    expect(final.records.find(r=>r.id===failure.id)).toEqual(failure);
    expect(final.records.find(r=>r.id===inspection.id)).toEqual(inspection);
    expect(final.records.find(r=>r.id===original.evidence.id)).toEqual(original.evidence);
    expect(final.records.find(r=>r.id===replaced.evidence.id)).toEqual(replaced.evidence);
    expect(final.records.find(r=>r.id===passing.id)).toEqual(passing);
    expect(final.records.filter(r=>r.data.inspectionId===inspection.id&&r.data.outcome).map(r=>r.id).sort()).toEqual([failure.id,passing.id].sort());
    expect((await send<{records:Native[]}>(page,tenant,path,'GET',200)).records[0]).toMatchObject({
      status:'verified',version:replaced.submitted.version+1,data:{evidenceId:replaced.evidence.id,
        submittedBy:technician.id,verifiedBy:manager.id,reinspectionId:passing.id,due:day(3)},
    });
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  }finally{
    try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}
    finally{try{await active?.close();}finally{await pg.end();}}
  }
});
