import {expect,test,type Page} from '@playwright/test';
import {signInToExactAppRoot} from './exact-host-sso';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';

const slug='pet-service-manager',app='https://app.operatoros.net',auth='https://auth.operatoros.net';
const workspace='/app/apps/'+slug,operations='/api/modules/'+slug+'/industry-operations';
const reports=operations+'/owner-reports',timing=operations+'/owner-timing';
type Row={id:string;status:string;version:number;data:Record<string,unknown>};
async function sameOrigin(page:Page,tenant:string,path:string,method='GET',payload?:object){
 return page.evaluate(async({tenant,path,method,payload})=>{
  const res=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
   headers:{'X-Tenant-Id':tenant,...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{})});
  return {status:res.status,body:await res.json(),cache:res.headers.get('cache-control')};
 },{tenant,path,method,payload});
}
test('Pet household entry discovers only separately granted current report and timing scopes from signed phone workspace',async({page,request,browser,context})=>{
 test.setTimeout(150_000);
 const {database,apiUrl,rootUrl,webUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
 const tenant=process.env.OPERATOROS_PET_OWNER_REPORT_PILOT_TENANT_ID;
 expect(tenant).toMatch(/^[a-f0-9-]{36}$/);if(!tenant)throw Error('Dedicated pilot tenant required');
 expect(process.env.OPERATOROS_PET_OWNER_REPORT_PORTAL_ENABLED).toBe('1');
 expect(process.env.OPERATOROS_PET_OWNER_TIMING_REQUEST_ENABLED).toBe('1');
 expect(process.env.OPERATOROS_PET_OWNER_TIMING_PILOT_TENANT_ID).toBe(tenant);
 const emails=['manager','owner-a','owner-b'].map(name=>'pet-portal-'+name+'-'+randomUUID()+'@example.test');
 const password='Synthetic-Pet-Portal-108!'+randomUUID(),staff='Synthetic care manager';
 const expected='Practiced settling calmly today.';
 const privateMarkers=['PRIVATE HOUSEHOLD HANDOFF','PRIVATE HANDLING','PRIVATE STAFF LOCATION','PRIVATE INSTRUCTIONS','PRIVATE FOLLOWUP','ANOTHER HOUSEHOLD REPORT'];
 const pg=new Client({connectionString:database.url});
 const ownerContext=await browser.newContext({viewport:{width:390,height:844},ignoreHTTPSErrors:true,serviceWorkers:'block'});
 const otherContext=await browser.newContext({viewport:{width:390,height:844},ignoreHTTPSErrors:true,serviceWorkers:'block'});
 let promoted:string|undefined,connected=false;
 try{
  const permitted=new Set([rootUrl,auth,app]);
  for(const [i,c] of [context,ownerContext,otherContext].entries())await c.route('**/*',route=>{
   const req=route.request();
   if(!permitted.has(new URL(req.url()).origin))return route.abort();
   return route.continue({headers:{...req.headers(),'x-forwarded-for':'10.77.36.'+String(31+i)}});
  });
  for(const [i,email] of emails.entries()){
   const res=await request.post(apiUrl+'/v1/auth/register',{headers:{host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net',
    'x-forwarded-proto':'https','x-forwarded-for':'10.77.37.'+String(31+i)},data:{email,password,name:i===0?staff:'Synthetic household viewer '+i}});
   expect(res.status(),await res.text()).toBe(202);
  }
  await pg.connect();connected=true;
  const identities=await pg.query<{id:string;email:string;home:string}>('SELECT id,email,current_tenant_id AS home FROM users WHERE email=ANY($1)',[emails]);
  expect(identities.rows).toHaveLength(3);
  const [manager,owner,other]=emails.map(email=>identities.rows.find(r=>r.email===email)!);
  const modules=await pg.query<{id:string;status:string}>('SELECT id,status FROM modules WHERE slug=$1 AND base_url=$2 AND archived_at IS NULL',[slug,workspace]);
  expect(modules.rows).toHaveLength(1);const module=modules.rows[0];
  if(module.status==='coming_soon'){
   const change=await pg.query<{id:string}>("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon' RETURNING id",[module.id]);
   promoted=change.rows[0]?.id;expect(promoted).toBe(module.id);
  }else expect(['live','active','beta']).toContain(module.status);
  await pg.query("INSERT INTO tenants(id,name,slug,type,owner_user_id,status) VALUES($1,'Synthetic Pet office',$2,'company',$3,'active')",[tenant,'pet-portal-fixture-'+tenant,manager.id]);
  await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'owner'),($1,$3,'viewer'),($1,$4,'viewer')",[tenant,manager.id,owner.id,other.id]);
  await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id=ANY($2)',[tenant,[manager.id,owner.id,other.id]]);
  await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES($1,$2,'enabled','admin',true)",[tenant,module.id]);
  await pg.query("INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES($1,$2,$3,'manager'),($1,$4,$3,'none'),($1,$5,$3,'none')",[tenant,manager.id,module.id,owner.id,other.id]);

  await page.setViewportSize({width:1440,height:900});
  await signInToExactAppRoot(page,rootUrl,emails[0],password);
  // The same actual manager's own non-pilot organization gets no feature
  // access, but the availability read resolves normally instead of producing 404.
  await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES($1,$2,'enabled','admin',true) ON CONFLICT(tenant_id,module_id) DO UPDATE SET status='enabled',allow_all_members=true",[manager.home,module.id]);
  expect(await sameOrigin(page,manager.home,reports+'/admin/availability')).toMatchObject({status:200,body:{tenantId:manager.home,enabled:false}});
  const post=async(kind:string,title:string,data:object)=>{
   const res=await sameOrigin(page,tenant,operations,'POST',{kind,title,data});expect(res.status,JSON.stringify(res.body)).toBe(201);return res.body as Row;
  };
  const date=new Date(Date.now()+7*86_400_000).toISOString().slice(0,10);
  const qualification=await post('worker_qualification',staff,{workerId:manager.id,effectiveFrom:new Date().toISOString().slice(0,10),validThrough:date});
  async function setup(name:string,summary:string,startTime:string){
   const house=await post('household',name+' household',{handoff:privateMarkers[0]});
   const pet=await post('pet_profile',name,{householdId:house.id,species:'Dog',handling:privateMarkers[1]});
   const pack=await post('visit_package',name+' visit credits',{petId:pet.id,credits:3,noShowPolicy:'release'});
   const booked=await post('service_booking',name+' training visit',{petId:pet.id,date,startTime,duration:30,staff,
    location:privateMarkers[2],instruction:privateMarkers[3],followUp:'',workerQualificationId:qualification.id,packageId:pack.id});
   const entered=await sameOrigin(page,tenant,operations+'/'+booked.id,'PATCH',{status:'arrived',expectedVersion:booked.version});
   expect(entered.status,JSON.stringify(entered.body)).toBe(200);
   const arrived=entered.body as Row;
   const completed=await sameOrigin(page,tenant,operations+'/'+booked.id,'PATCH',{status:'completed',expectedVersion:arrived.version,
    data:{...arrived.data,followUp:privateMarkers[4],careOutcome:'as_planned',ownerSummary:summary}});
   expect(completed.status,JSON.stringify(completed.body)).toBe(200);
   return {house,pet,pack,visit:completed.body as Row};
  }
  const first=await setup('Moss',expected,'09:00');
  const pair=(entry:typeof first,recipientId:string)=>({householdId:entry.house.id,householdVersion:entry.house.version,
   petId:entry.pet.id,petVersion:entry.pet.version,visitId:entry.visit.id,visitVersion:entry.visit.version,recipientId});
  const source=pair(first,owner.id);
  const reviewPath=(selection:typeof source)=>reports+'/admin?'+new URLSearchParams(Object.entries(selection).map(([k,v])=>[k,String(v)]));
  const review=await sameOrigin(page,tenant,reviewPath(source));expect(review.status,JSON.stringify(review.body)).toBe(200);
  expect(review.body).toMatchObject({state:'available',recipient:{userId:owner.id},report:{petName:'Moss',summary:expected}});
  const releaseCommand={action:'release',...source,membershipId:review.body.recipient.membershipId,
   accessId:review.body.recipient.accessId,reportDigest:review.body.reportDigest,confirmed:true};

  const customer=await ownerContext.newPage(),neighbor=await otherContext.newPage();
  await signInToExactAppRoot(customer,rootUrl,emails[1],password);
  await signInToExactAppRoot(neighbor,rootUrl,emails[2],password);
  const entry=(p:Page)=>p.getByRole('region',{name:'My household pet services'});
  const reportLink=(p:Page)=>entry(p).getByRole('link',{name:'Open my pet visit reports'});
  const timingLink=(p:Page)=>entry(p).getByRole('link',{name:'Open my pet timing requests'});
  expect(await sameOrigin(customer,tenant,reports+'?entry=1')).toMatchObject({status:200,body:{tenantId:tenant,recipientId:owner.id,active:0,attention:0,pending:0}});
  expect(await sameOrigin(customer,tenant,timing+'?entry=1')).toMatchObject({status:200,body:{tenantId:tenant,recipientId:owner.id,active:0,attention:0,pending:0}});
  await expect(entry(customer)).toHaveCount(0);

  // Actual manager issues only a completed report first.
  await page.goto(app+workspace);
  const desk=page.getByRole('region',{name:'Private household report release',exact:true});
  await expect(desk).toBeVisible();
  await desk.getByLabel('Completed visit').selectOption(first.visit.id);
  await desk.getByLabel('Existing household account user ID').fill(owner.id);
  await desk.getByRole('button',{name:'Check recipient and report'}).click();
  await desk.getByRole('checkbox').check();
  await desk.getByRole('button',{name:'Release exact report'}).click();
  await expect(desk.getByRole('status')).toContainText('Exact report is available');
  const issued=await sameOrigin(page,tenant,reviewPath(source));expect(issued.body.state).toBe('released');
  const releaseId=issued.body.release.id;
  const booked=await post('service_booking','Moss next visit',{petId:first.pet.id,date,startTime:'13:00',duration:30,staff,
   location:privateMarkers[2],instruction:privateMarkers[3],followUp:'',workerQualificationId:qualification.id,packageId:first.pack.id});
  const timingPair=pair({...first,visit:booked},owner.id);
  const reviewTiming=timing+'/admin?'+new URLSearchParams(Object.entries(timingPair).map(([k,v])=>[k,String(v)]));
  const available=await sameOrigin(page,tenant,reviewTiming);expect(available.body.state).toBe('available');
  const grant={action:'grant',...timingPair,membershipId:available.body.recipient.membershipId,accessId:available.body.recipient.accessId,
   sourceDigest:available.body.sourceDigest,confirmed:true};
  await customer.goto(app+'/app');
  await expect(reportLink(customer)).toBeVisible();await expect(timingLink(customer)).toHaveCount(0);
  await expect(entry(customer)).toContainText('1 awaiting your acknowledgment');
  expect(await sameOrigin(customer,tenant,reports+'?entry=1')).toMatchObject({status:200,body:{active:1,attention:1,pending:0},cache:expect.stringContaining('no-store')});
  expect((await sameOrigin(customer,tenant,reports+'?entry=1')).body).toEqual({tenantId:tenant,recipientId:owner.id,active:1,attention:1,pending:0});
  await neighbor.reload();
  expect(await sameOrigin(neighbor,tenant,reports+'?entry=1')).toMatchObject({status:200,body:{active:0,attention:0,pending:0}});
  await expect(entry(neighbor)).toHaveCount(0);
  expect((await sameOrigin(customer,tenant,operations)).status).toBe(403);
  // Recipient route deliberately returns 404 (does not disclose missing or wrong role scope).
  expect((await sameOrigin(page,tenant,reports+'?entry=1')).status).toBe(404);
  expect((await sameOrigin(customer,owner.home,reports+'?entry=1')).status).toBe(404);
  expect((await sameOrigin(customer,tenant,reports+'?entry=1&tenantId='+tenant)).status).toBe(400);

  // Separate timing grant never follows from report authorization.
  const granted=await sameOrigin(page,tenant,timing+'/admin','POST',grant);expect(granted.status,JSON.stringify(granted.body)).toBe(200);
  const grantId=granted.body.grantId;
  await customer.reload();await expect(reportLink(customer)).toBeVisible();await expect(timingLink(customer)).toBeVisible();
  await expect(entry(customer)).toContainText('1 available to request');
  expect((await sameOrigin(customer,tenant,timing+'?entry=1')).body).toEqual({tenantId:tenant,recipientId:owner.id,active:1,attention:1,pending:0});
  expect((await sameOrigin(neighbor,tenant,timing+'?entry=1')).body.active).toBe(0);
  await expect(entry(neighbor)).toHaveCount(0);
  await expect(entry(customer)).not.toContainText(expected);
  await expect(entry(customer)).not.toContainText('Moss');
  expect(await customer.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);

  await reportLink(customer).click();await expect(customer.getByRole('heading',{name:'My pet visit reports'})).toBeVisible();
  await expect(timingLink(customer)).toBeVisible();await expect(reportLink(customer)).toHaveCount(0);
  await customer.getByRole('button',{name:'Load my reports'}).click();await expect(customer.getByText(expected,{exact:true})).toBeVisible();
  await timingLink(customer).click();await expect(customer.getByRole('heading',{name:'My pet visit timing requests'})).toBeVisible();
  await expect(reportLink(customer)).toBeVisible();await expect(timingLink(customer)).toHaveCount(0);
  await customer.getByRole('button',{name:'Load my timing authorizations'}).click();
  const card=customer.getByRole('article',{name:'Timing request for Moss'});await expect(card).toBeVisible();
  const before=(await pg.query("SELECT id,status,version,data FROM module_workflow_items WHERE id=ANY($1) ORDER BY id",[[first.visit.id,first.pack.id,booked.id]])).rows;
  await card.getByLabel('Preferred date').fill(date);await card.getByLabel('Preferred time window').selectOption('morning');
  await card.getByRole('checkbox').check();await card.getByRole('button',{name:'Submit pending timing request'}).click();
  await expect(customer.getByText('Exact timing request receipt recorded. No appointment changed.',{exact:true})).toBeVisible();
  await customer.goto(app+'/app');await expect(entry(customer)).toContainText('1 pending staff verification');
  expect((await sameOrigin(customer,tenant,timing+'?entry=1')).body).toEqual({tenantId:tenant,recipientId:owner.id,active:1,attention:0,pending:1});
  expect((await pg.query("SELECT id,status,version,data FROM module_workflow_items WHERE id=ANY($1) ORDER BY id",[[first.visit.id,first.pack.id,booked.id]])).rows).toEqual(before);
  // Revoke timing, then report. Active card refresh removes only that scope.
  expect((await sameOrigin(page,tenant,timing+'/admin','POST',{action:'revoke',grantId,recipientId:owner.id,visitId:booked.id,expectedVersion:1,confirmed:true})).body.state).toBe('revoked');
  await expect(timingLink(customer)).toHaveCount(0,{timeout:20_000});await expect(reportLink(customer)).toBeVisible();
  expect((await sameOrigin(customer,tenant,timing+'?entry=1')).body.active).toBe(0);
  expect((await sameOrigin(page,tenant,reports+'/admin','POST',{action:'revoke',releaseId,visitId:first.visit.id,recipientId:owner.id,expectedVersion:1})).body.state).toBe('revoked');
  await expect(entry(customer)).toHaveCount(0,{timeout:20_000});
  expect((await sameOrigin(customer,tenant,reports+'?entry=1')).body.active).toBe(0);
  await customer.goto(app+'/app/pet-reports');
  await customer.getByRole('button',{name:'Load my reports'}).click();await expect(customer.getByText('No current reports are available for this account.')).toBeVisible();
  await expect(entry(customer)).toHaveCount(0);
 }finally{
  try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}
  finally{if(connected)await pg.end();await ownerContext.close();await otherContext.close();}
 }
});
