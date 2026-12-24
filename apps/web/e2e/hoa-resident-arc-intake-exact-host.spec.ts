import {expect,test,type Page} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {signInToExactAppRoot} from './exact-host-sso';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';

const slug='hoa-property-management',app='https://app.operatoros.net',auth='https://auth.operatoros.net';
const workspace='/app/apps/'+slug;
const base='/api/modules/'+slug+'/resident-architectural-intake';
const ops='/api/modules/'+slug+'/industry-operations';
const privateCases='/api/modules/'+slug+'/private-cases';
const arc='/api/modules/'+slug+'/architectural-review';
async function api(page:Page,tenant:string,path:string,method='GET',body?:object){
 return page.evaluate(async ({tenant,path,method,body})=>{
  const response=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
   headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  return {status:response.status,body:await response.json(),cache:response.headers.get('cache-control')};
 },{tenant,path,method,body});
}
test('Signed resident request: current-unit intake, exact manager forwarding and revocation without approval or duplicate writes',async({page,request,browser,context})=>{
 test.setTimeout(160_000);
 const {database,apiUrl,rootUrl,webUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
 const tenant=process.env.OPERATOROS_HOA_ARC_RESIDENT_INTAKE_PILOT_TENANT_ID;
 expect(tenant).toMatch(/^[a-f0-9-]{36}$/);if(!tenant)throw Error('Dedicated pilot tenant required');
 expect(process.env.OPERATOROS_HOA_ARC_RESIDENT_INTAKE_ENABLED).toBe('1');
 const emails=['manager','resident','neighbor'].map(n=>'hoa-arc-intake-'+n+'-'+randomUUID()+'@example.test');
 const password='Synthetic-Arc-Intake-108!'+randomUUID();
 const pg=new Client({connectionString:database.url});
 const residentContext=await browser.newContext({viewport:{width:390,height:844},ignoreHTTPSErrors:true,serviceWorkers:'block'});
 const neighborContext=await browser.newContext({viewport:{width:390,height:844},ignoreHTTPSErrors:true,serviceWorkers:'block'});
 let promoted:string|undefined,connected=false;
 try{
  const permitted=new Set([rootUrl,auth,app]);
  const addresses=['10.83.85.41','10.83.85.42','10.83.85.43'];
  for(const [i,c] of [context,residentContext,neighborContext].entries())await c.route('**/*',route=>{
   const req=route.request();if(!permitted.has(new URL(req.url()).origin))return route.abort();
   return route.continue({headers:{...req.headers(),'x-forwarded-for':addresses[i]}});
  });
  for(const [i,email] of emails.entries()){
   const response=await request.post(apiUrl+'/v1/auth/register',{headers:{host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net',
    'x-forwarded-proto':'https','x-forwarded-for':addresses[i]},data:{email,password,name:'Synthetic architectural intake '+i}});
   expect(response.status(),await response.text()).toBe(202);
  }
  await pg.connect();connected=true;
  const identities=await pg.query<{id:string;email:string;home:string}>('SELECT id,email,current_tenant_id AS home FROM users WHERE email=ANY($1)',[emails]);
  expect(identities.rows).toHaveLength(3);
  const [manager,resident,neighbor]=emails.map(email=>identities.rows.find(r=>r.email===email)!);
  const modules=await pg.query<{id:string;status:string}>('SELECT id,status FROM modules WHERE slug=$1 AND base_url=$2 AND archived_at IS NULL',[slug,workspace]);
  expect(modules.rows).toHaveLength(1);const mod=modules.rows[0];
  if(mod.status==='coming_soon'){
   const result=await pg.query<{id:string}>("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon' RETURNING id",[mod.id]);
   promoted=result.rows[0]?.id;expect(promoted).toBe(mod.id);
  }else expect(['live','active','beta']).toContain(mod.status);
  await pg.query("INSERT INTO tenants(id,name,slug,type,owner_user_id,status) VALUES($1,'Synthetic association',$2,'company',$3,'active')",[tenant,'hoa-arc-fixture-'+tenant,manager.id]);
  await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'owner'),($1,$3,'member'),($1,$4,'member')",[tenant,manager.id,resident.id,neighbor.id]);
  await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id=ANY($2)',[tenant,[manager.id,resident.id,neighbor.id]]);
  await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES($1,$2,'enabled','admin',true)",[tenant,mod.id]);
  await page.setViewportSize({width:1440,height:900});await signInToExactAppRoot(page,rootUrl,emails[0],password);
  async function unit(name:string){
   const result=await api(page,tenant,ops,'POST',{kind:'unit',status:'active',title:name,data:{propertyName:'Synthetic property',unitCode:name}});
   expect(result.status,JSON.stringify(result.body)).toBe(201);return result.body as {id:string;version:number};
  }
  const first=await unit('OWN-1'),others=await unit('OTHER-2');
  const grant=(u:string,person:string,active:boolean)=>api(page,tenant,privateCases+'/residency/'+u+'/'+person,'PUT',{active});
  expect((await grant(first.id,resident.id,true)).status).toBe(200);
  expect((await grant(others.id,neighbor.id,true)).status).toBe(200);
  const rpage=await residentContext.newPage();await signInToExactAppRoot(rpage,rootUrl,emails[1],password);
  await rpage.goto(app+workspace);const desk=rpage.getByRole('region',{name:'Private architectural request intake'});
  await expect(desk.getByRole('heading',{name:'Request a property change'})).toBeVisible();
  const units=desk.getByLabel('Architectural request unit');
  await expect(units.locator('option')).toHaveCount(2);
  await expect(units.locator('option', {hasText:'OTHER-2'})).toHaveCount(0);
  expect((await api(rpage,tenant,base+'/'+randomUUID(),'PUT',{unitId:others.id,unitVersion:others.version,title:'Forbidden change',summary:'Another resident unit must not be available.',confirmed:true})).status).toBe(404);
  expect((await api(rpage,tenant,ops)).status).toBe(403);
  expect((await api(rpage,tenant,base+'/queue')).status).toBe(403);
  const title='Synthetic porch change',summary='Add a fictional covered porch on my selected unit for an internal review.';
  await units.selectOption(first.id);await desk.getByLabel('Proposed change title').fill(title);await desk.getByLabel('Proposed change details').fill(summary);
  await desk.getByRole('checkbox').check();
  let submittedId='',puts=0;
  await rpage.route(new RegExp(app+base+'/[a-f0-9-]{36}$'),async rt=>{
   if(rt.request().method()!=='PUT')return rt.fallback();
   puts++;const pathname=new URL(rt.request().url()).pathname;submittedId=pathname.split('/').at(-1)!;
   const response=await rt.fetch({url:webUrl+pathname,maxRedirects:0,headers:{...await rt.request().allHeaders(),
    host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':addresses[1]}});
   expect(response.status()).toBe(201);await rt.abort('failed');
  },{times:1});
  await desk.getByRole('button',{name:'Submit private architectural request'}).click();
  await expect(desk.getByText(/Exact architectural request received/)).toBeVisible();expect(puts).toBe(1);expect(submittedId).toMatch(/^[a-f0-9-]{36}$/);
  const mine=await api(rpage,tenant,base+'/mine');expect(mine).toMatchObject({status:200,cache:'private, no-store'});
  expect(mine.body.requests).toHaveLength(1);expect(mine.body.requests[0]).toMatchObject({id:submittedId,title,summary,version:1,status:'received'});
  expect(JSON.stringify(mine.body)).not.toMatch(/membershipId|grantEpoch|principalEpoch|moduleGrantKey|convertedBy|digest/);
  expect((await api(rpage,tenant,base+'/'+submittedId,'PUT',{unitId:first.id,unitVersion:first.version,title,summary:'A changed replay must never overwrite the original.',confirmed:true})).status).toBe(409);
  expect((await api(rpage,tenant,base+'/'+submittedId+'/forward','PUT',{expectedVersion:1,digest:'0'.repeat(64),confirmed:true})).status).toBe(403);
  await rpage.reload();await expect(desk.getByRole('region',{name:'My architectural request receipts'}).getByText(title,{exact:true})).toBeVisible();
  expect(await rpage.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  const npage=await neighborContext.newPage();await signInToExactAppRoot(npage,rootUrl,emails[2],password);await npage.goto(app+workspace);
  expect((await api(npage,tenant,base+'/'+submittedId)).status).toBe(404);
  const neighborList=await api(npage,tenant,base+'/mine');expect(neighborList.status).toBe(200);expect(neighborList.body.requests).toEqual([]);
  expect(JSON.stringify(neighborList.body)).not.toContain(title);
  expect([403,404]).toContain((await api(rpage,neighbor.home,base+'/'+submittedId)).status);
  const before=await pg.query('SELECT case_id FROM hoa_arc_cases WHERE tenant_id=$1 AND case_id=$2',[tenant,submittedId]);expect(before.rowCount).toBe(0);
  await page.goto(app+workspace);const nav=page.getByRole('navigation',{name:'Property workspaces',exact:true});await expect(nav).toBeVisible();
  const more=nav.getByRole('button',{name:'More property tools',expanded:false});if(await more.isVisible())await more.click();
  await page.getByRole('button',{name:'Architectural review',exact:true}).click();
  const staff=page.getByRole('region',{name:'Resident architectural intake queue'});
  await expect(staff.getByLabel('Review resident architectural request').locator('option',{hasText:title})).toHaveCount(1);
  await staff.getByLabel('Review resident architectural request').selectOption(submittedId);
  const selected=staff.getByRole('region',{name:'Reviewed resident architectural submission'});await expect(selected.getByText(summary,{exact:true})).toBeVisible();
  const exact=await api(page,tenant,base+'/'+submittedId);expect(exact.body.canForward).toBe(true);
  expect((await api(page,tenant,base+'/'+submittedId+'/forward','PUT',{expectedVersion:1,digest:'0'.repeat(64),confirmed:true})).status).toBe(409);
  await selected.getByRole('checkbox').check();let forwards=0;
  await page.route(app+base+'/'+submittedId+'/forward',async rt=>{
   if(rt.request().method()!=='PUT')return rt.fallback();
   forwards++;const response=await rt.fetch({url:webUrl+base+'/'+submittedId+'/forward',maxRedirects:0,headers:{...await rt.request().allHeaders(),
    host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':addresses[0]}});
   expect(response.status()).toBe(200);await rt.abort('failed');
  },{times:1});
  await selected.getByRole('button',{name:'Forward as internal draft'}).click();
  await expect(staff.getByText(/Exact request forwarded as an unassigned internal draft/)).toBeVisible();expect(forwards).toBe(1);
  const native=await api(page,tenant,arc+'/'+submittedId);
  expect(native).toMatchObject({status:200,body:{current:{id:submittedId,title,summary,unitId:first.id,revision:1,status:'unassigned',reviewerId:null,outcome:null}}});
  const rows=await pg.query('SELECT c.author_id,c.unit_id,c.title,p.revision,p.summary,p.reviewer_id,p.outcome,p.decided_at FROM hoa_arc_cases c JOIN hoa_arc_packets p USING(tenant_id,case_id) WHERE c.tenant_id=$1 AND c.case_id=$2',[tenant,submittedId]);
  expect(rows.rows).toEqual([{author_id:manager.id,unit_id:first.id,title,revision:1,summary,reviewer_id:null,outcome:null,decided_at:null}]);
  const receipts=await pg.query("SELECT id,version,status FROM module_workflow_items WHERE tenant_id=$1 AND item_type='private_hoa_arc_resident_intake_v1'",[tenant]);
  expect(receipts.rows).toEqual([{id:submittedId,version:2,status:'forwarded'}]);
  expect((await api(rpage,tenant,arc+'/'+submittedId)).status).toBe(403);
  await desk.getByRole('button',{name:'Refresh architectural intake'}).click();
  await expect(desk.getByText(/Forwarded for internal committee review/)).toBeVisible();
  expect((await grant(first.id,resident.id,false)).status).toBe(200);
  expect((await api(rpage,tenant,base+'/'+submittedId)).status).toBe(404);
  await desk.getByRole('button',{name:'Refresh architectural intake'}).click();
  await expect(desk.getByText(title,{exact:true})).toHaveCount(0);
  expect((await grant(first.id,resident.id,true)).status).toBe(200);
  expect((await api(rpage,tenant,base+'/'+submittedId)).status).toBe(404);
  expect((await api(page,tenant,base+'/'+submittedId+'/forward','PUT',{expectedVersion:1,digest:exact.body.digest,confirmed:true})).status).toBe(404);
  expect((await api(page,tenant,arc+'/'+submittedId)).body.current.summary).toBe(summary);
 }finally{
  await Promise.allSettled([residentContext.close(),neighborContext.close(),(async()=>{
   if(connected){try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}finally{await pg.end();}}
  })()]);
 }
});
