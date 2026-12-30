import {expect,test,type Page} from '@playwright/test';
import {signInToExactAppRoot} from './exact-host-sso';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';

const slug='pet-service-manager',app='https://app.operatoros.net',auth='https://auth.operatoros.net';
const workspace='/app/apps/'+slug,operations='/api/modules/'+slug+'/industry-operations';
const reports=operations+'/owner-reports',practice=reports+'/practice',admin=reports+'/admin/practice';
type Row={id:string;status:string;version:number;data:Record<string,unknown>};
async function sameOrigin(page:Page,tenant:string,path:string,method='GET',payload?:object){
 return page.evaluate(async({tenant,path,method,payload})=>{
  const res=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
   headers:{'X-Tenant-Id':tenant,...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{})});
  return {status:res.status,body:await res.json(),cache:res.headers.get('cache-control')};
 },{tenant,path,method,payload});
}
test('Pet household independently receives and acknowledges approved practice and witnessed progress by exact purpose',async({page,request,browser,context})=>{
 test.setTimeout(150_000);
 const {database,apiUrl,rootUrl,webUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
 const tenant=process.env.OPERATOROS_PET_OWNER_REPORT_PILOT_TENANT_ID;
 expect(tenant).toMatch(/^[a-f0-9-]{36}$/);if(!tenant)throw Error('Dedicated pilot tenant required');
 expect(process.env.OPERATOROS_PET_OWNER_REPORT_PORTAL_ENABLED).toBe('1');
 const emails=['manager','owner-a','owner-b','independent-manager'].map(name=>'pet-portal-'+name+'-'+randomUUID()+'@example.test');
 const password='Synthetic-Pet-Portal-108!'+randomUUID(),staff='Synthetic care manager';
 const expected='Practiced settling calmly today.',instructions='Try two short calm-settle sessions at home.',goalName='Calm settle';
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
   const goal=await post('training_goal','Calm settle target',{petId:pet.id,goalLabel:goalName,targetPercent:80,minimumTrials:5});
   const edition=await post('homework_edition','Calm settle approved edition',{topic:'calm-settle',label:'Calm settle practice',revision:1,instructions,video:'https://www.youtube.com/watch?v=abcDEF12345'});
   const pack=await post('visit_package',name+' visit credits',{petId:pet.id,credits:3,noShowPolicy:'release'});
   const booked=await post('service_booking',name+' training visit',{petId:pet.id,date,startTime,duration:30,staff,
    location:privateMarkers[2],instruction:privateMarkers[3],followUp:'',workerQualificationId:qualification.id,packageId:pack.id});
   const entered=await sameOrigin(page,tenant,operations+'/'+booked.id,'PATCH',{status:'arrived',expectedVersion:booked.version});
   expect(entered.status,JSON.stringify(entered.body)).toBe(200);
   const arrived=entered.body as Row;
   const completed=await sameOrigin(page,tenant,operations+'/'+booked.id,'PATCH',{status:'completed',expectedVersion:arrived.version,
    data:{...arrived.data,followUp:privateMarkers[4],careOutcome:'as_planned',ownerSummary:summary,homeworkEditionId:edition.id,trainingGoalId:goal.id,observedAttempts:5,observedSuccesses:4,shareProgress:true}});
   expect(completed.status,JSON.stringify(completed.body)).toBe(200);
   return {house,pet,pack,goal,edition,visit:completed.body as Row};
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
  const exact={releaseId,reportDigest};
  const customer=await ownerContext.newPage(),neighbor=await otherContext.newPage(),approvalDesk=await reviewContext.newPage();
  await signInToExactAppRoot(customer,rootUrl,emails[1],password);
  await signInToExactAppRoot(neighbor,rootUrl,emails[2],password);
  await signInToExactAppRoot(approvalDesk,rootUrl,emails[3],password);
  const ack=await sameOrigin(customer,tenant,reports+'/acknowledge','POST',{...exact,confirmed:true});
  expect(ack.status).toBe(200);const originalReceipt=ack.body.receipt;
  type Purpose='homework'|'progress';
  const base=(purpose:Purpose)=>({...exact,purpose});
  const query=(purpose:Purpose)=>'?'+new URLSearchParams(base(purpose));
  const read=(purpose:Purpose,p:Page=customer)=>sameOrigin(p,tenant,practice+query(purpose));
  for(const purpose of ['homework','progress'] as const){
   expect((await read(purpose)).body).toEqual({...base(purpose),state:'none'});
   expect((await read(purpose,neighbor)).status).toBe(404);
   expect((await sameOrigin(approvalDesk,tenant,admin+query(purpose))).body.state).toBe('none');
  }

  const draft=await sameOrigin(approvalDesk,tenant,operations,'POST',{kind:'homework_handoff',title:'Exact independent practice review',data:{visitId:first.visit.id}});
  expect(draft.status,JSON.stringify(draft.body)).toBe(201);
  const approved=await sameOrigin(approvalDesk,tenant,operations+'/'+draft.body.id,'PATCH',{status:'acknowledged',expectedVersion:draft.body.version,data:draft.body.data});
  expect(approved.status,JSON.stringify(approved.body)).toBe(200);
  const handoff=approved.body as Row;
  expect(handoff.data.acknowledgedBy).toBe(reviewer.id);
  const achieved=await sameOrigin(approvalDesk,tenant,operations+'/'+first.goal.id,'PATCH',{status:'achieved',expectedVersion:first.goal.version,
   data:{...first.goal.data,achievementVisitId:first.visit.id,achievementVisitVersion:first.visit.version}});
  expect(achieved.status,JSON.stringify(achieved.body)).toBe(200);
  const witnesses=await pg.query<{id:string}>("SELECT id FROM module_workflow_items WHERE tenant_id=$1 AND item_type='industry_v1:private_training_goal_achievement' AND data->>'goalId'=$2",[tenant,first.goal.id]);
  expect(witnesses.rows).toHaveLength(1);const witnessId=witnesses.rows[0].id;
  const originals=[first.visit.id,first.pack.id,first.goal.id,first.edition.id,handoff.id,witnessId,releaseId,originalReceipt.id];
  const snapshot=async()=>(await pg.query("SELECT id,status,version,data FROM module_workflow_items WHERE id=ANY($1) ORDER BY id",[originals])).rows;
  const original=await snapshot();
  for(const purpose of ['homework','progress'] as const)expect((await read(purpose)).body).toEqual({...base(purpose),state:'none'});

  const hReview=await sameOrigin(approvalDesk,tenant,admin+query('homework'));expect(hReview.body).toMatchObject({...base('homework'),state:'available',content:{label:'Calm settle practice',date,edition:1,instructions}});
  const pReview=await sameOrigin(approvalDesk,tenant,admin+query('progress'));expect(pReview.body).toMatchObject({...base('progress'),state:'available',content:{label:goalName,date,successes:4,attempts:5}});
  const release=(purpose:Purpose,sourceDigest:string)=>({...base(purpose),action:'release',sourceDigest,confirmed:true});
  expect((await sameOrigin(customer,tenant,admin,'POST',release('homework',hReview.body.sourceDigest))).status).toBe(403);
  expect((await sameOrigin(approvalDesk,tenant,admin,'POST',release('progress',hReview.body.sourceDigest))).status).toBe(409);
  await approvalDesk.goto(app+workspace);
  const desk=approvalDesk.getByRole('region',{name:'Private household report release',exact:true});
  async function openManager(){
   await desk.getByLabel('Completed visit').selectOption(first.visit.id);await desk.getByLabel('Existing household account user ID').fill(owner.id);
   await desk.getByRole('button',{name:'Check recipient and report'}).click();
  }
  await openManager();
  const managerPractice=desk.getByRole('region',{name:'Owner practice release',exact:true}),managerProgress=desk.getByRole('region',{name:'Owner progress release',exact:true});
  await managerPractice.getByRole('button',{name:'Check approved practice'}).click();
  await expect(managerPractice.getByText(instructions,{exact:true})).toBeVisible();
  let writes=0;
  await approvalDesk.route(app+admin,async route=>{
   if(route.request().method()!=='POST')return route.continue();
   writes++;const response=await route.fetch({url:webUrl+admin,maxRedirects:0,headers:{
    ...await route.request().allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
   }});expect(response.status()).toBe(200);await route.abort('failed');
  },{times:1});
  await managerPractice.getByRole('checkbox').check();await managerPractice.getByRole('button',{name:'Release exact practice'}).click();
  await expect(managerPractice.getByRole('status')).toContainText('Exact separate release confirmed');expect(writes).toBe(1);
  const h=await read('homework');expect(h.body).toMatchObject({...base('homework'),state:'released',sourceDigest:hReview.body.sourceDigest,receipt:null});
  expect((await read('progress')).body).toEqual({...base('progress'),state:'none'});
  expect((await sameOrigin(approvalDesk,tenant,admin,'POST',release('homework',h.body.sourceDigest))).body.grantId).toBe(h.body.grantId);
  expect((await read('homework',neighbor)).status).toBe(404);
  for(const marker of [...privateMarkers,first.visit.id,first.pet.id,first.goal.id,first.edition.id,handoff.id,witnessId,reviewer.id,manager.id]){
   expect(JSON.stringify(h.body)).not.toContain(marker);
  }
  await managerProgress.getByRole('button',{name:'Check approved progress'}).click();await expect(managerProgress.getByText('Verified measurement: 4 of 5 successful attempts.')).toBeVisible();
  await managerProgress.getByRole('checkbox').check();await managerProgress.getByRole('button',{name:'Release exact progress'}).click();
  await expect(managerProgress.getByRole('status')).toContainText('Exact separate release confirmed');
  const p=await read('progress');expect(p.body).toMatchObject({...base('progress'),state:'released',sourceDigest:pReview.body.sourceDigest,receipt:null});
  expect((await read('progress',neighbor)).status).toBe(404);

  // Independently isolate expiry on the disposable fixture, then restore the
  // exact original timestamps before exercising the recipient acknowledgment.
  const originalGrantTime=await pg.query<{issued:string;expires:string}>("SELECT data->>'issuedAt' issued,data->>'expiresAt' expires FROM module_workflow_items WHERE id=$1 AND tenant_id=$2",[p.body.grantId,tenant]);
  const originalReportTime=await pg.query<{released:string}>("SELECT data->>'releasedAt' released FROM module_workflow_items WHERE id=$1 AND tenant_id=$2",[releaseId,tenant]);
  const past=new Date(Date.now()-60_000).toISOString(),issuedAt=new Date(Date.parse(past)-7*86_400_000).toISOString();
  await pg.query("UPDATE module_workflow_items SET data=jsonb_set(data,'{releasedAt}',to_jsonb($2::text)) WHERE id=$1 AND tenant_id=$3",[releaseId,new Date(Date.parse(issuedAt)-1000).toISOString(),tenant]);
  await pg.query("UPDATE module_workflow_items SET data=data||jsonb_build_object('issuedAt',$2::text,'expiresAt',$3::text) WHERE id=$1 AND tenant_id=$4",[p.body.grantId,issuedAt,past,tenant]);
  expect((await read('progress')).status).toBe(404);
  expect((await sameOrigin(approvalDesk,tenant,admin+query('progress'))).body.state).toBe('expired');
  await pg.query("UPDATE module_workflow_items SET data=jsonb_set(data,'{releasedAt}',to_jsonb($2::text)) WHERE id=$1 AND tenant_id=$3",[releaseId,originalReportTime.rows[0].released,tenant]);
  await pg.query("UPDATE module_workflow_items SET data=data||jsonb_build_object('issuedAt',$2::text,'expiresAt',$3::text) WHERE id=$1 AND tenant_id=$4",[p.body.grantId,originalGrantTime.rows[0].issued,originalGrantTime.rows[0].expires,tenant]);
  expect((await read('progress')).body.state).toBe('released');

  const acknowledge=(purpose:Purpose,g:{grantId:string;sourceDigest:string})=>({...base(purpose),grantId:g.grantId,sourceDigest:g.sourceDigest,confirmed:true});
  expect((await sameOrigin(neighbor,tenant,practice,'POST',acknowledge('homework',h.body))).status).toBe(404);
  expect((await sameOrigin(customer,tenant,practice,'POST',acknowledge('progress',h.body))).status).toBe(404);
  const feedbackPath=reports+'/practice-feedback',feedbackReviewPath=reports+'/admin/practice-feedback';
  const feedbackPin={...base('homework'),grantId:h.body.grantId,sourceDigest:h.body.sourceDigest};
  const feedbackQuery='?'+new URLSearchParams(feedbackPin);
  expect((await sameOrigin(customer,tenant,feedbackPath+feedbackQuery)).status).toBe(404);

  await customer.goto(app+'/app/pet-reports');await customer.getByRole('button',{name:'Load my reports'}).click();
  const card=customer.getByRole('article',{name:'Report for Moss on '+date});
  const ownerPractice=card.getByRole('region',{name:'Owner practice handoff',exact:true}),ownerProgress=card.getByRole('region',{name:'Owner progress handoff',exact:true});
  await ownerPractice.getByRole('button',{name:'Check for practice'}).click();await expect(ownerPractice.getByText(instructions,{exact:true})).toBeVisible();
  let ackWrites=0;
  await customer.route(app+practice,async route=>{
   if(route.request().method()!=='POST')return route.continue();
   ackWrites++;const response=await route.fetch({url:webUrl+practice,maxRedirects:0,headers:{
    ...await route.request().allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
   }});expect(response.status()).toBe(200);await route.abort('failed');
  },{times:1});
  await ownerPractice.getByRole('checkbox').check();await ownerPractice.getByRole('button',{name:'Acknowledge practice'}).click();
  await expect(ownerPractice.getByRole('status')).toContainText('Exact household acknowledgment recorded');expect(ackWrites).toBe(1);
  await ownerProgress.getByRole('button',{name:'Check for progress'}).click();await expect(ownerProgress.getByText('Verified measurement: 4 of 5 successful attempts.')).toBeVisible();
  await ownerProgress.getByRole('checkbox').check();await ownerProgress.getByRole('button',{name:'Acknowledge progress'}).click();
  await expect(ownerProgress.getByRole('status')).toContainText('Exact household acknowledgment recorded');
  const ha=(await read('homework')).body.receipt,pa=(await read('progress')).body.receipt;
  expect(ha.id).toMatch(/^[a-f0-9-]{36}$/);expect(pa.id).toMatch(/^[a-f0-9-]{36}$/);expect(ha.id).not.toBe(pa.id);
  expect((await sameOrigin(customer,tenant,practice,'POST',acknowledge('homework',h.body))).body.receipt).toEqual(ha);
  await customer.reload();await customer.getByRole('button',{name:'Load my reports'}).click();
  await ownerPractice.getByRole('button',{name:'Check for practice'}).click();await expect(ownerPractice.getByText(/You acknowledged on/)).toBeVisible();
  await ownerProgress.getByRole('button',{name:'Check for progress'}).click();await expect(ownerProgress.getByText(/You acknowledged on/)).toBeVisible();
  const daily=ownerPractice.getByRole('region',{name:'Daily at-home practice log',exact:true});
  await daily.getByRole('button',{name:'Check practice log'}).click();
  await daily.getByLabel("Today's practice experience").selectOption('need_help');
  await expect(daily.getByRole('button',{name:'Record today’s practice experience'})).toBeDisabled();
  await daily.getByRole('checkbox').check();await daily.getByRole('button',{name:'Record today’s practice experience'}).click();
  await expect(daily.getByRole('status')).toContainText('Exact daily practice self-report recorded');
  const feedback=await sameOrigin(customer,tenant,feedbackPath+feedbackQuery);expect(feedback.status).toBe(200);
  expect(feedback.body.entries).toHaveLength(1);expect(feedback.body.entries[0].choice).toBe('need_help');
  const feedbackEntry=feedback.body.entries[0],sameChoice={...feedbackPin,day:feedbackEntry.day,choice:'need_help',confirmed:true};
  expect((await sameOrigin(customer,tenant,feedbackPath,'POST',sameChoice)).body.entries).toEqual(feedback.body.entries);
  expect((await sameOrigin(customer,tenant,feedbackPath,'POST',{...sameChoice,choice:'practiced'})).status).toBe(409);
  expect((await sameOrigin(neighbor,tenant,feedbackPath+feedbackQuery)).status).toBe(404);
  expect((await sameOrigin(customer,tenant,feedbackReviewPath+feedbackQuery)).status).toBe(403);
  await daily.getByLabel("Correct today's practice experience").selectOption('practiced');
  await expect(daily.getByRole('button',{name:"Correct today's practice entry"})).toBeDisabled();
  await daily.getByLabel(/I confirm the corrected choice/).check();await daily.getByRole('button',{name:"Correct today's practice entry"}).click();
  await expect(daily.getByRole('status')).toContainText('Exact daily practice correction recorded');
  await expect(daily.getByText('Corrected from: Need help with the practice')).toBeVisible();
  const corrected=(await sameOrigin(customer,tenant,feedbackPath+feedbackQuery)).body.entries[0];
  expect(corrected.id).toBe(feedbackEntry.id);expect(corrected.choice).toBe('practiced');expect(corrected.correction.originalChoice).toBe('need_help');
  const staleReview={...feedbackPin,feedbackId:corrected.id,feedbackDay:corrected.day,disposition:'reviewed',confirmed:true};
  expect((await sameOrigin(page,tenant,feedbackReviewPath,'POST',staleReview)).status).toBe(409);

  expect(await customer.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  expect(await snapshot()).toEqual(original);
  expect((await sameOrigin(customer,tenant,reports)).body.reports[0].receipt).toEqual(originalReceipt);
  await approvalDesk.reload();await openManager();
  await managerPractice.getByRole('button',{name:'Check approved practice'}).click();await expect(managerPractice.getByText(/Household acknowledged on/)).toBeVisible();
  await managerProgress.getByRole('button',{name:'Check approved progress'}).click();await expect(managerProgress.getByText(/Household acknowledged on/)).toBeVisible();
  const dailyReview=managerPractice.getByRole('region',{name:'Daily household practice review',exact:true});
  await dailyReview.getByRole('button',{name:'Check practice log'}).click();
  await expect(dailyReview.getByText(/Corrected from: Need help with the practice/)).toBeVisible();await expect(dailyReview.getByText(/Practice attempted/)).toBeVisible();
  await dailyReview.getByRole('radio').check();await dailyReview.getByLabel('Review disposition').selectOption('follow_up_needed');
  await dailyReview.getByRole('checkbox').check();await dailyReview.getByRole('button',{name:'Save exact practice review'}).click();
  await expect(dailyReview.getByRole('status')).toContainText('Exact daily practice review recorded');
  const reviewed=(await sameOrigin(customer,tenant,feedbackPath+feedbackQuery)).body.entries[0];
  expect(reviewed.review.disposition).toBe('follow_up_needed');
  expect(reviewed.id).toBe(corrected.id);expect(reviewed.choice).toBe('practiced');
  expect(reviewed.correction).toEqual(corrected.correction);expect(reviewed.correction.originalChoice).toBe('need_help');
  expect(await snapshot()).toEqual(original);
  await managerPractice.getByRole('checkbox',{name:/withdrawing this exact practice access/}).check();await managerPractice.getByRole('button',{name:'Revoke exact practice'}).click();
  await expect(managerPractice.getByRole('status')).toContainText('Exact purpose access revoked');
  expect((await read('homework')).status).toBe(404);expect((await sameOrigin(customer,tenant,feedbackPath+feedbackQuery)).status).toBe(404);expect((await read('progress')).body.receipt).toEqual(pa);
  const revoked=await sameOrigin(approvalDesk,tenant,admin+query('homework'));expect(revoked.body).toMatchObject({state:'revoked',receipt:ha});expect(revoked.body.content).toBeUndefined();
  await pg.query('UPDATE module_workflow_items SET version=version+1 WHERE id=$1 AND tenant_id=$2',[witnessId,tenant]);
  expect((await read('progress')).status).toBe(404);expect((await sameOrigin(approvalDesk,tenant,admin+query('progress'))).body.state).toBe('stale');
  await pg.query('UPDATE module_workflow_items SET version=1 WHERE id=$1 AND tenant_id=$2',[witnessId,tenant]);
  expect((await read('progress')).body.receipt).toEqual(pa);
  const count=await pg.query<{n:number}>("SELECT count(*)::int n FROM module_workflow_items WHERE tenant_id=$1 AND item_type='industry_v1:private_owner_practice_ack'",[tenant]);expect(count.rows[0].n).toBe(2);
  expect(await snapshot()).toEqual(original);
  await pg.query('DELETE FROM tenant_users WHERE tenant_id=$1 AND user_id=$2',[tenant,owner.id]);
  expect((await read('progress')).status).toBe(404);
  await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'viewer')",[tenant,owner.id]);
  expect((await read('progress')).status).toBe(404);
 }finally{
  try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}
  finally{if(connected)await pg.end();await ownerContext.close();await otherContext.close();await reviewContext.close();}
 }
});
