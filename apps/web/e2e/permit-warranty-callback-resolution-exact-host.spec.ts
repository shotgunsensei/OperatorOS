import {expect,test,type BrowserContext,type Page,type APIRequestContext} from '@playwright/test';
import {randomInt,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {signInToExactAppRoot} from './exact-host-sso';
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
test.use({ignoreHTTPSErrors:true,serviceWorkers:'block',acceptDownloads:true,viewport:{width:390,height:844},launchOptions:{
  executablePath:process.env.OPOS_TEST_CHROMIUM||undefined,
  args:['--no-proxy-server','--disable-background-networking','--ignore-certificate-errors',
    '--host-resolver-rules=MAP operatoros.net 127.0.0.1:'+proxyPort+', MAP *.operatoros.net 127.0.0.1:'+proxyPort+', EXCLUDE localhost'],
}});


type Native={id:string;version:number;status:string;data:Record<string,string>};
type Actor={id:string;tenant:string;email:string};
const password='Disposable-Permit-Callback-31!';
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
async function login(page:Page,context:BrowserContext,root:string,actor:Actor,ip:string){
  const allowed=new Set([root,app,auth]);
  await context.route('**/*',route=>{
    const r=route.request(),u=new URL(r.url());
    if(!allowed.has(u.origin))return route.abort();
    if(u.origin===auth&&u.pathname==='/api/auth/login'&&r.method()==='POST'){
      return route.continue({headers:{...r.headers(),'x-forwarded-for':ip}});
    }
    return route.continue();
  });
  await signInToExactAppRoot(page,root,actor.email,password);
  // The real PKCE exchange, final app-root navigation, protected cookie
  // and identity read have completed. Isolate setup writes from UI reads.
  // Only this blank document is served by the test; APIs remain real.
  const fixturePage=app+'/__permit_callback_fixture__';
  await context.route(fixturePage,route=>route.fulfill({status:200,contentType:'text/html',
    body:'<!doctype html><title>Signed Permit fixture</title>'}));
  await page.goto(fixturePage);
  await expect(page).toHaveTitle('Signed Permit fixture');
}

for(const handback of [false,true])test(handback?'signed Permit technician recovers the exact persisted handback after a lost phone response':'signed Permit staff dispatch, arrive, submit repair proof, independently accept, and close the callback on a phone',async({page,context,browser,request},testInfo)=>{
  test.setTimeout(120_000);
  const {database,apiUrl,rootUrl,webUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const suffix=randomUUID().slice(0,12);
  const emails=['permit-close-manager-'+suffix+'@example.test','permit-close-technician-'+suffix+'@example.test'];
  await register(request,apiUrl,emails[0]);await register(request,apiUrl,emails[1]);
  const technicianContext=await browser.newContext({ignoreHTTPSErrors:true,serviceWorkers:'block',viewport:{width:390,height:844}});
  const technicianPage=await technicianContext.newPage();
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
    await login(page,context,rootUrl,manager,'10.83.57.'+(10+testInfo.retry));
    await login(technicianPage,technicianContext,rootUrl,technician,'10.83.58.'+(10+testInfo.retry));
    await send(technicianPage,tenant,'/api/tenants/'+tenant+'/switch','POST',200);

    const day=(offset:number)=>new Date(Date.now()+offset*86_400_000).toISOString().slice(0,10);
    const job=await send<Native>(page,tenant,operations,'POST',201,{kind:'project',title:'Synthetic verified warranty job',
      data:{site:'Synthetic worksite',owner:'Synthetic customer',targetDate:day(14)}});
    const title='Synthetic callback awaiting accepted repair';
    const callback=await send<Native>(page,tenant,operations,'POST',201,{kind:'warranty',title,
      data:{projectId:job.id,reported:day(0),due:day(3),contact:'Unshared synthetic callback contact',note:'Synthetic note',resolution:''}});
    const route='/api/modules/'+slug+'/projects/'+job.id+'/warranty/'+callback.id+'/service-dispatch';
    async function callbackPanel(target:Page){
      await target.goto(app+workspace);
      await expect(target.getByRole('heading',{name:'Project Control Desk'})).toBeVisible();
      await target.getByRole('combobox',{name:/^Current project/}).selectOption(job.id);
      await target.getByRole('button',{name:'Warranty callbacks',exact:true}).click();
      const card=target.locator('article').filter({has:target.getByRole('heading',{name:title,exact:true})});
      await card.getByRole('button',{name:'Assigned service visit',exact:true}).click();
      const service=card.getByRole('region',{name:'Assigned warranty service'});
      return {card,service};
    }
    async function savedVisit(target:Page,path:string,method:'POST'|'PATCH',status:number,submit:()=>Promise<void>){
      const [response]=await Promise.all([target.waitForResponse(r=>new URL(r.url()).pathname===path&&r.request().method()===method),submit()]);
      expect(response.status(),await response.text()).toBe(status);
      return (await response.json() as {visit:Native}).visit;
    }
    const localTime=(offset:number)=>page.evaluate(offset=>{
      const d=new Date(Date.now()+offset*3600_000),pad=(part:number)=>String(part).padStart(2,'0');
      return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+'T'+pad(d.getHours())+':'+pad(d.getMinutes());
    },offset);
    const {service}=await callbackPanel(page);
    await service.getByText('Dispatch a service visit',{exact:true}).click();
    await service.getByLabel('Assigned service technician').selectOption(technician.id);
    await service.getByLabel('Service local start').fill(await localTime(-1));
    const end=service.getByLabel('Service local end');
    const work=service.getByLabel('Service work note');
    await end.fill(await localTime(-2));
    await work.fill('Synthetic assigned work only');
    let dispatchPosts=0;
    const countDispatch=(request:import('@playwright/test').Request)=>{
      if(request.method()==='POST'&&new URL(request.url()).pathname===route)dispatchPosts++;
    };
    page.on('request',countDispatch);
    await service.getByRole('button',{name:'Assign service visit',exact:true}).click();
    await expect(service.getByRole('alert')).toContainText('no more than 16 hours later');
    await expect(end).toBeFocused();
    await expect(work).toHaveValue('Synthetic assigned work only');
    expect(dispatchPosts).toBe(0);
    page.off('request',countDispatch);
    await end.fill(await localTime(1));
    const assigned=await savedVisit(page,route,'POST',201,()=>service.getByRole('button',{name:'Assign service visit',exact:true}).click());
    expect(assigned.data.assigneeId).toBe(technician.id);
    const path=route+'/'+assigned.id;
    const {service:workerService}=await callbackPanel(technicianPage);
    await expect(workerService).toContainText('Synthetic assigned work only');
    await expect(workerService.getByText('Record service acceptance',{exact:true})).toHaveCount(0);
    const arrived=await savedVisit(technicianPage,path,'PATCH',200,()=>workerService.getByRole('button',{name:'Record my arrival now'}).click());
    expect(arrived).toMatchObject({id:assigned.id,version:assigned.version+1,status:'arrived'});
    if(handback){
      const detail='Synthetic workshop needs the correct mounting bracket.';
      await workerService.getByText('Hand back this visit',{exact:true}).click();
      await workerService.getByLabel('Handback reason').selectOption('parts_required');
      await workerService.getByLabel('Internal detail').fill(detail);
      let writes=0;
      await technicianPage.route(app+path,async intercepted=>{
        const req=intercepted.request();
        if(req.method()!=='PATCH')return intercepted.fallback();
        writes++;
        expect(req.postDataJSON()).toEqual({action:'hand_back',expectedVersion:arrived.version,reasonCode:'parts_required',detail});
        const committed=await intercepted.fetch({url:webUrl+path,maxRedirects:0,headers:{
          ...await req.allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
        }});
        expect(committed.status()).toBe(200);
        await intercepted.abort('connectionreset');
      });
      try{
        await workerService.getByRole('button',{name:'Send to internal review',exact:true}).click();
        await expect(workerService.getByRole('status')).toHaveText('Verified your original handback was saved. No second submission was sent.');
        expect(writes).toBe(1);
      }finally{await technicianPage.unroute(app+path);}
      const assignedRows=await send<{visits:Native[]}>(technicianPage,tenant,route,'GET',200);
      expect(assignedRows.visits).toHaveLength(1);
      expect(assignedRows.visits[0]).toMatchObject({id:assigned.id,version:arrived.version+1,status:'handed_back',
        data:{projectId:job.id,claimId:callback.id,assigneeId:technician.id,handbackBy:technician.id,handbackFromState:'arrived',
          handbackFromVersion:arrived.version,handbackReasonCode:'parts_required',handbackDetail:detail}});
      expect(assignedRows.visits[0].data.acceptedAt).toBeUndefined();
      const {service:managerHandback}=await callbackPanel(page);
      await expect(managerHandback.getByText('Manager review needed:',{exact:true})).toBeVisible();
      await expect(managerHandback.getByText('Handback: Parts needed',{exact:false})).toBeVisible();
      await expect(managerHandback.getByText('Record service acceptance',{exact:true})).toHaveCount(0);
      expect((await send<{records:Native[]}>(page,tenant,operations,'GET',200)).records.find(x=>x.id===callback.id)).toEqual(callback);
      return;
    }
    await workerService.getByLabel('Repair work completed').fill('Synthetic repaired bracket');
    await workerService.getByLabel('Repair proof reference').fill('SYN-WARRANTY-PROOF');
    let patchCount=0;
    await technicianPage.route(app+path,async intercepted=>{
      const request=intercepted.request();
      if(request.method()!=='PATCH')return intercepted.fallback();
      patchCount++;
      // Playwright's API client does not inherit Chromium's DNS mapping.
      // Forward through the guarded loopback origin with the original signed headers.
      const committed=await intercepted.fetch({url:webUrl+path,maxRedirects:0,headers:{
        ...await request.allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
      }});
      expect(committed.status()).toBe(200);
      await intercepted.abort('connectionreset');
    });
    try{
      await workerService.getByRole('button',{name:'Submit repair proof',exact:true}).click();
      await expect(workerService.getByRole('status')).toHaveText('Verified your original repair proof was saved. No second submission was sent.');
      expect(patchCount).toBe(1);
    }finally{await technicianPage.unroute(app+path);}
    const proof=(await send<{visits:Native[]}>(technicianPage,tenant,route,'GET',200)).visits[0];
    expect(proof).toMatchObject({id:assigned.id,version:arrived.version+1,status:'proof_submitted',
      data:{repairSummary:'Synthetic repaired bracket',proofReference:'SYN-WARRANTY-PROOF',proofSubmittedBy:technician.id}});
    await expect(workerService.getByText('Record service acceptance',{exact:true})).toHaveCount(0);
    const {card:managerCard,service:managerService}=await callbackPanel(page);
    await managerService.getByText('Record service acceptance',{exact:true}).click();
    await managerService.getByLabel('External acknowledgment reference').fill('SYN-ACKNOWLEDGMENT');
    await managerService.getByLabel('Acknowledgment date').fill(String(proof.data.proofSubmittedAt).slice(0,10));
    // A manager's acceptance must be verifiable even when the phone loses
    // the response and its automatic readback also fails. One signed write only.
    let acceptanceWrites=0,acceptanceResponseLost=false;
    await page.route(app+path,async intercepted=>{
      const request=intercepted.request();
      if(request.method()!=='PATCH')return intercepted.fallback();
      acceptanceWrites++;
      const committed=await intercepted.fetch({url:webUrl+path,maxRedirects:0,headers:{
        ...await request.allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
      }});
      expect(committed.status()).toBe(200);
      expect(await committed.json()).toMatchObject({visit:{id:proof.id,status:'accepted',version:proof.version+1,
        reviewActorId:manager.id,data:{acceptedBy:manager.id,ackReference:'SYN-ACKNOWLEDGMENT'}}});
      acceptanceResponseLost=true;
      await intercepted.abort('connectionreset');
    });
    await page.route(app+route,async intercepted=>{
      if(intercepted.request().method()==='GET'&&acceptanceResponseLost)return intercepted.abort('connectionreset');
      return intercepted.fallback();
    });
    try{
      await managerService.getByRole('button',{name:'Save independent service acceptance'}).click();
      await expect(managerService.getByRole('button',{name:'Check original acceptance'})).toBeVisible();
      await expect(managerService.getByText('Resolve callback from accepted repair',{exact:true})).toHaveCount(0);
      await expect(managerService.getByRole('button',{name:'Save independent service acceptance'})).toHaveCount(0);
      await page.unroute(app+route);
      await managerService.getByRole('button',{name:'Check original acceptance'}).click();
      await expect(managerService.getByRole('status')).toHaveText('Verified your original independent service acceptance was saved. No second submission was sent.');
      expect(acceptanceWrites).toBe(1);
    }finally{await page.unroute(app+route);await page.unroute(app+path);}
    const accepted=(await send<{visits:Native[]}>(page,tenant,route,'GET',200)).visits[0];
    expect(accepted).toMatchObject({id:proof.id,status:'accepted',version:proof.version+1,
      reviewActorId:manager.id,data:{acceptedBy:manager.id,ackReference:'SYN-ACKNOWLEDGMENT'}});
    const resolvePath=path+'/resolve-callback';
    const command={requestId:randomUUID(),expectedClaimVersion:callback.version,expectedVisitVersion:accepted.version};
    await send(technicianPage,tenant,resolvePath,'POST',403,command);
    await send(page,tenant,resolvePath,'POST',409,{...command,expectedVisitVersion:proof.version});
    await send(page,tenant,resolvePath,'POST',409,{...command,expectedClaimVersion:callback.version+1});
    expect((await send<{records:Native[]}>(page,tenant,operations,'GET',200)).records.find(x=>x.id===callback.id)).toEqual(callback);

    await managerService.getByText('Resolve callback from accepted repair',{exact:true}).click();
    await managerService.getByRole('checkbox',{name:/I reviewed this repair/}).check();
    const [finished]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===resolvePath&&r.request().method()==='POST'),
      managerService.getByRole('button',{name:'Resolve from accepted repair',exact:true}).click()]);
    expect(finished.status(),await finished.text()).toBe(201);
    expect(finished.headers()['cache-control']).toContain('no-store');
    const submitted=finished.request().postDataJSON();
    expect(Object.keys(submitted).sort()).toEqual(['expectedClaimVersion','expectedVisitVersion','requestId']);
    expect(submitted).toMatchObject({expectedClaimVersion:callback.version,expectedVisitVersion:accepted.version});
    const saved=await finished.json() as {receipt:{id:string;visitId:string;claimVersion:number};replayed:boolean};
    expect(saved).toMatchObject({replayed:false,receipt:{visitId:accepted.id,claimVersion:callback.version+1}});
    expect(JSON.stringify(saved)).not.toMatch(/SYN-WARRANTY-PROOF|SYN-ACKNOWLEDGMENT|Unshared synthetic/);
    // Reloading the native callback may replace transient notices; require
    // the exact durable, receipt-bearing outcome the manager can reopen.
    await expect(managerCard.getByText('Resolved',{exact:true})).toBeVisible();
    await expect(managerCard.getByText('Resolved from independently accepted service. Receipt '+saved.receipt.id+'.',{exact:false})).toBeVisible();
    await expect(managerService.getByText(/No messages, uploads, or coverage decisions/)).toBeVisible();
    expect(await send(page,tenant,resolvePath,'POST',200,submitted)).toEqual({receipt:saved.receipt,replayed:true});
    const rows=await send<{records:Native[]}>(page,tenant,operations,'GET',200);
    expect(rows.records.find(x=>x.id===callback.id)).toMatchObject({status:'resolved',version:callback.version+1,
      data:{resolution:'Resolved from independently accepted service. Receipt '+saved.receipt.id+'.'}});
    const visits=await send<{visits:Native[]}>(page,tenant,route,'GET',200);
    expect(visits.visits[0]).toMatchObject({id:accepted.id,version:accepted.version,status:'accepted',
      data:{proofReference:'SYN-WARRANTY-PROOF',ackReference:'SYN-ACKNOWLEDGMENT'}});
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  }finally{
    try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}
    finally{await pg.end();await technicianContext.close();}
  }
});
