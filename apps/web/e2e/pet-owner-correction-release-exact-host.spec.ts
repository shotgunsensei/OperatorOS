import {expect,test,type Page} from '@playwright/test';
import {signInToExactAppRoot} from './exact-host-sso';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';

const slug='pet-service-manager',app='https://app.operatoros.net',auth='https://auth.operatoros.net';
const workspace='/app/apps/'+slug,operations='/api/modules/'+slug+'/industry-operations';
const reports=operations+'/owner-reports',correction=operations+'/completed-care-handoff/correction',addendum=reports+'/correction';
type Row={id:string;status:string;version:number;data:Record<string,unknown>};
async function sameOrigin(page:Page,tenant:string,path:string,method='GET',payload?:object){
 return page.evaluate(async({tenant,path,method,payload})=>{
  const res=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
   headers:{'X-Tenant-Id':tenant,...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{})});
  return {status:res.status,body:await res.json(),cache:res.headers.get('cache-control')};
 },{tenant,path,method,payload});
}
test('Pet household receives an explicitly released approved correction without rewriting care or the original signed report',async({page,request,browser,context})=>{
 test.setTimeout(150_000);
 const {database,apiUrl,rootUrl,webUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
 const tenant=process.env.OPERATOROS_PET_OWNER_REPORT_PILOT_TENANT_ID;
 expect(tenant).toMatch(/^[a-f0-9-]{36}$/);if(!tenant)throw Error('Dedicated pilot tenant required');
 expect(process.env.OPERATOROS_PET_OWNER_REPORT_PORTAL_ENABLED).toBe('1');
 const emails=['manager','owner-a','owner-b','independent-manager'].map(name=>'pet-portal-'+name+'-'+randomUUID()+'@example.test');
 const password='Synthetic-Pet-Portal-108!'+randomUUID(),staff='Synthetic care manager';
 const expected='Practiced settling calmly today.';
 const privateMarkers=['PRIVATE HOUSEHOLD HANDOFF','PRIVATE HANDLING','PRIVATE STAFF LOCATION','PRIVATE INSTRUCTIONS','PRIVATE FOLLOWUP','ANOTHER HOUSEHOLD REPORT'];
 const pg=new Client({connectionString:database.url});
 const ownerContext=await browser.newContext({viewport:{width:390,height:844},ignoreHTTPSErrors:true,serviceWorkers:'block'});
 const otherContext=await browser.newContext({viewport:{width:390,height:844},ignoreHTTPSErrors:true,serviceWorkers:'block'});
 const reviewContext=await browser.newContext({viewport:{width:1440,height:900},ignoreHTTPSErrors:true,serviceWorkers:'block'});
 let promoted:string|undefined,connected=false;
 try{
  const permitted=new Set([rootUrl,auth,app]);
  for(const [i,c] of [context,ownerContext,otherContext,reviewContext].entries())await c.route('**/*',route=>{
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
  expect(identities.rows).toHaveLength(4);
  const [manager,owner,other,reviewer]=emails.map(email=>identities.rows.find(r=>r.email===email)!);
  const modules=await pg.query<{id:string;status:string}>('SELECT id,status FROM modules WHERE slug=$1 AND base_url=$2 AND archived_at IS NULL',[slug,workspace]);
  expect(modules.rows).toHaveLength(1);const module=modules.rows[0];
  if(module.status==='coming_soon'){
   const change=await pg.query<{id:string}>("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon' RETURNING id",[module.id]);
   promoted=change.rows[0]?.id;expect(promoted).toBe(module.id);
  }else expect(['live','active','beta']).toContain(module.status);
  await pg.query("INSERT INTO tenants(id,name,slug,type,owner_user_id,status) VALUES($1,'Synthetic Pet office',$2,'company',$3,'active')",[tenant,'pet-portal-fixture-'+tenant,manager.id]);
  await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'owner'),($1,$3,'viewer'),($1,$4,'viewer'),($1,$5,'admin')",[tenant,manager.id,owner.id,other.id,reviewer.id]);
  await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id=ANY($2)',[tenant,[manager.id,owner.id,other.id,reviewer.id]]);
  await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES($1,$2,'enabled','admin',true)",[tenant,module.id]);
  await pg.query("INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES($1,$2,$3,'manager'),($1,$4,$3,'none'),($1,$5,$3,'none'),($1,$6,$3,'manager')",[tenant,manager.id,module.id,owner.id,other.id,reviewer.id]);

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
    data:{...arrived.data,followUp:privateMarkers[4],careOutcome:'as_planned',ownerSummary:summary,careWater:'offered',careActivity:'completed',careCondition:'settled',shareCareChecklist:true}});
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

  const issued=await sameOrigin(page,tenant,reports+'/admin','POST',releaseCommand);expect(issued.status,JSON.stringify(issued.body)).toBe(200);
  const releaseId=issued.body.releaseId, reportDigest=review.body.reportDigest;
  const exact={releaseId,reportDigest};const lookup='?'+new URLSearchParams(exact);
  const customer=await ownerContext.newPage(),neighbor=await otherContext.newPage(),approvalDesk=await reviewContext.newPage();
  await signInToExactAppRoot(customer,rootUrl,emails[1],password);
  await signInToExactAppRoot(neighbor,rootUrl,emails[2],password);
  await signInToExactAppRoot(approvalDesk,rootUrl,emails[3],password);
  const ack=await sameOrigin(customer,tenant,reports+'/acknowledge','POST',{...exact,confirmed:true});
  expect(ack.status).toBe(200);const originalReceipt=ack.body.receipt;
  const original=async()=>(await pg.query("SELECT id,status,version,data FROM module_workflow_items WHERE id=ANY($1) ORDER BY id",[[first.visit.id,first.pack.id,releaseId,originalReceipt.id]])).rows;
  const before=await original();
  const ownerRead=async(p:Page=customer)=>sameOrigin(p,tenant,addendum+lookup);
  expect(await ownerRead()).toMatchObject({status:200,body:{...exact,state:'none'}});
  expect((await ownerRead(neighbor)).status).toBe(404);
  const care={visitId:first.visit.id,expectedVersion:first.visit.version};
  const proposed=await sameOrigin(page,tenant,correction,'POST',{...care,action:'propose',field:'activity',value:'adapted',verified:true});
  expect(proposed.status,JSON.stringify(proposed.body)).toBe(201);
  const proposalId=proposed.body.proposal.id;
  expect((await ownerRead()).body).toEqual({...exact,state:'none'});
  const self=await sameOrigin(page,tenant,correction,'POST',{...care,action:'decide',outcome:'approved',proposalId});expect(self.status).toBe(404);
  const approved=await sameOrigin(approvalDesk,tenant,correction,'POST',{...care,action:'decide',outcome:'approved',proposalId});
  expect(approved.status,JSON.stringify(approved.body)).toBe(201);
  expect((await ownerRead()).body).toEqual({...exact,state:'none'});
  const reviewCorrection=await sameOrigin(approvalDesk,tenant,reports+'/admin/correction'+lookup);
  expect(reviewCorrection.body).toMatchObject({...exact,state:'available',content:expect.stringContaining('Planned activity: Completed → Adapted')});
  const correctionDigest=reviewCorrection.body.correctionDigest;
  expect((await sameOrigin(customer,tenant,reports+'/admin/correction','POST',{...exact,correctionDigest,confirmed:true})).status).toBe(403);
  expect((await sameOrigin(approvalDesk,tenant,reports+'/admin/correction','POST',{...exact,correctionDigest:'0'.repeat(64),confirmed:true})).status).toBe(409);
  await approvalDesk.goto(app+workspace);
  const desk=approvalDesk.getByRole('region',{name:'Private household report release',exact:true});
  await desk.getByLabel('Completed visit').selectOption(first.visit.id);
  await desk.getByLabel('Existing household account user ID').fill(owner.id);
  await desk.getByRole('button',{name:'Check recipient and report'}).click();
  const correctionPanel=desk.getByRole('region',{name:'Approved owner checklist correction',exact:true});
  await expect(correctionPanel).toBeVisible();
  await correctionPanel.getByRole('button',{name:'Check approved correction'}).click();
  await expect(correctionPanel.getByText(/Planned activity: Completed → Adapted/)).toBeVisible();
  await correctionPanel.getByRole('checkbox').check();
  let releaseWrites=0;await approvalDesk.route(app+reports+'/admin/correction',async route=>{
   if(route.request().method()!=='POST')return route.continue();
   releaseWrites++;const response=await route.fetch({url:webUrl+reports+'/admin/correction',maxRedirects:0,headers:{
    ...await route.request().allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
   }});expect(response.status()).toBe(200);await route.abort('failed');
  },{times:1});
  await correctionPanel.getByRole('button',{name:'Release separate correction'}).click();
  await expect(correctionPanel.getByRole('status')).toContainText('Exact correction released');
  expect(releaseWrites).toBe(1);
  const after=await ownerRead();expect(after.body).toMatchObject({...exact,state:'released',correctionDigest,receipt:null});
  const addendumId=after.body.addendumId;
  expect(Object.keys(after.body).sort()).toEqual(['releaseId','reportDigest','state','correctionDigest','content','addendumId','receipt'].sort());
  for(const marker of [...privateMarkers,proposalId,manager.id,reviewer.id])expect(JSON.stringify(after.body)).not.toContain(marker);
  expect((await sameOrigin(approvalDesk,tenant,reports+'/admin/correction','POST',{...exact,correctionDigest,confirmed:true})).body.addendumId).toBe(addendumId);
  expect((await ownerRead(neighbor)).status).toBe(404);
  const addAck={...exact,addendumId,correctionDigest,confirmed:true};
  expect((await sameOrigin(neighbor,tenant,addendum,'POST',addAck)).status).toBe(404);
  expect((await sameOrigin(customer,tenant,addendum,'POST',{...addAck,correctionDigest:'0'.repeat(64)})).status).toBe(409);
  await customer.goto(app+'/app/pet-reports');await customer.getByRole('button',{name:'Load my reports'}).click();
  const card=customer.getByRole('article',{name:'Report for Moss on '+date});
  await expect(card.getByText(/Review acknowledged on/)).toBeVisible();
  const ownCorrection=card.getByRole('region',{name:'Owner checklist correction',exact:true});
  await ownCorrection.getByRole('button',{name:'Check for a checklist correction'}).click();
  await expect(ownCorrection.getByText(/Planned activity: Completed → Adapted/)).toBeVisible();
  let ackWrites=0;await customer.route(app+addendum,async route=>{
   if(route.request().method()!=='POST')return route.continue();
   ackWrites++;const response=await route.fetch({url:webUrl+addendum,maxRedirects:0,headers:{
    ...await route.request().allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
   }});expect(response.status()).toBe(200);await route.abort('failed');
  },{times:1});
  await ownCorrection.getByRole('checkbox').check();await ownCorrection.getByRole('button',{name:'Acknowledge correction'}).click();
  await expect(ownCorrection.getByRole('status')).toContainText('Exact correction acknowledgment recorded');
  expect(ackWrites).toBe(1);
  await customer.reload();await customer.getByRole('button',{name:'Load my reports'}).click();
  await ownCorrection.getByRole('button',{name:'Check for a checklist correction'}).click();
  await expect(ownCorrection.getByText(/Correction reviewed on/)).toBeVisible();
  const held=await ownerRead();expect(held.body.receipt.id).toMatch(/^[a-f0-9-]{36}$/);
  expect((await sameOrigin(customer,tenant,addendum,'POST',addAck)).body.receipt.id).toBe(held.body.receipt.id);
  expect((await sameOrigin(customer,tenant,reports)).body.reports[0].receipt).toEqual(originalReceipt);
  expect(await original()).toEqual(before);
  const count=await pg.query<{n:number}>("SELECT count(*)::int n FROM module_workflow_items WHERE tenant_id=$1 AND item_type='industry_v1:private_owner_report_correction_ack' AND data->>'addendumId'=$2",[tenant,addendumId]);
  expect(count.rows[0].n).toBe(1);
  expect(await customer.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  // Source-edition change must deny both release replay and owner read/write.
  await pg.query('UPDATE module_workflow_items SET version=version+1 WHERE id=$1 AND tenant_id=$2',[first.visit.id,tenant]);
  expect((await ownerRead()).status).toBe(404);
  expect((await sameOrigin(customer,tenant,addendum,'POST',addAck)).status).toBe(404);
  expect((await sameOrigin(approvalDesk,tenant,reports+'/admin/correction','POST',{...exact,correctionDigest,confirmed:true})).status).toBe(404);
  // Restore only the independent synthetic fixture version before isolating revocation.
  await pg.query('UPDATE module_workflow_items SET version=$1 WHERE id=$2 AND tenant_id=$3',[first.visit.version,first.visit.id,tenant]);
  expect((await ownerRead()).body.receipt.id).toBe(held.body.receipt.id);
  expect((await sameOrigin(approvalDesk,tenant,reports+'/admin','POST',{action:'revoke',releaseId,visitId:first.visit.id,recipientId:owner.id,expectedVersion:1})).body.state).toBe('revoked');
  expect((await ownerRead()).status).toBe(404);
 }finally{
  try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}
  finally{if(connected)await pg.end();await ownerContext.close();await otherContext.close();await reviewContext.close();}
 }
});
