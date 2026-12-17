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
test('Pet booked handoff exact-host recovers one committed acknowledgement after the reply is lost',async({page,context,browser,request})=>{
  test.setTimeout(100_000);
  const {database,apiUrl,rootUrl,webUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const allowed=new Set([rootUrl,app,auth]);
  const memberContext=await browser.newContext({ignoreHTTPSErrors:true,serviceWorkers:'block',viewport:{width:390,height:844}});
  const firstEmail='pet-handoff-owner-'+randomUUID()+'@example.test',otherEmail='pet-handoff-worker-'+randomUUID()+'@example.test';
  const password='Isolated-Pet-Handoff-958!'+randomUUID(),workerName='Synthetic assigned Pet worker';
  const pg=new Client({connectionString:database.url});
  let promoted:string|undefined;
  let connected=false;
  try{
    // Network containment only. Requests and response bodies are not stubbed.
    for(const c of [context,memberContext])await c.route('**/*',route=>
      allowed.has(new URL(route.request().url()).origin)?route.continue():route.abort());
    for(const [email,name] of [[firstEmail,'Synthetic Pet owner'],[otherEmail,workerName]]){
      const registered=await request.post(apiUrl+'/v1/auth/register',{maxRedirects:0,headers:{host:'auth.operatoros.net',
        'x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':'10.88.81.'+randomInt(10,230)},
        data:{email,password,name}});
      expect(registered.status(),await registered.text()).toBe(202);
    }
    await pg.connect();connected=true;
    const users=await pg.query<Identity>('SELECT email,id,current_tenant_id AS "tenantId" FROM users WHERE email=ANY($1)',[[firstEmail,otherEmail]]);
    expect(users.rows).toHaveLength(2);
    const owner=users.rows.find(row=>row.email===firstEmail)!;
    const worker=users.rows.find(row=>row.email===otherEmail)!;
    const tenant=owner.tenantId;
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
    await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'member')",[tenant,worker.id]);
    await pg.query('UPDATE users SET current_tenant_id=$1,updated_at=NOW() WHERE id=$2',[tenant,worker.id]);
    await pg.query(`INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level)
      VALUES($1,$2,$3,'manager'),($1,$4,$3,'user')`,[tenant,owner.id,module.id,worker.id]);

    await signInToExactAppRoot(page,rootUrl,firstEmail,password);
    const post=async(kind:string,title:string,data:object)=>{
      const created=await sameOrigin(page,tenant,operations,'POST',{kind,title,data});
      expect(created.status,JSON.stringify(created.body)).toBe(201);
      return created.body as Row;
    };
    const date=(offset:number)=>new Date(Date.now()+offset*86_400_000).toISOString().slice(0,10);
    const serviceDay=date(7);
    const household=await post('household','Synthetic handoff household',{handoff:'PRIVATE household note'});
    const pet=await post('pet_profile','Synthetic Moss',{householdId:household.id,species:'Dog',handling:''});
    const qualification=await post('worker_qualification',workerName,{workerId:worker.id,effectiveFrom:date(0),validThrough:date(20)});
    const visit=await post('service_booking','Synthetic booked handoff',{petId:pet.id,date:serviceDay,startTime:'09:00',
      duration:45,staff:workerName,location:'PRIVATE appointment address',instruction:'PRIVATE appointment instruction',
      followUp:'',workerQualificationId:qualification.id});
    const endpoint=operations+'/booked-handoff';
    const proof=endpoint+'?'+new URLSearchParams({visitId:visit.id,expectedVersion:String(visit.version)});
    const snapshot=async()=>(await pg.query<Row>(`SELECT id,status,version,data FROM module_workflow_items
      WHERE tenant_id=$1 AND module_slug=$2 AND id=$3`,[tenant,slug,visit.id])).rows[0];
    const receipts=async()=>(await pg.query<{id:string;createdBy:string;data:object}>(`SELECT id,created_by_user_id AS "createdBy",data FROM module_workflow_items
      WHERE tenant_id=$1 AND module_slug=$2 AND item_type='industry_v1:private_booked_handoff_ack'`,[tenant,slug])).rows;
    const before=await snapshot();
    expect(before).toMatchObject({id:visit.id,version:visit.version,status:'booked'});
    expect(await receipts()).toEqual([]);
    expect((await sameOrigin(page,tenant,proof)).body).toMatchObject({state:'not_acknowledged',canAcknowledge:false});

    const workerPage=await memberContext.newPage();
    await signInToExactAppRoot(workerPage,rootUrl,otherEmail,password);
    await workerPage.goto(app+workspace);
    const attempts:unknown[]=[];
    const appointmentWrites:string[]=[];
    const recoveryReads:string[]=[];
    let saved:unknown;
    workerPage.on('request',request=>{
      const url=new URL(request.url());
      if(url.pathname===operations+'/'+visit.id&&request.method()!=='GET') appointmentWrites.push(request.method());
      if(url.pathname!==endpoint) return;
      if(request.method()==='GET') recoveryReads.push(url.search);
      else attempts.push(request.postDataJSON());
    });
    await workerPage.route(url=>url.origin===app&&url.pathname===endpoint,async route=>{
      if(route.request().method()!=='POST') return route.fallback();
      // Forward the actual signed write. Withhold only its committed response.
      const result=await route.fetch({url:webUrl+endpoint,maxRedirects:0,maxRetries:0,headers:{
        ...await route.request().allHeaders(),host:'app.operatoros.net',
        'x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
      }});
      expect(result.status(),await result.text()).toBe(201);
      saved=await result.json();
      await route.abort('connectionreset');
    });
    await workerPage.getByLabel('Agenda date',{exact:true}).fill(serviceDay);
    const panel=workerPage.getByRole('region',{name:'Appointment handoff acknowledgement'});
    await panel.getByRole('button',{name:'Check appointment handoff'}).click();
    await expect(panel.getByRole('status')).toHaveText('No acknowledgement for this exact appointment version.');
    const form=panel.getByRole('form',{name:'Acknowledge this exact appointment handoff'});
    await form.getByRole('checkbox').check();
    await form.getByRole('button',{name:'Record handoff acknowledgement'}).click();
    await expect(panel.getByRole('status')).toContainText('Assigned worker read this appointment handoff.');
    expect(attempts).toEqual([{visitId:visit.id,expectedVersion:visit.version,reviewed:true}]);
    expect(recoveryReads).toEqual([new URL(app+proof).search,new URL(app+proof).search]);
    expect(saved).toMatchObject({visitId:visit.id,version:visit.version,state:'acknowledged',canAcknowledge:false});
    expect(JSON.stringify(saved)).not.toMatch(/PRIVATE|qualification|contact|address/);
    await expect(form).toHaveCount(0);
    expect(appointmentWrites).toEqual([]);
    expect(await snapshot()).toEqual(before);
    const persisted=await receipts();
    expect(persisted).toHaveLength(1);
    expect(persisted[0]).toMatchObject({createdBy:worker.id,data:{visitId:visit.id,visitVersion:visit.version}});
    expect(JSON.stringify(persisted)).not.toMatch(/PRIVATE|instruction|contact|address/);
    const independentlyRead=await sameOrigin(page,tenant,proof);
    expect(independentlyRead.status).toBe(200);
    expect(independentlyRead.cache).toBe('private, no-store');
    expect(independentlyRead.body).toEqual(saved);
  }finally{
    await memberContext.close();
    if(connected){
      if(promoted) await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);
      await pg.end();
    }
  }
});
