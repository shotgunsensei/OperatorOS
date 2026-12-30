import {expect,test,type Page} from '@playwright/test';
import {signInToExactAppRoot} from './exact-host-sso';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';

const slug='pet-service-manager',app='https://app.operatoros.net',auth='https://auth.operatoros.net';
const workspace='/app/apps/'+slug,operations='/api/modules/'+slug+'/industry-operations';
const reports=operations+'/owner-reports';
type Row={id:string;status:string;version:number;data:Record<string,unknown>};
async function sameOrigin(page:Page,tenant:string,path:string,method='GET',payload?:object){
 return page.evaluate(async({tenant,path,method,payload})=>{
  const res=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
   headers:{'X-Tenant-Id':tenant,...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{})});
  return {status:res.status,body:await res.json(),cache:res.headers.get('cache-control')};
 },{tenant,path,method,payload});
}
test('Pet household receives and acknowledges only its released completed report through actual signed phone and desktop sessions',async({page,request,browser,context})=>{
 test.setTimeout(150_000);
 const {database,apiUrl,rootUrl,webUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
 const tenant=process.env.OPERATOROS_PET_OWNER_REPORT_PILOT_TENANT_ID;
 expect(tenant).toMatch(/^[a-f0-9-]{36}$/);if(!tenant)throw Error('Dedicated pilot tenant required');
 expect(process.env.OPERATOROS_PET_OWNER_REPORT_PORTAL_ENABLED).toBe('1');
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

  // Exercise the actual manager desktop workspace, not a stubbed component.
  await page.goto(app+workspace);
  const managerDesk=page.getByRole('region',{name:'Private household report release',exact:true});
  await expect(managerDesk).toBeVisible();
  await managerDesk.getByLabel('Completed visit').selectOption(first.visit.id);
  await managerDesk.getByLabel('Existing household account user ID').fill(owner.id);
  await managerDesk.getByRole('button',{name:'Check recipient and report'}).click();
  await expect(managerDesk.getByText(expected,{exact:true})).toBeVisible();
  await managerDesk.getByRole('checkbox').check();
  await managerDesk.getByRole('button',{name:'Release exact report'}).click();
  await expect(managerDesk.getByRole('status')).toContainText('Exact report is available');
  const issued=await sameOrigin(page,tenant,reviewPath(source));
  expect(issued.body.state).toBe('released');
  const releaseId=issued.body.release.id;
  expect((await sameOrigin(page,tenant,reports+'/admin','POST',releaseCommand)).body.releaseId).toBe(releaseId);

  const second=await setup('Willow',privateMarkers[5],'11:00');
  expect((await sameOrigin(page,tenant,reviewPath(pair(second,owner.id)))).status).toBe(409);
  const otherPair=pair(second,other.id);
  const otherReview=await sameOrigin(page,tenant,reviewPath(otherPair));
  expect(otherReview.status).toBe(200);
  expect((await sameOrigin(page,tenant,reports+'/admin','POST',{action:'release',...otherPair,
   membershipId:otherReview.body.recipient.membershipId,accessId:otherReview.body.recipient.accessId,reportDigest:otherReview.body.reportDigest,confirmed:true})).status).toBe(200);

  const snapshot=async()=> (await pg.query("SELECT id,status,version,data FROM module_workflow_items WHERE id=ANY($1) ORDER BY id",[[first.visit.id,first.pack.id,second.visit.id,second.pack.id]])).rows;
  const before=await snapshot();
  const customer=await ownerContext.newPage(),neighbor=await otherContext.newPage();
  await signInToExactAppRoot(customer,rootUrl,emails[1],password);
  await signInToExactAppRoot(neighbor,rootUrl,emails[2],password);
  expect((await sameOrigin(customer,tenant,operations)).status).toBe(403);
  expect((await sameOrigin(customer,tenant,reports+'/admin/availability')).status).toBe(403);
  const only=await sameOrigin(customer,tenant,reports);expect(only.status).toBe(200);expect(only.cache).toContain('no-store');
  expect(only.body.reports).toHaveLength(1);
  expect(only.body.reports[0]).toMatchObject({releaseId,reportDigest:review.body.reportDigest,report:{petName:'Moss',summary:expected},receipt:null});
  for(const marker of privateMarkers)expect(JSON.stringify(only.body)).not.toContain(marker);
  expect((await sameOrigin(customer,owner.home,reports)).status).toBe(404);
  const otherOnly=await sameOrigin(neighbor,tenant,reports);expect(otherOnly.status).toBe(200);
  expect(otherOnly.body.reports).toHaveLength(1);expect(otherOnly.body.reports[0].report.petName).toBe('Willow');
  const ack={releaseId,reportDigest:review.body.reportDigest,confirmed:true};
  expect((await sameOrigin(neighbor,tenant,reports+'/acknowledge','POST',ack)).status).toBe(404);
  expect((await sameOrigin(customer,tenant,reports+'/acknowledge','POST',{...ack,reportDigest:'0'.repeat(64)})).status).toBe(409);
  expect((await sameOrigin(customer,tenant,reports+'/acknowledge','POST',{...ack,summary:'new'})).status).toBe(400);

  await customer.goto(app+'/app/pet-reports');
  await expect(customer.getByRole('heading',{name:'My pet visit reports'})).toBeVisible();
  await expect(customer.getByRole('button',{name:'Load my reports'})).toBeEnabled();
  await customer.getByRole('button',{name:'Load my reports'}).click();
  await expect(customer.getByText(expected,{exact:true})).toBeVisible();
  await expect(customer.getByText(privateMarkers[5],{exact:true})).toHaveCount(0);
  const card=customer.getByRole('article',{name:'Report for Moss on '+date});
  // Lose one actual signed POST response after the server commits. UI must
  // recover via a fresh GET and not submit the acknowledgment twice.
  let writes=0;
  await customer.route('**'+reports+'/acknowledge',async route=>{
   if(route.request().method()!=='POST')return route.continue();
   writes++;const response=await route.fetch({url:webUrl+reports+'/acknowledge',maxRedirects:0,headers:{
    ...await route.request().allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
   }});expect(response.status()).toBe(200);await route.abort('failed');
  });
  await card.getByRole('checkbox').check();
  await card.getByRole('button',{name:'Acknowledge report'}).click();
  await expect(customer.getByText('Your review receipt is recorded.',{exact:true})).toBeVisible();
  expect(writes).toBe(1);
  await customer.unroute('**'+reports+'/acknowledge');
  await customer.reload();
  await expect(customer.getByRole('button',{name:'Load my reports'})).toBeEnabled();
  await customer.getByRole('button',{name:'Load my reports'}).click();
  await expect(customer.getByText(/Review acknowledged on/)).toBeVisible();
  expect((await sameOrigin(customer,tenant,reports+'/acknowledge','POST',ack)).status).toBe(200);
  const count=await pg.query<{n:number}>("SELECT count(*)::int n FROM module_workflow_items WHERE tenant_id=$1 AND item_type='industry_v1:private_owner_report_ack' AND data->>'releaseId'=$2",[tenant,releaseId]);
  expect(count.rows[0].n).toBe(1);expect(await snapshot()).toEqual(before);
  expect(await customer.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);

  const follow=card.getByRole('region',{name:'Household report follow-up',exact:true});
  await follow.getByRole('button',{name:'Check report follow-up'}).click();
  await follow.getByLabel('Follow-up topic').selectOption('report_clarification');
  await follow.getByRole('checkbox').check();
  await follow.getByRole('button',{name:'Request report follow-up'}).click();
  await expect(follow.getByText('Waiting for manager review',{exact:true})).toBeVisible();
  await page.goto(app+workspace);
  const queue=page.getByRole('region',{name:'Private household report follow-up queue'});
  await queue.getByRole('button',{name:'Load current household follow-ups'}).click();
  await expect(queue.getByText('1 current pending requests',{exact:true})).toBeVisible();
  await queue.getByRole('button',{name:'Open exact follow-up'}).click();
  const managerFollow=queue.getByRole('region',{name:'Household report follow-up',exact:true});
  await managerFollow.getByRole('button',{name:'Check report follow-up'}).click();
  await managerFollow.getByRole('checkbox').check();
  await managerFollow.getByRole('button',{name:'Record manager review'}).click();
  await expect(managerFollow.getByText('Manager reviewed; no resolution or contact confirmed',{exact:true})).toBeVisible();
  await queue.getByRole('button',{name:'Load current household follow-ups'}).click();
  await expect(queue.getByText('0 current pending requests',{exact:true})).toBeVisible();
  await customer.getByRole('button',{name:'Load my reports'}).click();
  await follow.getByRole('button',{name:'Check report follow-up'}).click();
  await expect(follow.getByText('Manager reviewed; no resolution or contact confirmed',{exact:true})).toBeVisible();
  expect(await snapshot()).toEqual(before);
  // Removing/rejoining the same account never resurrects a prior release.
  await pg.query('DELETE FROM tenant_users WHERE tenant_id=$1 AND user_id=$2',[tenant,owner.id]);
  expect((await sameOrigin(customer,tenant,reports)).status).toBe(404);
  await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'viewer')",[tenant,owner.id]);
  const rejoined=await sameOrigin(customer,tenant,reports);expect(rejoined.status).toBe(200);expect(rejoined.body.reports).toEqual([]);
  expect((await sameOrigin(customer,tenant,reports+'/acknowledge','POST',ack)).status).toBe(404);
  const stale=await sameOrigin(page,tenant,reviewPath(source));expect(stale.body.state).toBe('stale');
  const revoke={action:'revoke',releaseId,visitId:first.visit.id,recipientId:owner.id,expectedVersion:1};
  expect((await sameOrigin(page,tenant,reports+'/admin','POST',revoke)).body).toMatchObject({releaseId,state:'revoked',version:2});
  expect((await sameOrigin(page,tenant,reports+'/admin','POST',revoke)).body).toMatchObject({releaseId,state:'revoked',version:2});
  expect((await sameOrigin(customer,tenant,reports)).body.reports).toEqual([]);
  expect((await sameOrigin(neighbor,tenant,reports)).body.reports).toHaveLength(1);
  expect(await snapshot()).toEqual(before);
 }finally{
  try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}
  finally{if(connected)await pg.end();await ownerContext.close();await otherContext.close();}
 }
});
