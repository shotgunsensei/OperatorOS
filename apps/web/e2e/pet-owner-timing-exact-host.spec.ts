import {expect,test,type Page} from '@playwright/test';
import {signInToExactAppRoot} from './exact-host-sso';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';

const slug='pet-service-manager',app='https://app.operatoros.net',auth='https://auth.operatoros.net';
const workspace='/app/apps/'+slug,operations='/api/modules/'+slug+'/industry-operations';
const timing=operations+'/owner-timing';
type Row={id:string;status:string;version:number;data:Record<string,unknown>};
async function sameOrigin(page:Page,tenant:string,path:string,method='GET',payload?:object){
 return page.evaluate(async({tenant,path,method,payload})=>{
  const res=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
   headers:{'X-Tenant-Id':tenant,...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{})});
  return {status:res.status,body:await res.json(),cache:res.headers.get('cache-control')};
 },{tenant,path,method,payload});
}
test('Pet household timing request stays private and pending until explicit staff verification across signed phone and desktop',async({page,request,browser,context})=>{
 test.setTimeout(180_000);
 const {database,apiUrl,rootUrl,webUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
 const tenant=process.env.OPERATOROS_PET_OWNER_TIMING_PILOT_TENANT_ID;
 expect(tenant).toMatch(/^[a-f0-9-]{36}$/);if(!tenant)throw Error('Dedicated pilot tenant required');
 expect(process.env.OPERATOROS_PET_OWNER_TIMING_REQUEST_ENABLED).toBe('1');
 const emails=['manager','owner-a','owner-b'].map(name=>'pet-timing-'+name+'-'+randomUUID()+'@example.test');
 const password='Synthetic-Pet-Timing-105!'+randomUUID(),staff='Synthetic care manager';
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
  expect(await sameOrigin(page,manager.home,timing+'/admin/availability')).toMatchObject({status:200,body:{tenantId:manager.home,enabled:false}});
  const post=async(kind:string,title:string,data:object)=>{
   const res=await sameOrigin(page,tenant,operations,'POST',{kind,title,data});expect(res.status,JSON.stringify(res.body)).toBe(201);return res.body as Row;
  };
  const date=new Date(Date.now()+7*86_400_000).toISOString().slice(0,10);
  const qualification=await post('worker_qualification',staff,{workerId:manager.id,effectiveFrom:new Date().toISOString().slice(0,10),validThrough:date});
  async function setup(name:string,startTime:string){
   const house=await post('household',name+' household',{handoff:privateMarkers[0]});
   const pet=await post('pet_profile',name,{householdId:house.id,species:'Dog',handling:privateMarkers[1]});
   const pack=await post('visit_package',name+' visit credits',{petId:pet.id,credits:3,noShowPolicy:'release'});
   const visit=await post('service_booking',name+' training visit',{petId:pet.id,date,startTime,duration:30,staff,
    location:privateMarkers[2],instruction:privateMarkers[3],followUp:'',workerQualificationId:qualification.id,packageId:pack.id});
   return {house,pet,pack,visit};
  }
  const first=await setup('Moss','09:00'),second=await setup('Willow','11:00');
  const extraVisit=await post('service_booking','Moss second visit',{petId:first.pet.id,date,startTime:'13:00',duration:30,staff,
    location:privateMarkers[2],instruction:privateMarkers[3],followUp:'',workerQualificationId:qualification.id,packageId:first.pack.id});
  const third={...first,visit:extraVisit};
  const pair=(entry:typeof first,recipientId:string)=>({householdId:entry.house.id,householdVersion:entry.house.version,
   petId:entry.pet.id,petVersion:entry.pet.version,visitId:entry.visit.id,visitVersion:entry.visit.version,recipientId});
  const source=pair(first,owner.id);
  const reviewPath=(p:typeof source)=>timing+'/admin?'+new URLSearchParams(Object.entries(p).map(([k,v])=>[k,String(v)]));
  const requestRows=async()=>(await pg.query<{id:string;created_by_user_id:string;status:string;data:Record<string,unknown>}>(
   "SELECT id,created_by_user_id,status,data FROM module_workflow_items WHERE tenant_id=$1 AND item_type='industry_v1:staff_request_intake' ORDER BY id",[tenant])).rows;
  const snapshot=async()=>(await pg.query("SELECT id,status,version,data FROM module_workflow_items WHERE id=ANY($1) ORDER BY id",
    [[first.visit.id,first.pack.id,second.visit.id,second.pack.id,third.visit.id]])).rows;
  const original=await snapshot();
  const customer=await ownerContext.newPage(),neighbor=await otherContext.newPage();
  await signInToExactAppRoot(customer,rootUrl,emails[1],password);
  await signInToExactAppRoot(neighbor,rootUrl,emails[2],password);
  expect((await sameOrigin(customer,tenant,timing)).body.grants).toEqual([]);
  expect((await sameOrigin(customer,tenant,operations)).status).toBe(403);
  expect((await sameOrigin(customer,tenant,operations,'POST',{kind:'staff_request_intake',title:'Spoof',
   data:{householdId:first.house.id,petId:first.pet.id,visitId:first.visit.id,visitVersion:first.visit.version,requestType:'alternate_time',
    source:'existing_verified_request',preferredDate:date,preferredWindow:'morning',staffVerified:true}})).status).toBe(403);
  expect((await sameOrigin(customer,tenant,timing+'/admin/availability')).status).toBe(403);
  expect((await sameOrigin(customer,owner.home,timing)).status).toBe(404);

  const review=await sameOrigin(page,tenant,reviewPath(source));expect(review.status,JSON.stringify(review.body)).toBe(200);
  expect(review.body).toMatchObject({state:'available',recipient:{userId:owner.id},preview:{petName:'Moss',bookingDate:date,bookingTime:'09:00'}});
  const grantCommand={action:'grant',...source,membershipId:review.body.recipient.membershipId,
   accessId:review.body.recipient.accessId,sourceDigest:review.body.sourceDigest,confirmed:true};
  await page.goto(app+workspace);
  const desk=page.getByRole('region',{name:'Private household timing authorization',exact:true});
  await expect(desk).toBeVisible();
  async function openManager(selection:typeof source){
   await desk.getByLabel('Exact booked visit').selectOption(selection.visitId);
   await desk.getByLabel('Existing household account user ID').fill(selection.recipientId);
   await desk.getByRole('button',{name:'Check recipient and booking'}).click();
  }
  await openManager(source);
  await expect(desk.getByText(/Recipient: Synthetic household viewer 1/)).toBeVisible();
  await desk.getByLabel(/I verified this account belongs/).check();
  await desk.getByRole('button',{name:'Grant exact timing access'}).click();
  await expect(desk.getByRole('status')).toContainText('Exact timing authorization granted');
  const issued=await sameOrigin(page,tenant,reviewPath(source));expect(issued.body.state).toBe('granted');
  const grantId=issued.body.grant.id;
  expect((await sameOrigin(page,tenant,timing+'/admin','POST',grantCommand)).body.grantId).toBe(grantId);
  expect((await sameOrigin(page,tenant,reviewPath(pair(second,owner.id)))).status).toBe(409);
  async function grant(selection:typeof source){
   const checked=await sameOrigin(page,tenant,reviewPath(selection));expect(checked.status,JSON.stringify(checked.body)).toBe(200);
   const saved=await sameOrigin(page,tenant,timing+'/admin','POST',{action:'grant',...selection,membershipId:checked.body.recipient.membershipId,
    accessId:checked.body.recipient.accessId,sourceDigest:checked.body.sourceDigest,confirmed:true});
   expect(saved.status,JSON.stringify(saved.body)).toBe(200);return saved.body.grantId as string;
  }
  const otherSource=pair(second,other.id),otherGrant=await grant(otherSource);
  const extraSource=pair(third,owner.id),extraGrant=await grant(extraSource);
  // Synthetic expiry fixture, preserving the original seven-day grant interval.
  const expiresAt=new Date(Date.now()-60_000).toISOString(),issuedAt=new Date(Date.parse(expiresAt)-7*86_400_000).toISOString();
  await pg.query("UPDATE module_workflow_items SET data=data||jsonb_build_object('issuedAt',$2::text,'expiresAt',$3::text) WHERE id=$1 AND tenant_id=$4",
   [extraGrant,issuedAt,expiresAt,tenant]);
  expect((await sameOrigin(customer,tenant,timing,'POST',{grantId:extraGrant,preferredDate:date,preferredWindow:'morning',confirmed:true})).status).toBe(404);
  const only=await sameOrigin(customer,tenant,timing);expect(only.status).toBe(200);expect(only.cache).toContain('no-store');
  expect(only.body.grants).toHaveLength(1);
  expect(only.body.grants[0]).toMatchObject({grantId,preview:{petName:'Moss',bookingDate:date,bookingTime:'09:00'},request:null});
  for(const marker of privateMarkers)expect(JSON.stringify(only.body)).not.toContain(marker);
  expect(JSON.stringify(only.body)).not.toContain('Willow');
  expect((await sameOrigin(neighbor,tenant,timing)).body.grants).toHaveLength(1);
  const command={grantId,preferredDate:new Date(Date.parse(date+'T00:00:00Z')+86_400_000).toISOString().slice(0,10),preferredWindow:'morning',confirmed:true};
  expect((await sameOrigin(neighbor,tenant,timing,'POST',command)).status).toBe(404);
  expect((await sameOrigin(customer,tenant,timing,'POST',{...command,notes:'private note'})).status).toBe(400);

  await customer.goto(app+'/app/pet-timing-requests');
  await expect(customer.getByRole('heading',{name:'My pet visit timing requests'})).toBeVisible();
  const load=customer.getByRole('button',{name:'Load my timing authorizations'});
  await expect(load).toBeEnabled();await load.click();
  const card=customer.getByRole('article',{name:'Timing request for Moss'});
  await expect(card).toBeVisible();await expect(customer.getByRole('article',{name:'Timing request for Willow'})).toHaveCount(0);
  let writes=0;
  await customer.route(app+timing,async route=>{
   if(route.request().method()!=='POST')return route.continue();
   writes++;const response=await route.fetch({url:webUrl+timing,maxRedirects:0,headers:{
    ...await route.request().allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
   }});expect(response.status()).toBe(200);await route.abort('failed');
  },{times:1});
  await card.getByLabel('Preferred date').fill(command.preferredDate);
  await card.getByLabel('Preferred time window').selectOption(command.preferredWindow);
  await card.getByRole('checkbox').check();await card.getByRole('button',{name:'Submit pending timing request'}).click();
  await expect(customer.getByText('Exact timing request receipt recorded. No appointment changed.',{exact:true})).toBeVisible();
  expect(writes).toBe(1);
  await customer.reload();await expect(load).toBeEnabled();await load.click();
  await expect(card.getByText('Submitted, pending staff verification. No appointment changed.',{exact:true})).toBeVisible();
  const pending=await sameOrigin(customer,tenant,timing);
  const req=pending.body.grants[0].request;
  expect(req.state).toBe('pending');expect(req.preferredDate).toBe(command.preferredDate);expect(req.preferredWindow).toBe('morning');
  expect((await sameOrigin(customer,tenant,timing,'POST',command)).body.request.id).toBe(req.id);
  expect((await sameOrigin(customer,tenant,timing,'POST',{...command,preferredWindow:'evening'})).status).toBe(409);
  expect((await requestRows())).toHaveLength(0);
  expect(await snapshot()).toEqual(original);

  const verify={action:'verify',grantId,requestId:req.id,requestDigest:req.digest,confirmed:true};
  expect((await sameOrigin(customer,tenant,timing+'/admin','POST',verify)).status).toBe(403);
  expect((await sameOrigin(page,tenant,timing+'/admin','POST',{...verify,requestDigest:'0'.repeat(64)})).status).toBe(409);
  await page.reload();await expect(desk).toBeVisible();await openManager(source);
  await expect(desk.getByText('Submitted, pending staff verification. No appointment changed.',{exact:true})).toBeVisible();
  await desk.getByLabel(/I independently verified/).check();
  let managerWrites=0;
  await page.route(app+timing+'/admin',async route=>{
   if(route.request().method()!=='POST')return route.continue();
   managerWrites++;const response=await route.fetch({url:webUrl+timing+'/admin',maxRedirects:0,headers:{
    ...await route.request().allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
   }});expect(response.status()).toBe(200);await route.abort('failed');
  },{times:1});
  await desk.getByRole('button',{name:'Verify into staff intake'}).click();
  await expect(desk.getByRole('status')).toContainText('Exact request verified into existing staff intake');
  expect(managerWrites).toBe(1);
  const staffRows=await requestRows();expect(staffRows).toHaveLength(1);
  expect(staffRows[0]).toMatchObject({created_by_user_id:manager.id,status:'pending',data:{staffVerified:true,
   source:'existing_verified_request',visitId:first.visit.id,visitVersion:first.visit.version,preferredDate:command.preferredDate,preferredWindow:'morning'}});
  expect((await sameOrigin(page,tenant,timing+'/admin','POST',verify)).body.staffIntakeId).toBe(staffRows[0].id);
  expect(await requestRows()).toEqual(staffRows);
  await desk.getByRole('button',{name:'Refresh staff intake queue'}).click();
  // Native details may be rendered as group or generic. Open its exact summary.
  await page.getByText('Staff-recorded visit requests',{exact:true}).click();
  await expect(page.getByRole('article',{name:'Alternate timing request'})).toContainText('Pending staff review');
  const ownerAfter=await sameOrigin(customer,tenant,timing);
  expect(ownerAfter.body.grants[0].request.state).toBe('verified_for_staff');
  expect(JSON.stringify(ownerAfter.body)).not.toContain(staffRows[0].id);
  expect(await snapshot()).toEqual(original);
  expect(await customer.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);

  // Separate pending request loses authorization when its original booking
  // version changes. This fixture is an independent source conflict, not a write by the request workflow.
  const otherCommand={...command,grantId:otherGrant};
  const otherPending=await sameOrigin(neighbor,tenant,timing,'POST',otherCommand);expect(otherPending.status).toBe(200);
  const otherReq=otherPending.body.request;
  await pg.query('UPDATE module_workflow_items SET version=version+1 WHERE id=$1 AND tenant_id=$2',[second.visit.id,tenant]);
  expect((await sameOrigin(neighbor,tenant,timing)).body.grants).toEqual([]);
  expect((await sameOrigin(page,tenant,timing+'/admin','POST',{action:'verify',grantId:otherGrant,requestId:otherReq.id,
   requestDigest:otherReq.digest,confirmed:true})).status).toBe(404);
  expect(await requestRows()).toEqual(staffRows);
  const revokeOther={action:'revoke',grantId:otherGrant,recipientId:other.id,visitId:second.visit.id,expectedVersion:1,confirmed:true};
  expect((await sameOrigin(page,tenant,timing+'/admin','POST',revokeOther)).body.state).toBe('revoked');
  expect((await sameOrigin(neighbor,tenant,timing,'POST',otherCommand)).status).toBe(404);
  expect((await sameOrigin(page,tenant,reviewPath(extraSource))).body.state).toBe('stale');
  expect((await sameOrigin(page,tenant,timing+'/admin','POST',{action:'revoke',grantId:extraGrant,recipientId:owner.id,visitId:third.visit.id,expectedVersion:1,confirmed:true})).body.state).toBe('revoked');

  await pg.query('DELETE FROM tenant_users WHERE tenant_id=$1 AND user_id=$2',[tenant,owner.id]);
  expect((await sameOrigin(customer,tenant,timing)).status).toBe(404);
  await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'viewer')",[tenant,owner.id]);
  expect((await sameOrigin(customer,tenant,timing)).body.grants).toEqual([]);
  expect((await sameOrigin(customer,tenant,timing,'POST',command)).status).toBe(404);
  expect((await sameOrigin(page,tenant,timing+'/admin','POST',verify)).status).toBe(404);
  const revoke={action:'revoke',grantId,recipientId:owner.id,visitId:first.visit.id,expectedVersion:1,confirmed:true};
  expect((await sameOrigin(page,tenant,timing+'/admin','POST',revoke)).body).toMatchObject({grantId,state:'revoked',version:2});
  expect((await sameOrigin(page,tenant,timing+'/admin','POST',revoke)).body).toMatchObject({grantId,state:'revoked',version:2});
  expect(await requestRows()).toEqual(staffRows);
  const count=await pg.query<{n:number}>("SELECT count(*)::int n FROM module_workflow_items WHERE tenant_id=$1 AND item_type='industry_v1:private_owner_timing_request' AND data->>'grantId'=$2",[tenant,grantId]);
  expect(count.rows[0].n).toBe(1);
 }finally{
  try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}
  finally{if(connected)await pg.end();await ownerContext.close();await otherContext.close();}
 }
});
