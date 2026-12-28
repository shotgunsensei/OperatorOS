import {expect,test,type Page} from '@playwright/test';
import {signInToExactAppRoot} from './exact-host-sso';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';

const slug='pet-service-manager',app='https://app.operatoros.net',auth='https://auth.operatoros.net';
const workspace='/app/apps/'+slug,operations='/api/modules/'+slug+'/industry-operations';
const reports=operations+'/owner-waiver';
type Row={id:string;status:string;version:number;data:Record<string,unknown>};
async function sameOrigin(page:Page,tenant:string,path:string,method='GET',payload?:object){
 return page.evaluate(async({tenant,path,method,payload})=>{
  const res=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
   headers:{'X-Tenant-Id':tenant,...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{})});
  return {status:res.status,body:await res.json(),cache:res.headers.get('cache-control')};
 },{tenant,path,method,payload});
}
test('Pet household reads only the exact separately granted multi-pet waiver without signature or clearance',async({page,request,browser,context})=>{
 test.setTimeout(150_000);
 const {database,apiUrl,rootUrl,webUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
 const tenant=process.env.OPERATOROS_PET_OWNER_WAIVER_PILOT_TENANT_ID;
 expect(tenant).toMatch(/^[a-f0-9-]{36}$/);if(!tenant)throw Error('Dedicated pilot tenant required');
 expect(process.env.OPERATOROS_PET_OWNER_WAIVER_PORTAL_ENABLED).toBe('1');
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
  const terms='Synthetic household reading: review the training arrival checklist and discuss any questions with staff.';
  const house=await post('household','Synthetic Moss and Willow household',{handoff:privateMarkers[0]});
  const pet1=await post('pet_profile','Moss',{householdId:house.id,species:'Dog',handling:privateMarkers[1]});
  const pet2=await post('pet_profile','Willow',{householdId:house.id,species:'Cat',handling:privateMarkers[1]});
  const unrelated=await post('household','Synthetic separate household',{handoff:'OTHER HOUSEHOLD PRIVATE'});
  const edition=await post('waiver_edition','Synthetic waiver edition 1',{revision:1,terms});
  const intake=await post('household_intake','Synthetic pending intake',{householdId:house.id,waiverId:edition.id,petIds:JSON.stringify([pet1.id,pet2.id]),
   service:'training',contactName:'Synthetic contact',contactPhone:'555-010-1234',privateNote:'DO NOT SHARE PRIVATE INTAKE NOTE'});
  expect(intake.status).toBe('pending');
  const date=new Date(Date.now()+7*86_400_000).toISOString().slice(0,10);
  const qual=await post('worker_qualification',staff,{workerId:manager.id,effectiveFrom:new Date().toISOString().slice(0,10),validThrough:date});
  const booking={kind:'service_booking',title:'Synthetic blocked booking',data:{petId:pet1.id,date,startTime:'09:00',duration:30,staff,
    location:'Office',instruction:'',followUp:'',workerQualificationId:qual.id}};
  const baselineBooking=await sameOrigin(page,tenant,operations,'POST',booking);
  expect(baselineBooking.status).toBe(409);expect(JSON.stringify(baselineBooking.body)).toMatch(/not cleared for the selected visit date/i);

  const pair={householdId:house.id,householdVersion:house.version,intakeId:intake.id,intakeVersion:intake.version,waiverId:edition.id,waiverVersion:edition.version,recipientId:owner.id};
  const reviewPath=reports+'/admin?'+new URLSearchParams(Object.entries(pair).map(([k,v])=>[k,String(v)]));
  const originalRows=[house.id,pet1.id,pet2.id,edition.id,intake.id];const snapshot=async()=>(await pg.query("SELECT id,status,version,data FROM module_workflow_items WHERE id=ANY($1) ORDER BY id",[originalRows])).rows;
  const before=await snapshot();
  const customer=await ownerContext.newPage(),neighbor=await otherContext.newPage();
  await signInToExactAppRoot(customer,rootUrl,emails[1],password);await signInToExactAppRoot(neighbor,rootUrl,emails[2],password);
  const read=(p:Page=customer)=>sameOrigin(p,tenant,reports);
  expect((await read()).body).toEqual({tenantId:tenant,recipientId:owner.id,grants:[]});
  expect((await read(neighbor)).body.grants).toEqual([]);
  expect((await sameOrigin(customer,tenant,operations)).status).toBe(403);
  expect((await sameOrigin(customer,tenant,operations+'/owner-reports')).status).toBe(404);
  expect((await sameOrigin(customer,tenant,operations+'/owner-timing')).status).toBe(404);
  const wrong={...pair,householdId:unrelated.id,householdVersion:unrelated.version};
  expect((await sameOrigin(page,tenant,reports+'/admin?'+new URLSearchParams(Object.entries(wrong).map(([k,v])=>[k,String(v)])))).status).toBe(404);
  const review=await sameOrigin(page,tenant,reviewPath);expect(review.status,JSON.stringify(review.body)).toBe(200);
  expect(review.body).toMatchObject({state:'available',canRelease:true,recipient:{userId:owner.id},preview:{edition:1,service:'Private training',terms}});
  expect([...review.body.preview.pets].sort()).toEqual(['Moss','Willow']);
  const releaseCommand={action:'release',...pair,membershipId:review.body.recipient.membershipId,accessId:review.body.recipient.accessId,
   sourceDigest:review.body.sourceDigest,priorGrantId:null,confirmed:true};
  expect((await sameOrigin(customer,tenant,reports+'/admin','POST',releaseCommand)).status).toBe(403);
  expect((await sameOrigin(page,tenant,reports+'/admin','POST',{...releaseCommand,sourceDigest:'0'.repeat(64)})).status).toBe(409);

  await page.goto(app+workspace);
  const openManager=async()=>{
   await page.getByText('Household intake and waiver',{exact:true}).click();
   await page.getByLabel('Intake household').selectOption(house.id);
  };
  await openManager();
  const desk=page.getByRole('region',{name:'Private household waiver reading authorization',exact:true});
  await expect(desk).toBeVisible();
  const check=async()=>{await desk.getByLabel('Existing household account user ID').fill(owner.id);await desk.getByRole('button',{name:'Check recipient and waiver edition'}).click();};
  await check();await expect(desk.getByText(terms,{exact:true})).toBeVisible();
  await desk.getByRole('checkbox').check();
  let releases=0;await page.route(app+reports+'/admin',async route=>{
   if(route.request().method()!=='POST')return route.continue();
   releases++;const r=await route.fetch({url:webUrl+reports+'/admin',maxRedirects:0,headers:{...await route.request().allHeaders(),
    host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});expect(r.status()).toBe(200);await route.abort('failed');
  },{times:1});
  await desk.getByRole('button',{name:'Release exact waiver reading'}).click();
  await expect(desk.getByRole('status')).toContainText('Exact waiver reading authorization released');expect(releases).toBe(1);
  const first=(await read()).body.grants[0];expect(first.preview.pets).toHaveLength(2);expect(first.receipt).toBeNull();
  expect((await sameOrigin(page,tenant,reports+'/admin','POST',releaseCommand)).body.grantId).toBe(first.grantId);
  expect((await read(neighbor)).body.grants).toEqual([]);

  // Expiry and fresh explicit reissue, no receipt or authority copied.
  const past=new Date(Date.now()-60_000).toISOString(),issuedAt=new Date(Date.parse(past)-7*86_400_000).toISOString();
  await pg.query("UPDATE module_workflow_items SET data=data||jsonb_build_object('issuedAt',$2::text,'expiresAt',$3::text) WHERE tenant_id=$4 AND id=$1",[first.grantId,issuedAt,past,tenant]);
  const oldAck={grantId:first.grantId,sourceDigest:first.sourceDigest,confirmed:true};
  expect((await read()).body.grants).toEqual([]);
  expect((await sameOrigin(customer,tenant,reports+'/acknowledge','POST',oldAck)).status).toBe(404);
  await check();await expect(desk.getByText(/Reading authorization: expired/)).toBeVisible();
  await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Release exact waiver reading'}).click();
  await expect(desk.getByRole('status')).toContainText('Exact waiver reading authorization released');
  const current=(await read()).body.grants[0];expect(current.grantId).not.toBe(first.grantId);expect(current.receipt).toBeNull();
  expect((await sameOrigin(page,tenant,reports+'/admin','POST',{...releaseCommand,priorGrantId:first.grantId})).body.grantId).toBe(current.grantId);
  for(const marker of [...privateMarkers,'Synthetic contact','555-010-1234','DO NOT SHARE PRIVATE INTAKE NOTE',house.id,pet1.id,pet2.id,intake.id,edition.id,manager.id])
    expect(JSON.stringify(current)).not.toContain(marker);
  expect((await sameOrigin(customer,tenant,reports+'?entry=1')).body).toEqual({tenantId:tenant,recipientId:owner.id,active:1,attention:1,pending:0});
  expect((await sameOrigin(neighbor,tenant,reports+'?entry=1')).body.active).toBe(0);
  const ack={grantId:current.grantId,sourceDigest:current.sourceDigest,confirmed:true};
  expect((await sameOrigin(neighbor,tenant,reports+'/acknowledge','POST',ack)).status).toBe(404);
  expect((await sameOrigin(customer,tenant,reports+'/acknowledge','POST',{...ack,sourceDigest:'0'.repeat(64)})).status).toBe(409);
  expect((await sameOrigin(customer,tenant,reports+'/acknowledge','POST',{...ack,signature:'Synthetic impersonation'})).status).toBe(400);

  await customer.goto(app+'/app');
  const entry=customer.getByRole('region',{name:'My household pet services',exact:true});
  await expect(entry.getByRole('link',{name:'Open my household waiver readings'})).toBeVisible();
  await expect(entry.getByRole('link',{name:'Open my pet visit reports'})).toHaveCount(0);
  await expect(entry.getByRole('link',{name:'Open my pet timing requests'})).toHaveCount(0);
  await entry.getByRole('link',{name:'Open my household waiver readings'}).click();
  await expect(customer.getByRole('heading',{name:'My household waiver readings'})).toBeVisible();
  await customer.getByRole('button',{name:'Load my waiver readings'}).click();
  const card=customer.getByRole('article',{name:/Waiver reading for/});await expect(card).toContainText(terms);
  await expect(card).toContainText('Moss');await expect(card).toContainText('Willow');
  let acks=0;await customer.route(app+reports+'/acknowledge',async route=>{
   if(route.request().method()!=='POST')return route.continue();
   acks++;const r=await route.fetch({url:webUrl+reports+'/acknowledge',maxRedirects:0,headers:{...await route.request().allHeaders(),
    host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});expect(r.status()).toBe(200);await route.abort('failed');
  },{times:1});
  await card.getByRole('checkbox').check();await card.getByRole('button',{name:'Acknowledge reading'}).click();
  await expect(customer.getByText('Exact waiver reading acknowledgment recorded. Intake is not cleared.')).toBeVisible();expect(acks).toBe(1);
  const ownerReceipt=(await read()).body.grants[0].receipt;expect(ownerReceipt.id).toMatch(/^[a-f0-9-]{36}$/);
  expect((await sameOrigin(customer,tenant,reports+'/acknowledge','POST',ack)).body.receipt).toEqual(ownerReceipt);
  await customer.reload();await customer.getByRole('button',{name:'Load my waiver readings'}).click();await expect(card.getByText(/Reading acknowledgment recorded on/)).toBeVisible();
  expect(await customer.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  expect(await snapshot()).toEqual(before);
  const afterBooking=await sameOrigin(page,tenant,operations,'POST',booking);expect(afterBooking.status).toBe(409);expect(JSON.stringify(afterBooking.body)).toMatch(/not cleared for the selected visit date/i);

  await page.reload();await openManager();await check();
  await expect(desk.getByText(/Authenticated household account read this exact edition on/)).toBeVisible();
  await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Revoke exact waiver reading'}).click();
  await expect(desk.getByRole('status')).toContainText('Exact waiver reading access revoked');
  expect((await read()).body.grants).toEqual([]);
  expect((await sameOrigin(page,tenant,reviewPath)).body.grant.receipt).toEqual(ownerReceipt);
  expect((await sameOrigin(customer,tenant,reports+'/acknowledge','POST',ack)).status).toBe(404);
  const count=await pg.query<{n:number}>("SELECT count(*)::int n FROM module_workflow_items WHERE tenant_id=$1 AND item_type='industry_v1:private_owner_waiver_ack'",[tenant]);expect(count.rows[0].n).toBe(1);
  expect(await snapshot()).toEqual(before);

  // A deliberate fresh grant may be issued, but edition supersession denies
  // access without carrying over an earlier reading receipt or clearance.
  await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Release exact waiver reading'}).click();
  await expect(desk.getByRole('status')).toContainText('Exact waiver reading authorization released');
  const fresh=(await read()).body.grants[0];expect(fresh.receipt).toBeNull();expect(fresh.grantId).not.toBe(current.grantId);
  await pg.query('DELETE FROM tenant_users WHERE tenant_id=$1 AND user_id=$2',[tenant,owner.id]);
  expect((await read()).status).toBe(404);
  await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'viewer')",[tenant,owner.id]);
  expect((await read()).body.grants).toEqual([]);
  expect((await sameOrigin(customer,tenant,reports+'/acknowledge','POST',{grantId:fresh.grantId,sourceDigest:fresh.sourceDigest,confirmed:true})).status).toBe(404);
  expect((await sameOrigin(page,tenant,reviewPath)).body.state).toBe('stale');
  expect((await sameOrigin(page,tenant,reports+'/admin','POST',{action:'revoke',grantId:fresh.grantId,intakeId:intake.id,recipientId:owner.id,expectedVersion:1,confirmed:true})).body.state).toBe('revoked');
  const checkedAgain=await sameOrigin(page,tenant,reviewPath);expect(checkedAgain.body.canRelease).toBe(true);
  expect(checkedAgain.body.recipient.membershipId).not.toBe(releaseCommand.membershipId);
  const newGrant=await sameOrigin(page,tenant,reports+'/admin','POST',{...releaseCommand,membershipId:checkedAgain.body.recipient.membershipId,
   accessId:checkedAgain.body.recipient.accessId,priorGrantId:fresh.grantId});
  expect(newGrant.status).toBe(200);const currentVersion=(await read()).body.grants[0];expect(currentVersion.grantId).toBe(newGrant.body.grantId);
  await post('waiver_edition','Synthetic waiver edition 2',{revision:2,terms:terms+' Revision.'});
  expect((await read()).body.grants).toEqual([]);
  expect((await sameOrigin(customer,tenant,reports+'/acknowledge','POST',{grantId:currentVersion.grantId,sourceDigest:currentVersion.sourceDigest,confirmed:true})).status).toBe(404);
  expect((await sameOrigin(page,tenant,reviewPath)).body.state).toBe('stale');
  expect((await pg.query<{n:number}>("SELECT count(*)::int n FROM module_workflow_items WHERE tenant_id=$1 AND item_type='industry_v1:service_booking'",[tenant])).rows[0].n).toBe(0);
 }finally{
  try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}
  finally{if(connected)await pg.end();await ownerContext.close();await otherContext.close();}
 }
});
