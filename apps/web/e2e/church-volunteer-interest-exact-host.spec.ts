import {expect,test,type Page} from '@playwright/test';
import {signInToExactAppRoot} from './exact-host-sso';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';
const app='https://app.operatoros.net',auth='https://auth.operatoros.net',slug='church-ops';
const operations='/api/modules/'+slug+'/industry-operations',interest=operations+'/volunteer-interest';
const kind='industry_v1:private_adult_volunteer_interest';
const consentEdition='adult-volunteer-interest-v1';
async function api(page:Page,tenant:string,path:string,method='GET',body?:object){
 return page.evaluate(async({tenant,path,method,body})=>{
  const r=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
   headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  return {status:r.status,body:await r.json(),cache:r.headers.get('cache-control')};
 },{tenant,path,method,body});
}
test('Adult Church interest follows exact signed consent to a coordinator-linked roster review without granting work',async({page,request,browser,context})=>{
 test.setTimeout(150_000);
 const {database,apiUrl,rootUrl,webUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
 const tenant=process.env.OPERATOROS_CH_VOLUNTEER_INTEREST_PILOT_TENANT_ID;
 expect(tenant).toMatch(/^[a-f0-9-]{36}$/);if(!tenant)throw Error('Dedicated pilot only');
 expect(process.env.OPERATOROS_CH_VOLUNTEER_INTEREST_ENABLED).toBe('1');
 const emails=['manager','adult','neighbor'].map(n=>'ch-interest-'+n+'-'+randomUUID()+'@example.test');
 const password='Synthetic-Church-Interest-108!'+randomUUID();
 const pg=new Client({connectionString:database.url}),phone=await browser.newContext({viewport:{width:390,height:844},ignoreHTTPSErrors:true,serviceWorkers:'block'}),
 neighborCtx=await browser.newContext({viewport:{width:390,height:844},ignoreHTTPSErrors:true,serviceWorkers:'block'});
 let promoted:string|undefined,connected=false;
 try{
  const permitted=new Set([rootUrl,auth,app]);
  for(const [i,c] of [context,phone,neighborCtx].entries())await c.route('**/*',route=>{
   const req=route.request();if(!permitted.has(new URL(req.url()).origin))return route.abort();
   return route.continue({headers:{...req.headers(),'x-forwarded-for':'10.78.67.'+String(31+i)}});
  });
  for(const [i,email] of emails.entries()){
   const r=await request.post(apiUrl+'/v1/auth/register',{headers:{host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net',
    'x-forwarded-proto':'https','x-forwarded-for':'10.78.68.'+String(31+i)},data:{email,password,name:'Synthetic adult interest '+i}});
   expect(r.status(),await r.text()).toBe(202);
  }
  await pg.connect();connected=true;
  const u=await pg.query<{id:string;email:string;home:string}>('SELECT id,email,current_tenant_id AS home FROM users WHERE email=ANY($1)',[emails]);
  expect(u.rows).toHaveLength(3);const [manager,adult,neighbor]=emails.map(email=>u.rows.find(row=>row.email===email)!);
  const modules=await pg.query<{id:string;status:string}>('SELECT id,status FROM modules WHERE slug=$1 AND archived_at IS NULL',[slug]);
  expect(modules.rows).toHaveLength(1);const mod=modules.rows[0];
  if(mod.status==='coming_soon'){
   const r=await pg.query<{id:string}>("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon' RETURNING id",[mod.id]);
   promoted=r.rows[0]?.id;expect(promoted).toBe(mod.id);
  }else expect(['live','active','beta']).toContain(mod.status);
  await pg.query("INSERT INTO tenants(id,name,slug,type,owner_user_id,status) VALUES($1,'Synthetic Church adult interest',$2,'company',$3,'active')",[tenant,'church-interest-fixture-'+tenant,manager.id]);
  await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'owner'),($1,$3,'member'),($1,$4,'member')",[tenant,manager.id,adult.id,neighbor.id]);
  await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id=ANY($2)',[tenant,[manager.id,adult.id,neighbor.id]]);
  await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES($1,$2,'enabled','admin',false)",[tenant,mod.id]);
  await pg.query("INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES($1,$2,$3,'manager')",[tenant,manager.id,mod.id]);
  await page.setViewportSize({width:1440,height:900});
  await signInToExactAppRoot(page,rootUrl,emails[0],password);
  const volunteer=await phone.newPage(),other=await neighborCtx.newPage();
  await signInToExactAppRoot(volunteer,rootUrl,emails[1],password);await signInToExactAppRoot(other,rootUrl,emails[2],password);
  expect(await api(volunteer,tenant,interest+'/availability')).toMatchObject({status:200,body:{tenantId:tenant,accountId:adult.id,enabled:true}});
  expect(await api(volunteer,adult.home,interest+'/availability')).toMatchObject({status:200,body:{tenantId:adult.home,accountId:adult.id,enabled:false}});
  expect((await api(volunteer,adult.home,interest)).status).toBe(404);
  expect((await api(volunteer,tenant,operations)).status).toBe(403);
  expect((await api(volunteer,tenant,interest+'/admin')).status).toBe(403);
  const template={requestId:randomUUID(),interest:'service-setup',consentEdition,adultAttested:true,consentConfirmed:true};
  expect((await api(volunteer,tenant,interest,'POST',{...template,adultAttested:false})).status).toBe(400);
  expect((await api(volunteer,tenant,interest,'POST',{...template,consentConfirmed:false})).status).toBe(400);
  expect((await api(volunteer,tenant,interest,'POST',{...template,roleNotes:'unapproved free text'})).status).toBe(400);
  await volunteer.goto(app+'/app');
  const entry=volunteer.getByRole('region',{name:'Adult volunteer interest',exact:true});
  await expect(entry.getByRole('link',{name:'Open adult volunteer interest'})).toBeVisible();
  await entry.getByRole('link').click();
  await expect(volunteer.getByRole('heading',{name:'Adult volunteer interest',exact:true})).toBeVisible();
  const own=volunteer.getByRole('region',{name:'My adult volunteer interest'});
  await expect(own.getByRole('button',{name:'Check my volunteer interest'})).toBeVisible({timeout:15_000});
  await own.getByRole('button',{name:'Check my volunteer interest'}).click();
  await own.getByLabel('Area of interest').selectOption('service-setup');
  await expect(own.getByRole('button',{name:'Submit adult interest'})).toBeDisabled();
  await own.getByLabel('I am at least 18 years old.').check();
  await expect(own.getByRole('button',{name:'Submit adult interest'})).toBeDisabled();
  await own.getByLabel(/I consent to this organization/).check();
  let submits=0;
  await volunteer.route(app+interest,async route=>{
   if(route.request().method()!=='POST')return route.continue();
   submits++;
   const r=await route.fetch({url:webUrl+interest,maxRedirects:0,headers:{...await route.request().allHeaders(),
    host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});
   expect(r.status(),await r.text()).toBe(201);await route.abort('failed');
  },{times:1});
  await own.getByRole('button',{name:'Submit adult interest'}).click();
  await expect(own.getByRole('status')).toContainText('Awaiting coordinator review. Receipt');
  expect(submits).toBe(1);
  const first=await api(volunteer,tenant,interest);
  expect(first).toMatchObject({status:200,cache:'private, no-store',body:{tenantId:tenant,accountId:adult.id,canSubmit:false,requests:[{interest:'service-setup',state:'pending',version:1}]}});
  const row=first.body.requests[0];
  expect(JSON.stringify(row)).not.toContain(adult.id);expect(JSON.stringify(row)).not.toContain(emails[1]);
  expect((await api(volunteer,tenant,interest,'POST',{...template,requestId:row.requestId})).status).toBe(200);
  expect((await api(volunteer,tenant,interest,'POST',{...template,requestId:row.requestId,interest:'general'})).status).toBe(409);
  expect((await api(volunteer,tenant,interest,'POST',template)).status).toBe(409);
  expect((await api(other,tenant,interest)).body.requests).toEqual([]);
  expect((await api(other,tenant,interest+'/withdraw','POST',{requestId:row.id,expectedVersion:1,confirmed:true})).status).toBe(404);
  expect((await api(other,neighbor.home,interest)).status).toBe(404);
  expect(await volunteer.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  const initialReview=await api(page,tenant,interest+'/admin');
  expect(initialReview.body.requests).toEqual([expect.objectContaining({id:row.id,accountId:adult.id,linked:null,canAccept:false})]);
  expect((await api(page,tenant,interest+'/admin','POST',{action:'accept',requestId:row.id,expectedVersion:1,confirmed:true,
   evidence:{linkId:randomUUID(),linkVersion:1,rosterId:randomUUID(),rosterVersion:1}})).status).toBe(409);
  const roster=await api(page,tenant,operations,'POST',{kind:'volunteer',title:'Synthetic exact roster',data:{team:'Service',roleNotes:'Private roster note'}});
  expect(roster.status,JSON.stringify(roster.body)).toBe(201);
  const linked=await api(page,tenant,operations+'/volunteer-self/link','POST',{action:'link',userId:adult.id,volunteerId:roster.body.id});
  expect(linked).toMatchObject({status:200,body:{linked:true}});
  const snap=async()=>(await pg.query("SELECT id,item_type,status,version,data FROM module_workflow_items WHERE tenant_id=$1 AND item_type<>$2 ORDER BY id",[tenant,kind])).rows;
  const before=await snap();
  await page.goto(app+'/app/apps/'+slug);
  await page.getByRole('button',{name:/^Volunteer roster/}).click();
  const desk=page.getByRole('region',{name:'Coordinator adult volunteer interests'});
  await desk.getByRole('button',{name:'Load current volunteer interests'}).click();
  await expect(desk.getByText(/Existing roster link: Synthetic exact roster/)).toBeVisible();
  await expect(desk.getByText(/Private roster note/)).toHaveCount(0);
  await desk.getByRole('button',{name:'Review exact interest'}).click();
  await expect(desk.getByRole('button',{name:'Accept exact interest for follow-up'})).toBeDisabled();
  await desk.getByRole('checkbox').check();
  let decisions=0;
  await page.route(app+interest+'/admin',async route=>{
   if(route.request().method()!=='POST')return route.continue();
   decisions++;
   const r=await route.fetch({url:webUrl+interest+'/admin',maxRedirects:0,headers:{...await route.request().allHeaders(),
    host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});
   expect(r.status(),await r.text()).toBe(200);await route.abort('failed');
  },{times:1});
  await desk.getByRole('button',{name:'Accept exact interest for follow-up'}).click();
  await expect(desk.getByRole('status')).toContainText('Interest accepted for roster follow-up. Receipt');
  expect(decisions).toBe(1);expect(await snap()).toEqual(before);
  const accepted=await api(volunteer,tenant,interest);
  expect(accepted.body.requests[0]).toMatchObject({id:row.id,state:'accepted',version:2});
  expect(JSON.stringify(accepted.body.requests[0])).not.toContain(roster.body.id);
  const ordinary=await api(page,tenant,operations);expect(JSON.stringify(ordinary.body)).not.toContain(row.id);
  expect((await api(page,tenant,operations+'/'+row.id,'PATCH',{expectedVersion:2,status:'active'})).status).toBe(404);
  const removed=await api(page,tenant,operations+'/volunteer-self/link','POST',{action:'revoke',userId:adult.id,volunteerId:roster.body.id});
  expect(removed.status).toBe(200);
  await volunteer.reload();await own.getByRole('button',{name:'Check my volunteer interest'}).click();
  await expect(own.getByText(/Roster link changed; coordinator review required/)).toBeVisible();
  await own.getByRole('button',{name:'Review withdrawal'}).click();
  await own.getByLabel('Withdraw my consent for this exact interest request.').check();
  await own.getByRole('button',{name:'Withdraw exact consent'}).click();
  await expect(own.getByRole('status')).toContainText('Consent withdrawn. Receipt');
  expect((await api(page,tenant,interest+'/admin')).body.requests).toEqual([]);
  expect((await api(volunteer,tenant,interest)).body.requests[0]).toMatchObject({state:'withdrawn',version:3});
  const old=await pg.query<{data:Record<string,unknown>}>('SELECT data FROM module_workflow_items WHERE id=$1',[row.id]);
  expect(old.rows[0].data).toMatchObject({decisionAction:'accept',rosterId:roster.body.id,adultAttested:true,consentConfirmed:true});
  const second=await api(volunteer,tenant,interest,'POST',{...template,requestId:randomUUID()});expect(second.status).toBe(201);
  const id2=second.body.request.id;
  await pg.query('DELETE FROM tenant_users WHERE tenant_id=$1 AND user_id=$2',[tenant,adult.id]);
  expect((await api(volunteer,tenant,interest)).status).toBe(404);
  await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'member')",[tenant,adult.id]);
  expect((await api(volunteer,tenant,interest)).body.requests).toEqual([]);
  expect((await api(page,tenant,interest+'/admin?requestId='+id2)).status).toBe(404);
  expect((await api(volunteer,tenant,interest+'/withdraw','POST',{requestId:id2,expectedVersion:1,confirmed:true})).status).toBe(404);
  const count=await pg.query<{n:number}>('SELECT count(*)::int n FROM module_workflow_items WHERE tenant_id=$1 AND item_type=$2',[tenant,kind]);
  expect(count.rows[0].n).toBe(2);
 }finally{
  try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}
  finally{if(connected)await pg.end();await phone.close();await neighborCtx.close();}
 }
});
