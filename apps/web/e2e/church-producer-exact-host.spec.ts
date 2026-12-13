import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { assertLocalBrowserTestEnvironment } from '../../../scripts/parity/lib/database.mjs';

const slug='church-ops';
const app='https://app.operatoros.net';
const operational='/api/modules/'+slug+'/industry-operations';
const privateRoute=operational+'/producer-control';

async function login(page:Page,root:string,email:string,password:string) {
  await page.goto(root+'/app');
  await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(password);
  await page.getByTestId('button-login').click();
  await expect(page).toHaveURL(/^https:\/\/app\.operatoros\.net\//);
  await expect.poll(async()=>(await page.context().cookies(app)).some(cookie=>cookie.name==='operatoros_session')).toBe(true);
  await expect.poll(()=>new URL(page.url()).searchParams.has('code')).toBe(false);
}

async function requestJson(page:Page,tenant:string,path:string,method='GET',body?:unknown) {
  return page.evaluate(async ({tenant,path,method,body})=>{
    const response=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
      headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
    return {status:response.status,body:await response.json(),cache:response.headers.get('cache-control')};
  },{tenant,path,method,body});
}

test('Church exact-host named producer controls only the current assigned run sheet',async({page,request,browser,context})=>{
  test.setTimeout(65_000);
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const managerEmail='church-manager-'+randomUUID()+'@example.test';
  const memberEmail='church-producer-'+randomUUID()+'@example.test';
  const password='Church-Private-Disposable-519!';
  for(const [index,email] of [managerEmail,memberEmail].entries()){
    const res=await request.post(apiUrl+'/v1/auth/register',{headers:{
      host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https',
      'x-forwarded-for':'10.78.28.'+(33+index),
    },data:{email,password,name:index?'Synthetic Volunteer':'Synthetic Manager'}});
    expect(res.status(),await res.text()).toBe(202);
  }
  const pg=new Client({connectionString:database.url});
  const volunteerContext=await browser.newContext({viewport:{width:390,height:844}});
  await pg.connect();
  let promoted=false;
  let moduleId:string|undefined;
  const permitted=new Set([rootUrl,app,'https://auth.operatoros.net']);
  try{
    // The test proxy maps these exact hosts to loopback. Never use public endpoints.
    for(const [index,c] of [context,volunteerContext].entries())await c.route('**/*',route=>{
      if(!permitted.has(new URL(route.request().url()).origin))return route.abort();
      return route.continue({headers:{...route.request().headers(),'x-forwarded-for':'10.78.28.'+(33+index)}});
    });
    const {rows}=await pg.query<{id:string;current_tenant_id:string;email:string}>(
      'SELECT id,current_tenant_id,email FROM users WHERE email=ANY($1)',[[managerEmail,memberEmail]]);
    expect(rows).toHaveLength(2);
    const manager=rows.find(row=>row.email===managerEmail)!;
    const member=rows.find(row=>row.email===memberEmail)!;
    const tenant=manager.current_tenant_id;
    const found=await pg.query<{id:string;status:string}>('SELECT id,status FROM modules WHERE slug=$1 AND archived_at IS NULL',[slug]);
    expect(found.rows).toHaveLength(1);
    moduleId=found.rows[0].id;
    if(found.rows[0].status==='coming_soon'){
      const promotion=await pg.query("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon'",[moduleId]);
      promoted=promotion.rowCount===1;
    }
    await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES ($1,$2,'enabled','admin',false)",[tenant,moduleId]);
    await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES ($1,$2,'member')",[tenant,member.id]);
    await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id=$2',[tenant,member.id]);
    await pg.query("INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES ($1,$2,$3,'manager')",[tenant,manager.id,moduleId]);
    const memberGrant=await pg.query('SELECT id FROM tenant_user_module_access WHERE tenant_id=$1 AND user_id=$2 AND module_id=$3',[tenant,member.id,moduleId]);
    expect(memberGrant.rows).toHaveLength(0);

    await login(page,rootUrl,managerEmail,password);
    async function record(kind:string,title:string,data:Record<string,unknown>){
      const response=await requestJson(page,tenant,operational,'POST',{kind,title,data});
      expect(response.status,JSON.stringify(response.body)).toBe(201);
      return response.body as {id:string;version:number};
    }
    const date=new Date(Date.now()+7*86_400_000).toISOString().slice(0,10);
    const service=await record('service','Synthetic producer service',{date,time:'09:00',location:'Fixture Hall',handoff:'Private run sheet note'});
    const first=await record('service_cue','Synthetic opening cue',{serviceId:service.id,time:'09:00',owner:'AV staff',instruction:'Open the fictional music track.'});
    const second=await record('service_cue','Synthetic closing cue',{serviceId:service.id,time:'09:05',owner:'AV staff',instruction:'Mute the fictional track.'});
    const label=privateRoute+'/manager/'+service.id;
    const offered=await requestJson(page,tenant,label,'POST',{action:'assign',operatorUserId:member.id,expectedVersion:null});
    expect(offered).toMatchObject({status:200,body:{control:{status:'offered'}}});
    const producer=await volunteerContext.newPage();
    await login(producer,rootUrl,memberEmail,password);
    await producer.goto(app+'/church-producer');
    await expect(producer).toHaveURL(app+'/church-producer');
    await producer.evaluate(tenant=>localStorage.setItem('activeTenantId',tenant),tenant);
    expect(await requestJson(producer,tenant,operational)).toMatchObject({status:403});
    await producer.getByRole('button',{name:'Load producer services',exact:true}).click();
    await producer.getByRole('button',{name:/Synthetic producer service/}).click();
    const run=producer.getByRole('region',{name:'Assigned run sheet'});
    await expect(run.getByRole('heading',{name:'Synthetic producer service',exact:true})).toBeVisible();
    await expect(run.getByText('Private run sheet note')).toHaveCount(0);
    await expect(run.getByText('Now: Synthetic opening cue')).toHaveCount(0);
    await run.getByRole('button',{name:'Review handoff acknowledgement',exact:true}).click();
    await producer.getByRole('button',{name:'Confirm acknowledge',exact:true}).click();
    await expect(run.getByRole('heading',{name:'Now: Synthetic opening cue',exact:true})).toBeVisible();
    await expect(run.getByText(/Next: Synthetic closing cue/)).toBeVisible();
    await run.getByRole('button',{name:'Review completion of current cue',exact:true}).click();
    await producer.getByRole('button',{name:'Confirm advance',exact:true}).click();
    await expect(run.getByRole('heading',{name:'Now: Synthetic closing cue',exact:true})).toBeVisible();
    const recordState=await requestJson(page,tenant,label);
    expect(recordState).toMatchObject({status:200,body:{history:expect.arrayContaining([expect.objectContaining({action:'advance',cueTitle:'Synthetic opening cue'})])}});
    expect(await requestJson(page,tenant,label,'POST',{action:'release',expectedVersion:recordState.body.control.version})).toMatchObject({status:200});
    expect(await requestJson(producer,tenant,privateRoute+'/mine/'+service.id)).toMatchObject({status:404});
    expect(await requestJson(producer,tenant,operational)).toMatchObject({status:403});
    const proof=await requestJson(page,tenant,operational);
    expect(proof.body.records).toEqual(expect.arrayContaining([expect.objectContaining({id:first.id,status:'done'}),expect.objectContaining({id:second.id,status:'waiting'})]));
  } finally {
    await volunteerContext.close();
    try {if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[moduleId]);}
    finally {await pg.end();}
  }
});
