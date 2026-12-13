import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
const {Client}=createRequire(import.meta.url)('pg') as {Client:new(options:{connectionString:string})=>{
  connect:()=>Promise<void>;end:()=>Promise<void>;query:<Row=Record<string,unknown>>(sql:string,parameters?:unknown[])=>Promise<{rows:Row[];rowCount:number|null}>;
}};
import { assertLocalBrowserTestEnvironment } from '../../../scripts/parity/lib/database.mjs';

const slug='hoa-property-management';
const app='https://app.operatoros.net';
const privateRoute='/api/modules/'+slug+'/private-cases';
const polls='/api/modules/'+slug+'/advisory-polls';
const operational='/api/modules/'+slug+'/industry-operations';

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

test('HOA exact host exposes advisory polls only to unfenced officers and retains resident/vendor denial',async({page,request,browser,context})=>{
  test.setTimeout(100_000);
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const suffix=randomUUID();
  const names=Array.from({length:7},(_,index)=>index<5?'Synthetic Poll Officer '+(index+1):index===5?'Synthetic Poll Resident':'Synthetic Poll Vendor');
  const emails=names.map((_,index)=>'hoa-advisory-'+index+'-'+suffix+'@example.test');
  const password='Hoa-Advisory-Disposable-928!';
  for(const [index,email] of emails.entries()){
    const response=await request.post(apiUrl+'/v1/auth/register',{headers:{
      host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':'10.78.26.'+(88+index),
    },data:{email,password,name:names[index]}});
    expect(response.status(),await response.text()).toBe(202);
  }
  const pg=new Client({connectionString:database.url});
  const residentContext=await browser.newContext({viewport:{width:390,height:844}}),vendorContext=await browser.newContext({viewport:{width:390,height:844}});
  await pg.connect();
  let promoted=false;
  let moduleId:string|undefined;
  const permitted=new Set([rootUrl,app,'https://auth.operatoros.net']);
  try{
    for(const c of [context,residentContext,vendorContext])await c.route('**/*',route=>
      permitted.has(new URL(route.request().url()).origin)?route.continue():route.abort());
    const {rows}=await pg.query<{id:string;current_tenant_id:string;email:string}>('SELECT id,current_tenant_id,email FROM users WHERE email=ANY($1)',[emails]);
    expect(rows).toHaveLength(7);
    const actors=emails.map(email=>rows.find(row=>row.email===email)!);
    const tenant=actors[0].current_tenant_id;
    const found=await pg.query<{id:string;status:string}>(`SELECT id,status FROM modules
      WHERE slug=$1 AND base_url='/app/apps/hoa-property-management' AND archived_at IS NULL`,[slug]);
    expect(found.rows).toHaveLength(1);
    moduleId=found.rows[0].id;
    if(found.rows[0].status==='coming_soon'){
      const promotion=await pg.query("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon'",[moduleId]);
      promoted=promotion.rowCount===1;
    }
    await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES ($1,$2,'enabled','admin',false)",[tenant,moduleId]);
    for(const [index,actor] of actors.entries()){
      if(index>0){
        await pg.query('INSERT INTO tenant_users(tenant_id,user_id,role) VALUES ($1,$2,$3)',[tenant,actor.id,index<5?'admin':'member']);
        await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id=$2',[tenant,actor.id]);
      }
      // Restricted accounts are deliberately not granted HOA until their durable marker is set.
      if(index<5)await pg.query('INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES ($1,$2,$3,$4)',
        [tenant,actor.id,moduleId,index===0?'manager':'user']);
    }

    await page.setViewportSize({width:390,height:844});
    await login(page,rootUrl,emails[0],password);
    const unit=await requestJson(page,tenant,operational,'POST',{kind:'unit',status:'active',title:'Synthetic advisor test unit',
      data:{propertyName:'Synthetic Pines',unitCode:'P-1'}});
    expect(unit.status,JSON.stringify(unit.body)).toBe(201);
    const residentGrant=await requestJson(page,tenant,privateRoute+'/residency/'+unit.body.id+'/'+actors[5].id,'PUT',{active:true});
    const vendorRestriction=await requestJson(page,tenant,privateRoute+'/portal-only/'+actors[6].id,'PUT',{});
    expect(residentGrant.status,JSON.stringify(residentGrant.body)).toBe(200);
    expect(vendorRestriction.status,JSON.stringify(vendorRestriction.body)).toBe(200);
    for(const actor of actors.slice(5))await pg.query("INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES ($1,$2,$3,'user')",
      [tenant,actor.id,moduleId]);

    await page.goto(app+'/app/apps/'+slug);
    const access=await requestJson(page,tenant,polls+'/access');
    expect(access).toMatchObject({status:200,body:{enabled:true}});
    await page.getByRole('button',{name:'Officer advisory polls',exact:true}).click();
    await page.getByRole('button',{name:'Create advisory poll',exact:true}).click();
    const question='Which fictional maintenance window should this isolated test explore?';
    await page.getByLabel('Advisory question',{exact:true}).fill(question);
    await page.getByLabel('Choice 1',{exact:true}).fill('Weekday');
    await page.getByLabel('Choice 2',{exact:true}).fill('Weekend');
    for(const name of names.slice(0,5))await page.getByRole('checkbox',{name,exact:true}).check();
    await expect(page.getByRole('checkbox',{name:names[5],exact:true})).toHaveCount(0);
    await page.getByRole('checkbox',{name:/Advisory only. Choices/}).check();
    await page.getByRole('button',{name:'Open nonbinding poll',exact:true}).click();
    const questionRegion=page.getByRole('region',{name:'Selected advisory poll',exact:true});
    await expect(questionRegion).toContainText(question);
    const managerIndex=await requestJson(page,tenant,polls);
    expect(managerIndex.status).toBe(200);
    const pollId=managerIndex.body.polls.find((row:{question:string})=>row.question===question).id;

    const residentPage=await residentContext.newPage(),vendorPage=await vendorContext.newPage();
    await login(residentPage,rootUrl,emails[5],password);
    await login(vendorPage,rootUrl,emails[6],password);
    // A retained session and later tenant-role change cannot restore generic or officer access.
    await pg.query("UPDATE tenant_users SET role='admin' WHERE tenant_id=$1 AND user_id=$2",[tenant,actors[6].id]);
    for(const other of [residentPage,vendorPage]){
      const touched:string[]=[];
      other.on('request',req=>{const path=new URL(req.url()).pathname;if(path.startsWith(polls))touched.push(path);});
      await other.goto(app+'/app/apps/'+slug);
      await expect(other.getByRole('heading',{name:'Private concerns',exact:true})).toBeVisible();
      await expect(other.getByRole('button',{name:'Officer advisory polls',exact:true})).toHaveCount(0);
      expect(touched).toEqual([]);
      expect(await requestJson(other,tenant,polls+'/access')).toMatchObject({status:403});
      expect(await requestJson(other,tenant,polls+'/'+pollId)).toMatchObject({status:403});
      expect(await requestJson(other,tenant,operational)).toMatchObject({status:403,body:{code:'HOA_PORTAL_ONLY'}});
    }

    await page.getByRole('radio',{name:'Weekday',exact:true}).check();
    await page.getByRole('button',{name:'Submit advisory response',exact:true}).click();
    await expect(page.getByText('Your response is recorded.',{exact:true})).toBeVisible();
    await expect(page.getByRole('region',{name:'Aggregate advisory results',exact:true})).toHaveCount(0);
    await page.getByRole('checkbox',{name:/Close this advisory poll/}).check();
    await page.getByRole('button',{name:'Close nonbinding poll',exact:true}).click();
    await expect(page.getByRole('region',{name:'Aggregate advisory results',exact:true})).toContainText('Aggregate results are withheld');
    const closed=await requestJson(page,tenant,polls+'/'+pollId);
    expect(closed).toMatchObject({status:200,body:{poll:{status:'closed',result:{suppressed:true,counts:null}}}});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  }finally{
    await residentContext.close();await vendorContext.close();
    try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[moduleId]);}
    finally{await pg.end();}
  }
});
