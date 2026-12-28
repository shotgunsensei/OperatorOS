import {expect,test,type Page} from '@playwright/test';
import { signInToExactAppRoot } from './exact-host-sso';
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
test.use({ignoreHTTPSErrors:true,serviceWorkers:'block',viewport:{width:390,height:844},launchOptions:{
  executablePath:process.env.OPOS_TEST_CHROMIUM||undefined,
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
test('Pet care exact-host reloads only three sealed choices and completes only after fresh signed confirmation',async({page:initialPage,context,browser,request})=>{
  let page=initialPage;
  test.setTimeout(100_000);
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const allowed=new Set([rootUrl,app,auth]);
  const memberContext=await browser.newContext({ignoreHTTPSErrors:true,serviceWorkers:'block',viewport:{width:390,height:844}});
  const firstEmail='pet-care-assigned-'+randomUUID()+'@example.test',otherEmail='pet-care-unassigned-'+randomUUID()+'@example.test';
  const password='Isolated-Pet-Care-958!'+randomUUID(),workerName='Synthetic assigned Pet worker';
  const pg=new Client({connectionString:database.url});
  let promoted:string|undefined;
  let connected=false;
  try{
    // Network containment only. Requests and response bodies are not stubbed.
    for(const c of [context,memberContext])await c.route('**/*',route=>
      allowed.has(new URL(route.request().url()).origin)?route.continue():route.abort());
    for(const [email,name] of [[firstEmail,workerName],[otherEmail,'Synthetic unassigned Pet staff']]){
      const registered=await request.post(apiUrl+'/v1/auth/register',{maxRedirects:0,headers:{host:'auth.operatoros.net',
        'x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':'10.88.81.'+randomInt(10,230)},
        data:{email,password,name}});
      expect(registered.status(),await registered.text()).toBe(202);
    }
    await pg.connect();connected=true;
    const users=await pg.query<Identity>('SELECT email,id,current_tenant_id AS "tenantId" FROM users WHERE email=ANY($1)',[[firstEmail,otherEmail]]);
    expect(users.rows).toHaveLength(2);
    const worker=users.rows.find(row=>row.email===firstEmail)!;
    const member=users.rows.find(row=>row.email===otherEmail)!;
    const tenant=worker.tenantId;
    const found=await pg.query<{id:string;status:string}>(`SELECT id,status FROM modules
      WHERE slug=$1 AND base_url=$2 AND archived_at IS NULL AND entitlement_webhook_url IS NULL`,[slug,workspace]);
    expect(found.rows).toHaveLength(1);
    const module=found.rows[0];
    if(module.status==='coming_soon'){
      const changed=await pg.query<{id:string}>("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon' RETURNING id",[module.id]);
      promoted=changed.rows[0]?.id;expect(promoted).toBe(module.id);
    }else expect(['beta','live','active']).toContain(module.status);
    await pg.query(`INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members)
      VALUES ($1,$2,'enabled','admin',false) ON CONFLICT(tenant_id,module_id) DO UPDATE SET status='enabled',source='admin',allow_all_members=false`,[tenant,module.id]);
    await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'member')",[tenant,member.id]);
    await pg.query('UPDATE users SET current_tenant_id=$1,updated_at=NOW() WHERE id=$2',[tenant,member.id]);
    await pg.query(`INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level)
      VALUES($1,$2,$3,'manager'),($1,$4,$3,'user')`,[tenant,worker.id,module.id,member.id]);

    const pageErrors:string[]=[];
    page.on('pageerror',error=>pageErrors.push(error.message));
    await signInToExactAppRoot(page,rootUrl,firstEmail,password);
    const post=async(kind:string,title:string,data:object)=>{
      const created=await sameOrigin(page,tenant,operations,'POST',{kind,title,data});
      expect(created.status,JSON.stringify(created.body)).toBe(201);
      return created.body as Row;
    };
    const date=(offset:number)=>new Date(Date.now()+offset*86_400_000).toISOString().slice(0,10);
    const serviceDay=date(7);
    const household=await post('household','Synthetic checklist household',{handoff:'Synthetic private note'});
    const pet=await post('pet_profile','Synthetic Moss',{householdId:household.id,species:'Dog',handling:''});
    const qualification=await post('worker_qualification',workerName,{workerId:worker.id,effectiveFrom:date(0),validThrough:date(20)});
    const booked=await post('service_booking','Synthetic assigned care visit',{petId:pet.id,date:serviceDay,startTime:'09:00',
      duration:45,staff:workerName,location:'Synthetic private appointment location',instruction:'',followUp:'',workerQualificationId:qualification.id});
    const arrivedResponse=await sameOrigin(page,tenant,operations+'/'+booked.id,'PATCH',{status:'arrived',expectedVersion:booked.version});
    expect(arrivedResponse.status,JSON.stringify(arrivedResponse.body)).toBe(200);
    const arrived=arrivedResponse.body as Row;
    expect(arrived.data.actualArrivalWorkerId).toBe(worker.id);

    // Independently signed member can access the Pet module but cannot obtain
    // the assigned worker's scope or see its assigned booking.
    const second=await memberContext.newPage();
    await signInToExactAppRoot(second,rootUrl,otherEmail,password);
    const memberOps=await sameOrigin(second,tenant,operations);
    expect(memberOps.status).toBe(200);
    expect(memberOps.body.records.some((row:Row)=>row.id===arrived.id)).toBe(false);
    const proofPath=operations+'/care-recovery-scope?'+new URLSearchParams({visitId:arrived.id,expectedVersion:String(arrived.version)});
    const denied=await sameOrigin(second,tenant,proofPath);
    expect(denied.status).toBe(404);
    expect(Object.keys(denied.body)).toEqual(['error']);
    expect(denied.cache).toContain('no-store');

    await page.goto(app+workspace);
    await expect(page).toHaveURL(app+workspace);
    expect(await page.evaluate(()=>window.isSecureContext)).toBe(true);
    async function openVisit(action='Record completion'){
      const agenda=page.getByRole('region',{name:'Visit agenda'});
      await agenda.getByLabel('Agenda date',{exact:true}).fill(serviceDay);
      const visit=agenda.getByRole('article',{name:'Synthetic assigned care visit',exact:true});
      await visit.getByRole('button',{name:action,exact:true}).click();
      return agenda.getByRole('form',{name:'Complete visit',exact:true});
    }
    let form=await openVisit();
    const recoveryRegion=()=>form.getByRole('region',{name:'Interrupted checklist recovery',exact:true});
    const changes:string[]=[];
    const checks:string[]=[];
    context.on('request',req=>{
      const url=new URL(req.url());
      if(url.pathname===operations+'/'+booked.id&&req.method()!=='GET')changes.push(req.method());
      if(url.pathname===operations+'/care-recovery-scope'){
        expect(url.origin).toBe(app);
        expect(req.method()).toBe('GET');
        expect([...url.searchParams.keys()].sort()).toEqual(['expectedVersion','visitId']);
        checks.push(req.method());
      }
    });
    const snapshot=async()=>(await pg.query<Row>(`SELECT id,status,version,data FROM module_workflow_items
      WHERE tenant_id=$1 AND module_slug=$2 AND id=$3`,[tenant,slug,booked.id])).rows[0];
    const before=await snapshot();
    await form.getByLabel('Record the care I provided on this visit').check();
    await form.getByLabel('Water',{exact:true}).selectOption('offered');
    await form.getByLabel('Planned activity',{exact:true}).selectOption('completed');
    await form.getByLabel('End-of-visit observation',{exact:true}).selectOption('needs_followup');
    await form.getByLabel('Follow-up for staff',{exact:true}).fill('Synthetic draft note never retained');
    const [sealed]=await Promise.all([page.waitForResponse(res=>new URL(res.url()).pathname===operations+'/care-recovery-scope'),
      recoveryRegion().getByRole('button',{name:'Secure choices for restart',exact:true}).click()]);
    expect(sealed.status()).toBe(200);
    expect(sealed.headers()['cache-control']).toContain('no-store');
    expect(Object.keys(await sealed.json())).toEqual(['scopeSeal']);
    await expect(recoveryRegion().getByRole('status').filter({hasText:/^Three choices secured on this browser for up to 20 minutes\. Nothing was submitted\.$/})).toBeVisible();
    expect(await snapshot()).toEqual(before);
    expect(changes).toEqual([]);

    // Prepare an exact in-memory encryption binding while signed and online.
    // Disconnect actual network access, change an observation, and seal it
    // locally. No API request, private text, or completion is queued.
    await recoveryRegion().getByRole('button',{name:'Prepare checklist for offline care',exact:true}).click();
    await expect(recoveryRegion().getByText(/Offline checklist preparation active for this exact visit/)).toBeVisible();
    expect(checks).toEqual(['GET','GET']);
    await context.setOffline(true);
    try{
      await form.getByLabel('Planned activity',{exact:true}).selectOption('adapted');
      await recoveryRegion().getByRole('button',{name:'Secure choices for restart',exact:true}).click();
      await expect(recoveryRegion().getByText(/Three choices secured while offline until the original preparation expires/)).toBeVisible();
      expect(checks).toEqual(['GET','GET']);expect(changes).toEqual([]);
      const stored=await page.evaluate(()=>new Promise<{keys:string[];extractable:boolean;validWindow:boolean}>(resolve=>{
        const request=indexedDB.open('opos-pet-care-restart-v1',1);
        request.onsuccess=()=>{const db=request.result,tx=db.transaction('sealed','readonly'),get=tx.objectStore('sealed').get('one');get.onsuccess=()=>{
          const value=get.result;resolve({keys:Object.keys(value).sort(),extractable:value.key.extractable,validWindow:value.expires>value.created&&value.expires-value.created<=20*60*1000});db.close();};};
      }));
      expect(stored).toEqual({keys:['cipher','created','expires','id','iv','key'],extractable:false,validWindow:true});
      await recoveryRegion().getByRole('button',{name:'Recover saved checklist',exact:true}).click();
      await expect(recoveryRegion().getByText(/Reconnect to verify the current visit/)).toBeVisible();
      expect(changes).toEqual([]);expect(checks).toEqual(['GET','GET']);
    }finally{await context.setOffline(false);}
    expect(await snapshot()).toEqual(before);
    await page.close();
    page=await context.newPage();
    page.on('pageerror',error=>pageErrors.push(error.message));
    await page.goto(app+workspace);
    await expect(page).toHaveURL(app+workspace);
    await expect(page.getByRole('form',{name:'Complete visit',exact:true})).toHaveCount(0);
    expect(checks).toEqual(['GET','GET']);
    form=await openVisit('Check for a saved checklist');
    await expect(form.getByLabel('Water',{exact:true})).toHaveValue('offered');
    await expect(form.getByLabel('Planned activity',{exact:true})).toHaveValue('adapted');
    await expect(form.getByLabel('End-of-visit observation',{exact:true})).toHaveValue('needs_followup');
    await expect(form.getByLabel('Follow-up for staff',{exact:true})).toHaveValue('');
    await expect(form.getByLabel('Add an owner-facing visit report')).not.toBeChecked();
    expect(await snapshot()).toEqual(before);
    expect(changes).toEqual([]);
    expect(checks).toEqual(['GET','GET','GET']);

    await form.getByLabel('Follow-up for staff',{exact:true}).fill('Synthetic manually reviewed follow-up');
    const [completed]=await Promise.all([
      page.waitForResponse(res=>new URL(res.url()).pathname===operations+'/'+booked.id&&res.request().method()==='PATCH'),
      form.getByRole('button',{name:'Complete visit',exact:true}).click(),
    ]);
    expect(completed.status()).toBe(200);
    expect(checks).toEqual(['GET','GET','GET','GET']);
    expect(changes).toEqual(['PATCH']);
    const after=await snapshot();
    expect(after.version).toBe(before.version+1);
    expect(after.status).toBe('completed');
    expect(after.data).toMatchObject({careWater:'offered',careActivity:'adapted',careCondition:'needs_followup',
      careRecordedBy:worker.id,actualCompletionWorkerId:worker.id,shareCareChecklist:false,followUp:'Synthetic manually reviewed follow-up'});
    expect(after.data).not.toHaveProperty('ownerSummary');
    expect(JSON.stringify(after.data)).not.toContain('Synthetic draft note never retained');
    expect(pageErrors).toEqual([]);
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  }finally{
    try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}
    finally{if(connected)await pg.end();await memberContext.close();}
  }
});
