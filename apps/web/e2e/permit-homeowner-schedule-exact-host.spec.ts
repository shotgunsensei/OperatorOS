import {expect,test,type Page,type BrowserContext,type Route} from '@playwright/test';
import {signInToExactAppRoot} from './exact-host-sso';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';

const slug='permit-warranty',app='https://app.operatoros.net',auth='https://auth.operatoros.net';
const workspace='/app/apps/'+slug,operations='/api/modules/'+slug+'/industry-operations',ownerPath='/app/homeowner-schedules';
const schedules='/api/modules/'+slug+'/homeowner-schedules';
type Row={id:string;version:number;status:string;data:Record<string,unknown>};
async function sameOrigin(page:Page,tenant:string,path:string,method='GET',payload?:object){
 return page.evaluate(async({tenant,path,method,payload})=>{
  const r=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
   headers:{'X-Tenant-Id':tenant,...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{})});
  return {status:r.status,body:await r.json(),cache:r.headers.get('cache-control')};
 },{tenant,path,method,payload});
}
test('Signed homeowner request becomes an exact independently reviewed native draft only after accepted-estimate handoff',async({page,request,browser,context})=>{
 test.setTimeout(270_000);
 const {database,apiUrl,rootUrl,webUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
 const tenant=process.env.OPERATOROS_PW_HOMEOWNER_PORTAL_PILOT_TENANT_ID;
 expect(tenant).toMatch(/^[a-f0-9-]{36}$/);if(!tenant)throw Error('Dedicated pilot tenant required');
 expect(process.env.OPERATOROS_PW_HOMEOWNER_PORTAL_ENABLED).toBe('1');
 const emails=['manager','homeowner','other','alternate-manager'].map(n=>'pw-schedule-'+n+'-'+randomUUID()+'@example.test');
 const password='Synthetic-Permit-Schedule-108!'+randomUUID();
 const privateWords=['PRIVATE JOB NAME','PRIVATE SITE','PRIVATE CUSTOMER','PRIVATE CREW','PRIVATE WORK AREA','PRIVATE DOCUMENT','PRIVATE RECORDER','PRIVATE PROOF','OTHER PROJECT ONLY'];
 const pg=new Client({connectionString:database.url});
 const householdContext=await browser.newContext({viewport:{width:390,height:844},ignoreHTTPSErrors:true,serviceWorkers:'block'});
 const otherContext=await browser.newContext({viewport:{width:390,height:844},ignoreHTTPSErrors:true,serviceWorkers:'block'});
 const alternateContext=await browser.newContext({viewport:{width:1440,height:900},ignoreHTTPSErrors:true,serviceWorkers:'block'});
 let promoted:string|undefined,connected=false;
 // One routing owner per context. A one-shot POST is consumed only by its
 // exact POST, not by a concurrent GET/readback. No page-handler fallback
 // competes with the context-wide origin fence or handles the same Route twice.
 const intercepts=new Map<BrowserContext,Map<string,(route:Route)=>Promise<void>>>();
 function interceptPost(target:Page,url:string,handler:(route:Route)=>Promise<void>){
  const handlers=intercepts.get(target.context());
  if(!handlers||handlers.has(url)||new URL(url).origin!==app)throw Error('Invalid exact-host POST interception.');
  handlers.set(url,handler);
 }

 try{
  const permitted=new Set([rootUrl,auth,app]);
  for(const [i,c] of [context,householdContext,otherContext,alternateContext].entries()){
   const handlers=new Map<string,(route:Route)=>Promise<void>>();intercepts.set(c,handlers);
   await c.route('**/*',async route=>{
    const req=route.request();if(!permitted.has(new URL(req.url()).origin)){await route.abort();return;}
    const handler=req.method()==='POST'?handlers.get(req.url()):undefined;
    if(handler){handlers.delete(req.url());await handler(route);return;}
    await route.continue({headers:{...req.headers(),'x-forwarded-for':'10.83.92.'+String(21+i)}});
   });
  }
  for(const [i,email] of emails.entries()){
   const r=await request.post(apiUrl+'/v1/auth/register',{headers:{host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net',
    'x-forwarded-proto':'https','x-forwarded-for':'10.83.93.'+String(21+i)},data:{email,password,name:'Synthetic Permit account '+i}});
   expect(r.status(),await r.text()).toBe(202);
  }
  await pg.connect();connected=true;
  const identities=await pg.query<{id:string;email:string;home:string}>('SELECT id,email,current_tenant_id AS home FROM users WHERE email=ANY($1)',[emails]);
  expect(identities.rows).toHaveLength(4);
  const [manager,homeowner,other,alternate]=emails.map(email=>identities.rows.find(r=>r.email===email)!);
  const modules=await pg.query<{id:string;status:string}>('SELECT id,status FROM modules WHERE slug=$1 AND base_url=$2 AND archived_at IS NULL',[slug,workspace]);
  expect(modules.rows).toHaveLength(1);const mod=modules.rows[0];
  if(mod.status==='coming_soon'){
   const result=await pg.query<{id:string}>("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon' RETURNING id",[mod.id]);
   promoted=result.rows[0]?.id;expect(promoted).toBe(mod.id);
  }else expect(['live','active','beta']).toContain(mod.status);
  await pg.query("INSERT INTO tenants(id,name,slug,type,owner_user_id,status) VALUES($1,'Synthetic Permit office',$2,'company',$3,'active')",[tenant,'pw-schedule-fixture-'+tenant,manager.id]);
  await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'owner'),($1,$3,'viewer'),($1,$4,'viewer'),($1,$5,'member')",[tenant,manager.id,homeowner.id,other.id,alternate.id]);
  await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id=ANY($2)',[tenant,[manager.id,homeowner.id,other.id,alternate.id]]);
  await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES($1,$2,'enabled','admin',true)",[tenant,mod.id]);
  await pg.query("INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES($1,$2,$3,'manager'),($1,$4,$3,'none'),($1,$5,$3,'none'),($1,$6,$3,'manager')",[tenant,manager.id,mod.id,homeowner.id,other.id,alternate.id]);
  await page.setViewportSize({width:1440,height:900});
  await signInToExactAppRoot(page,rootUrl,emails[0],password);
  const post=async(kind:string,title:string,data:object)=>{
   const r=await sameOrigin(page,tenant,operations,'POST',{kind,title,data});expect(r.status,JSON.stringify(r.body)).toBe(201);return r.body as Row;
  };
  const patch=async(row:Row,data:object,status?:string)=>{
   const r=await sameOrigin(page,tenant,operations+'/'+row.id,'PATCH',{expectedVersion:row.version,data,...(status?{status}:{})});
   expect(r.status,JSON.stringify(r.body)).toBe(200);return r.body as Row;
  };
  const day=(n:number)=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
  const job=await post('project',privateWords[0],{site:privateWords[1],owner:privateWords[2],targetDate:day(14)});
  const otherJob=await post('project',privateWords[8],{site:'Separate private site',owner:'Separate owner',targetDate:day(14)});
  const work=(projectId:string,title:string)=>post('crew_milestone',title,{projectId,crew:privateWords[3],workArea:privateWords[4],
   start:day(1),due:day(4),blocker:'',completed:'',completionNote:'',proofRef:''});
  const first=await work(job.id,'Internal lighting milestone');
  const started=await patch(first,{},'in_progress');
  const complete=await patch(started,{completed:day(4),completionNote:'Synthetic completion',proofRef:privateWords[7]},'complete');
  const turnover=await post('closeout',privateWords[5],{projectId:job.id,due:day(5),signedBy:'',note:privateWords[5]});
  await patch(turnover,{signedBy:privateWords[6]},'signed');
  const base='/api/modules/'+slug+'/projects/'+job.id;
  const packetRoute=base+'/closeout-packets',stage=base+'/homeowner-schedule-stage',release=stage+'/release';
  const packetReview=await sameOrigin(page,tenant,packetRoute+'/review');
  expect(packetReview.status,JSON.stringify(packetReview.body)).toBe(200);
  const packetResult=await sameOrigin(page,tenant,packetRoute,'POST',{expectedVersion:packetReview.body.expectedVersion,expectedSourceSha256:packetReview.body.sourceSha256,
   expectedPreviousSha256:packetReview.body.expectedPreviousSha256,requestId:randomUUID()});
  expect(packetResult.status,JSON.stringify(packetResult.body)).toBe(201);
  const packet=packetResult.body.packet;
  const candidates=(await sameOrigin(page,tenant,stage)).body.documentCandidates;
  expect(candidates.id).toBe(packet.id);expect(candidates.entries).toHaveLength(1);
  const doc=candidates.entries[0];
  // Use a date-bearing current milestone and exact allowlisted packet labels;
  // source changes invalidate rather than silently reprinting old information.
  const command={requestId:randomUUID(),expectedProjectVersion:job.version,previousDraftId:null,confirmed:true,
   entries:[{milestoneId:complete.id,expectedVersion:complete.version,label:'Lighting review',selectionPrompt:'Choose fixture finish'}],
   documents:{packetId:packet.id,packetSha256:packet.digest,selections:[{id:doc.id,sourceVersion:doc.sourceVersion,sha256:doc.sha256,label:'Final work reference'}]}};
  const staged=await sameOrigin(page,tenant,stage,'POST',command);expect(staged.status,JSON.stringify(staged.body)).toBe(201);
  const saved=staged.body.draft;
  const otherWork=await work(otherJob.id,'Separate milestone');
  const otherStage='/api/modules/'+slug+'/projects/'+otherJob.id+'/homeowner-schedule-stage';
  expect((await sameOrigin(page,tenant,otherStage,'POST',{requestId:randomUUID(),expectedProjectVersion:otherJob.version,previousDraftId:null,confirmed:true,
   entries:[{milestoneId:otherWork.id,expectedVersion:otherWork.version,label:'Other project schedule',selectionPrompt:null}]})).status).toBe(201);

  const customer=await householdContext.newPage(),neighbor=await otherContext.newPage(),secondManager=await alternateContext.newPage();
  await signInToExactAppRoot(customer,rootUrl,emails[1],password);await signInToExactAppRoot(neighbor,rootUrl,emails[2],password);await signInToExactAppRoot(secondManager,rootUrl,emails[3],password);
  const read=(p:Page=customer)=>sameOrigin(p,tenant,schedules);
  expect(await read()).toMatchObject({status:200,cache:'private, no-store',body:{tenantId:tenant,recipientId:homeowner.id,grants:[]}});
  expect((await read(neighbor)).body.grants).toEqual([]);
  expect((await sameOrigin(customer,tenant,operations)).status).toBe(403);
  expect([403,404]).toContain((await sameOrigin(customer,tenant,stage)).status);
  expect([403,404]).toContain((await sameOrigin(customer,tenant,release+'?recipientId='+homeowner.id)).status);
  expect([403,404]).toContain((await sameOrigin(customer,homeowner.home,schedules)).status);
  // Non-pilot manager availability is disabled even on a valid personal tenant.
  await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES($1,$2,'enabled','admin',true) ON CONFLICT(tenant_id,module_id) DO UPDATE SET status='enabled',allow_all_members=true",[manager.home,mod.id]);
  expect(await sameOrigin(page,manager.home,release+'/availability')).toMatchObject({status:200,body:{enabled:false,tenantId:manager.home}});
  const reviewed=await sameOrigin(page,tenant,release+'?recipientId='+homeowner.id);
  expect(reviewed.status,JSON.stringify(reviewed.body)).toBe(200);
  const grant={action:'release',recipientId:homeowner.id,membershipId:reviewed.body.recipient.membershipId,accessId:reviewed.body.recipient.accessId,draftId:saved.id,draftSha256:saved.sha256,priorGrantId:null,confirmed:true};
  expect((await sameOrigin(page,tenant,release,'POST',{...grant,draftSha256:'0'.repeat(64)})).status).toBe(409);
  expect([403,404]).toContain((await sameOrigin(customer,tenant,release,'POST',grant)).status);
  expect((await sameOrigin(page,tenant,otherStage+'/release','POST',grant)).status).toBe(409);

  await page.goto(app+workspace);
  await expect(page.getByRole('heading',{name:'Project Control Desk'})).toBeVisible();
  await page.getByRole('combobox',{name:/^Current project/}).selectOption(job.id);
  await page.getByRole('button',{name:'Turnover checklist',exact:true}).click();
  await page.getByText('Stage a homeowner schedule and selections',{exact:true}).click();
  const desk=page.getByRole('region',{name:'Verified homeowner schedule access',exact:true});
  await expect(desk).toBeVisible();
  const review=async()=>{await desk.getByLabel('Existing homeowner account user ID').fill(homeowner.id);await desk.getByRole('button',{name:'Check recipient and schedule'}).click();};
  await review();await expect(desk.getByText('Lighting review',{exact:true})).toBeVisible();
  await expect(desk.getByText('Final work reference · Reference only',{exact:true})).toBeVisible();
  await desk.getByRole('checkbox').check();
  let posts=0;
  interceptPost(page,app+release,async rt=>{
   posts++;const res=await rt.fetch({url:webUrl+release,maxRedirects:0,headers:{...await rt.request().allHeaders(),
    host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});
   expect(res.status()).toBe(200);await rt.abort('failed');
  });
  await desk.getByRole('button',{name:'Release exact homeowner schedule'}).click();
  await expect(desk.getByRole('status')).toHaveText('Exact homeowner schedule access released. No message was sent.');expect(posts).toBe(1);
  expect(await desk.getByRole('link',{name:'Open private schedule page'}).getAttribute('href')).toBe(ownerPath);
  const actual=await read();
  expect(actual.status).toBe(200);expect(actual.cache).toBe('private, no-store');expect(actual.body.grants).toHaveLength(1);
  expect(actual.body.grants[0].preview).toEqual({display:[{label:'Lighting review',selectionPrompt:'Choose fixture finish',plannedStart:day(1),plannedThrough:day(4)}],
   documents:[{label:'Final work reference',availability:'reference_only'}]});
  const serialized=JSON.stringify(actual.body);
  for(const word of [...privateWords,job.id,otherJob.id,complete.id,packet.id,turnover.id,'Other project schedule'])expect(serialized).not.toContain(word);
  expect((await read(neighbor)).body.grants).toEqual([]);
  const original=await pg.query("SELECT id,status,version,data FROM module_workflow_items WHERE id=ANY($1) ORDER BY id",[[job.id,complete.id,turnover.id,saved.id]]);
  await customer.goto(app+ownerPath);
  const load=()=>customer.getByRole('button',{name:'Load my schedules'}).click();
  await load();await expect(customer.getByRole('article',{name:'Shared homeowner schedule'})).toBeVisible();
  await expect(customer.getByText('Choose fixture finish',{exact:false})).toBeVisible();
  await expect(customer.getByText('Final work reference · Reference only',{exact:true})).toBeVisible();
  expect(await customer.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  expect(await customer.getByRole('link',{name:/download/i}).count()).toBe(0);
  await neighbor.goto(app+ownerPath);await neighbor.getByRole('button',{name:'Load my schedules'}).click();
  await expect(neighbor.getByText('No current homeowner schedules are available for this account.')).toBeVisible();

  // A separate explicit viewed-only receipt is bound to the current released display.
  const receiptPath=schedules+'/viewed-receipt',viewedGrant=actual.body.grants[0].grantId;
  await customer.getByLabel('I viewed this exact schedule edition only.').check();
  await customer.getByRole('button',{name:'Record that I viewed this schedule'}).click();
  await expect(customer.getByText('Exact viewed-only receipt verified. No schedule, selection or contract was approved.',{exact:true})).toBeVisible();
  const ownerViewed=await sameOrigin(customer,tenant,receiptPath+'?grantId='+viewedGrant);
  expect(ownerViewed.status).toBe(200);expect(ownerViewed.body.receipt.id).toMatch(/^[a-f0-9-]{36}$/);expect(ownerViewed.cache).toBe('private, no-store');
  expect((await sameOrigin(neighbor,tenant,receiptPath+'?grantId='+viewedGrant)).status).toBe(404);
  expect((await sameOrigin(page,tenant,release+'/viewed-receipt?grantId='+viewedGrant+'&recipientId='+homeowner.id)).body).toEqual(ownerViewed.body);

  // Phone submits one proposal against the exact reviewed line. Lose the
  // first committed POST response; the authenticated GET recovers the original.
  const changePath=schedules+'/change-requests',reviewPath=release+'/change-requests';
  const initial=(await read()).body.grants[0],choice=initial.changeOptions[0];
  expect(choice).toMatchObject({itemIndex:0,kinds:['date_review','selection_review']});
  expect(initial.changeRequests).toEqual([]);
  const nativeSnapshot=async()=>(await pg.query("SELECT id,status,version,data FROM module_workflow_items WHERE tenant_id=$1 AND data->>'projectId'=$2 AND item_type NOT IN ('industry_v1:private_homeowner_schedule_change_request','industry_v1:private_homeowner_schedule_change_receipt') ORDER BY id",[tenant,job.id])).rows;
  const nativeBefore=await nativeSnapshot();
  // The item is an explicitly labelled view, so select its form by the only
  // currently authorized proposal field, independent of the surrounding card.
  await customer.getByLabel('Proposed start date').fill(day(8));
  await customer.getByLabel('I understand this is a request for review, not an approved change or appointment.').check();
  let ownerWrites=0;let captured:Record<string,unknown>={};
  interceptPost(customer,app+changePath,async rt=>{
   ownerWrites++;captured=rt.request().postDataJSON();const res=await rt.fetch({url:webUrl+changePath,maxRedirects:0,headers:{...await rt.request().allHeaders(),
    host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});
   expect(res.status()).toBe(200);await rt.abort('failed');
  });
  await customer.getByRole('button',{name:'Submit change request'}).click();
  await expect(customer.getByText('Exact change request recorded. No change was authorized.',{exact:true})).toBeVisible();
  expect(ownerWrites).toBe(1);expect(captured).toMatchObject({grantId:initial.grantId,itemIndex:0,itemDigest:choice.itemDigest,kind:'date_review',requestedValue:day(8)});
  const pending=(await read()).body.grants[0].changeRequests;
  expect(pending).toHaveLength(1);expect(pending[0]).toMatchObject({status:'pending',decision:null,requestId:captured.requestId,requestedValue:day(8)});
  const requestRow=pending[0];
  expect((await sameOrigin(customer,tenant,changePath,'POST',captured)).body).toEqual({requestId:requestRow.id,state:'recorded'});
  expect((await sameOrigin(customer,tenant,changePath,'POST',{...captured,requestId:randomUUID()})).status).toBe(409);
  expect((await sameOrigin(customer,tenant,changePath,'POST',{...captured,requestedValue:day(9)})).status).toBe(409);
  expect((await sameOrigin(customer,tenant,changePath,'POST',{...captured,itemDigest:'0'.repeat(64),requestId:randomUUID()})).status).toBe(409);
  expect((await sameOrigin(neighbor,tenant,changePath,'POST',captured)).status).toBe(404);
  expect([403,404]).toContain((await sameOrigin(page,tenant,changePath,'POST',captured)).status);
  expect([403,404]).toContain((await sameOrigin(customer,homeowner.home,changePath,'POST',captured)).status);
  const reviewCommand={recipientId:homeowner.id,grantId:initial.grantId,requestId:requestRow.id,requestDigest:requestRow.requestDigest,disposition:'refer_for_review',confirmed:true};
  expect([403,404]).toContain((await sameOrigin(customer,tenant,reviewPath,'POST',reviewCommand)).status);
  expect((await sameOrigin(page,tenant,otherStage+'/release/change-requests','POST',reviewCommand)).status).toBe(404);
  expect((await sameOrigin(page,tenant,reviewPath,'POST',{...reviewCommand,requestDigest:'0'.repeat(64)})).status).toBe(409);
  await review();
  const requestsDesk=desk.getByRole('region',{name:'Homeowner change request review'});
  await expect(requestsDesk.getByText('Awaiting contractor review',{exact:true})).toBeVisible();
  await requestsDesk.getByLabel('Review outcome').selectOption('refer_for_review');
  await requestsDesk.getByLabel('I reviewed this exact homeowner request and confirm this is not an authorization to change the job.').check();
  let decisionWrites=0;
  interceptPost(page,app+reviewPath,async rt=>{
   decisionWrites++;expect(rt.request().postDataJSON()).toEqual(reviewCommand);
   const res=await rt.fetch({url:webUrl+reviewPath,maxRedirects:0,headers:{...await rt.request().allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});
   expect(res.status()).toBe(200);await rt.abort('failed');
  });
  await requestsDesk.getByRole('button',{name:'Record request decision'}).click();
  await expect(desk.getByText('Exact request decision recorded. No change was authorized.',{exact:true})).toBeVisible();
  expect(decisionWrites).toBe(1);
  const decided=(await read()).body.grants[0].changeRequests[0];
  expect(decided).toMatchObject({id:requestRow.id,status:'refer_for_review',decision:{disposition:'refer_for_review'}});
  expect((await sameOrigin(page,tenant,reviewPath,'POST',reviewCommand)).body).toEqual({receiptId:decided.decision.id,state:'refer_for_review'});
  expect((await sameOrigin(page,tenant,reviewPath,'POST',{...reviewCommand,disposition:'not_proceeding'})).status).toBe(409);
  await load();await expect(customer.getByText('Referred for internal review',{exact:true})).toBeVisible();
  await expect(customer.getByText('Review receipt '+decided.decision.id,{exact:false})).toBeVisible();
  expect((await read(neighbor)).body.grants).toEqual([]);
  // The second allowed proposal is the explicit requested selection. Keep it
  // pending so a subsequent source change can prove no stale manager decision.
  const selection={...captured,requestId:randomUUID(),kind:'selection_review',requestedValue:'Brushed nickel'};
  expect((await sameOrigin(customer,tenant,changePath,'POST',selection)).status).toBe(200);
  const openSelection=(await read()).body.grants[0].changeRequests.find((r:Record<string,unknown>)=>r.kind==='selection_review');
  expect(openSelection).toMatchObject({status:'pending',requestedValue:'Brushed nickel'});
  const staleDecision={...reviewCommand,requestId:openSelection.id,requestDigest:openSelection.requestDigest};
  expect(await nativeSnapshot()).toEqual(nativeBefore);


  // A referral is not a draft. Record an accepted estimate through native
  // estimate workflow before deliberately creating a linked internal draft.
  const nativePath=reviewPath+'/native-draft';
  await review();
  await expect(requestsDesk.getByText('No eligible accepted estimate is available.',{exact:false})).toBeVisible();
  const makeEstimate=async(projectId:string,title:string)=>{
   const draft=await post('job_estimate',title,{projectId,scope:'PRIVATE ESTIMATE SCOPE',laborCents:'60000',materialCents:'40000',allowanceCents:'10000',
    validThrough:day(14),presentedOn:'',decidedOn:'',decisionBy:'',approvalRef:''});
   const presented=await patch(draft,{presentedOn:day(0)},'presented');
   return patch(presented,{decidedOn:day(0),decisionBy:'PRIVATE APPROVER',approvalRef:'PRIVATE APPROVAL REF'},'accepted');
  };
  const estimate=await makeEstimate(job.id,'PRIVATE ACCEPTED ESTIMATE');
  const foreignEstimate=await makeEstimate(otherJob.id,'OTHER ACCEPTED ESTIMATE');
  await review();
  const selectedReview=(await sameOrigin(page,tenant,release+'?recipientId='+homeowner.id)).body;
  expect(selectedReview.estimateOptions).toHaveLength(1);
  const est=selectedReview.estimateOptions[0];
  expect(est).toMatchObject({id:estimate.id,version:estimate.version,title:'PRIVATE ACCEPTED ESTIMATE',baselineCents:110000});
  const nativeForm=requestsDesk.getByRole('region',{name:'Create linked internal change-order draft'});
  await expect(nativeForm).toBeVisible();
  const handoffBase={recipientId:homeowner.id,grantId:initial.grantId,requestId:requestRow.id,requestDigest:requestRow.requestDigest,
   decisionId:decided.decision.id,commandId:randomUUID(),estimateId:est.id,estimateVersion:est.version,estimateDigest:est.estimateDigest,
   title:'Verified homeowner date review draft',scope:'Review labor and access arrangements',reason:'PRIVATE CONTRACTOR REVIEW',
   costDeltaCents:'12550',scheduleDeltaDays:'2',confirmed:true};
  expect([403,404]).toContain((await sameOrigin(customer,tenant,nativePath,'POST',handoffBase)).status);
  expect((await sameOrigin(page,tenant,otherStage+'/release/change-requests/native-draft','POST',handoffBase)).status).toBe(404);
  expect((await sameOrigin(page,tenant,nativePath,'POST',{...handoffBase,estimateId:foreignEstimate.id,estimateVersion:foreignEstimate.version})).status).toBe(404);
  expect((await sameOrigin(page,tenant,nativePath,'POST',{...handoffBase,requestId:openSelection.id,requestDigest:openSelection.requestDigest})).status).toBe(409);
  expect((await sameOrigin(page,tenant,nativePath,'POST',{...handoffBase,decisionId:randomUUID()})).status).toBe(409);
  expect((await sameOrigin(page,tenant,nativePath,'POST',{...handoffBase,estimateDigest:'0'.repeat(64)})).status).toBe(409);
  expect((await sameOrigin(page,tenant,nativePath,'POST',{...handoffBase,costDeltaCents:'-110000'})).status).toBe(409);
  const nativeRows=async()=>(await pg.query("SELECT id,status,version,data,title FROM module_workflow_items WHERE tenant_id=$1 AND item_type='industry_v1:change_order_plan' AND data->>'estimateId'=$2 ORDER BY id",[tenant,estimate.id])).rows;
  expect(await nativeRows()).toEqual([]);
  const nativeOriginal=await nativeSnapshot();
  await nativeForm.getByLabel('Handoff accepted estimate').selectOption(estimate.id);
  await nativeForm.getByLabel('Linked proposal title').fill(handoffBase.title);
  await nativeForm.getByLabel('Contractor-reviewed scope').fill(handoffBase.scope);
  await nativeForm.getByLabel('Internal draft reason').fill(handoffBase.reason);
  await nativeForm.getByLabel('Reviewed cost impact in USD').fill('125.50');
  await nativeForm.getByLabel('Reviewed whole-day impact').fill('2');
  await nativeForm.getByLabel('I reviewed this exact referral, estimate, scope and impacts, and authorize creating only an internal draft.').check();
  // A known real stale estimate-version conflict preserves the form and does
  // not claim success even though exact readback returns current facts.
  let rejectedWrites=0;
  interceptPost(page,app+nativePath,async rt=>{
   rejectedWrites++;const body=rt.request().postDataJSON();
   const res=await rt.fetch({url:webUrl+nativePath,maxRedirects:0,headers:{...await rt.request().allHeaders(),host:'app.operatoros.net',
    'x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'},postData:JSON.stringify({...body,estimateVersion:body.estimateVersion+1})});
   expect(res.status()).toBe(409);await rt.fulfill({response:res});
  });
  await nativeForm.getByRole('button',{name:'Create linked native draft'}).click();
  await expect(desk.getByText('Draft command refused. Review the current facts before another action.',{exact:true})).toBeVisible();
  expect(rejectedWrites).toBe(1);expect(await nativeRows()).toEqual([]);
  await expect(nativeForm.getByLabel('Linked proposal title')).toHaveValue(handoffBase.title);
  await expect(nativeForm.getByLabel('Reviewed cost impact in USD')).toHaveValue('125.50');
  // Deliberate new action: committed response is lost, and only original
  // command + random salt digest from exact GET can confirm.
  let nativeWrites=0,nativeCommand:Record<string,unknown>={};
  interceptPost(page,app+nativePath,async rt=>{
   nativeWrites++;nativeCommand=rt.request().postDataJSON();
   const res=await rt.fetch({url:webUrl+nativePath,maxRedirects:0,headers:{...await rt.request().allHeaders(),host:'app.operatoros.net',
    'x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});
   expect(res.status()).toBe(200);await rt.abort('failed');
  });
  await nativeForm.getByRole('button',{name:'Create linked native draft'}).click();
  await expect(desk.getByText('Exact linked native draft recorded. No change was authorized.',{exact:true})).toBeVisible();
  expect(nativeWrites).toBe(1);
  const plans=await nativeRows();expect(plans).toHaveLength(1);
  const linked=plans[0];expect(linked).toMatchObject({status:'draft',version:1,title:handoffBase.title,
    data:{estimateId:estimate.id,costDeltaCents:'12550',scheduleDeltaDays:'2',reason:handoffBase.reason,
      scope:'Homeowner requested planned start date review for Lighting review: '+day(8)+'. Contractor-reviewed scope: '+handoffBase.scope}});
  const managerView=(await sameOrigin(page,tenant,release+'?recipientId='+homeowner.id)).body;
  const linkedReview=managerView.changeRequests.find((r:Record<string,unknown>)=>r.id===requestRow.id);
  expect(linkedReview).toMatchObject({nativeDraftId:linked.id,handoff:{state:'draft_recorded'},recovery:{commandId:nativeCommand.commandId}});
  expect(linkedReview.recovery.commandSalt).toMatch(/^[a-f0-9]{64}$/);
  const fromOtherManager=(await sameOrigin(secondManager,tenant,release+'?recipientId='+homeowner.id)).body;
  const otherReview=fromOtherManager.changeRequests.find((r:Record<string,unknown>)=>r.id===requestRow.id);
  expect(otherReview.nativeDraftId).toBe(linked.id);expect(otherReview.recovery).toBeUndefined();
  expect((await sameOrigin(secondManager,tenant,nativePath,'POST',nativeCommand)).status).toBe(409);
  expect((await sameOrigin(page,tenant,nativePath,'POST',nativeCommand)).body).toEqual({handoffId:linkedReview.handoff.id,nativeDraftId:linked.id,state:'draft_recorded'});
  expect((await sameOrigin(page,tenant,nativePath,'POST',{...nativeCommand,commandId:randomUUID()})).status).toBe(409);
  expect((await sameOrigin(page,tenant,nativePath,'POST',{...nativeCommand,costDeltaCents:'12650'})).status).toBe(409);
  expect(await nativeRows()).toEqual(plans);
  const ownerHandoff=(await read()).body;
  expect(ownerHandoff.grants[0].changeRequests.find((r:Record<string,unknown>)=>r.id===requestRow.id).handoff)
   .toEqual({id:linkedReview.handoff.id,recordedAt:linkedReview.handoff.recordedAt,state:'draft_recorded'});
  const ownerText=JSON.stringify(ownerHandoff);
  for(const hidden of [linked.id,estimate.id,handoffBase.title,handoffBase.reason,'PRIVATE ACCEPTED ESTIMATE','"costDeltaCents":"12550"','commandSalt','commandDigest','nativeDraftId','estimateOptions','recovery'])
   expect(ownerText).not.toContain(hidden);
  await load();await expect(customer.getByText('Contractor recorded an internal proposal draft.',{exact:false})).toBeVisible();
  // Actual native application view refreshes and opens the created record.
  // Deliberately mark ready through the existing control, never approve.
  await requestsDesk.getByRole('button',{name:'Open change-order planning'}).click();
  const nativeDesk=page.getByRole('region',{name:'Change-order planning'});
  await expect(nativeDesk).toBeVisible();
  const nativeCard=nativeDesk.locator('article').filter({has:page.getByRole('heading',{name:handoffBase.title+' · draft',exact:true})});
  await expect(nativeCard).toBeVisible();await expect(nativeCard).toContainText('Proposed change $125.50');
  await nativeCard.getByRole('button',{name:'Mark ready for internal review'}).click();
  await expect(nativeDesk.getByRole('heading',{name:handoffBase.title+' · ready for review',exact:true})).toBeVisible();
  expect((await nativeRows())[0]).toMatchObject({id:linked.id,status:'ready_for_review',version:2});
  expect((await sameOrigin(page,tenant,nativePath,'POST',nativeCommand)).status).toBe(409);
  await load();await expect(customer.getByText('Previous internal draft handoff is historical;', {exact:false})).toBeVisible();
  const approval=await pg.query("SELECT id FROM module_workflow_items WHERE tenant_id=$1 AND item_type='construction_cost_change_approval_v1'",[tenant]);
  expect(approval.rows).toEqual([]);
  // The job and original estimate/schedule sources never changed.
  expect((await nativeSnapshot()).filter(x=>x.id!==linkedReview.handoff.id)).toEqual(nativeOriginal);
  await page.getByRole('button',{name:'Turnover checklist',exact:true}).click();
  await page.getByText('Stage a homeowner schedule and selections',{exact:true}).click();
  await expect(desk).toBeVisible();

  // A different closeout requirement invalidates the exact packet document
  // reference; the original stage, project and authorized native proof are unchanged.
  await post('closeout','New internal requirement',{projectId:job.id,due:day(7),signedBy:'',note:''});
  expect((await read()).body.grants).toEqual([]);
  expect((await sameOrigin(page,tenant,reviewPath,'POST',staleDecision)).status).toBe(404);
  expect((await sameOrigin(page,tenant,nativePath,'POST',nativeCommand)).status).toBe(404);
  expect((await sameOrigin(customer,tenant,changePath,'POST',selection)).status).toBe(404);
  await load();await expect(customer.getByText('No current homeowner schedules are available for this account.')).toBeVisible();
  await expect(customer.getByText('Lighting review',{exact:true})).toHaveCount(0);
  await review();await expect(desk.getByRole('status')).toContainText('stale');
  await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Revoke exact homeowner schedule'}).click();
  await expect(desk.getByRole('status')).toHaveText('Exact homeowner schedule access revoked.');
  expect((await sameOrigin(page,tenant,reviewPath,'POST',staleDecision)).status).toBe(404);
  expect((await sameOrigin(page,tenant,nativePath,'POST',nativeCommand)).status).toBe(404);
  expect((await sameOrigin(customer,tenant,changePath,'POST',selection)).status).toBe(404);
  const after=await pg.query("SELECT id,status,version,data FROM module_workflow_items WHERE id=ANY($1) ORDER BY id",[[job.id,complete.id,turnover.id,saved.id]]);
  expect(after.rows).toEqual(original.rows);
  const second=await sameOrigin(page,tenant,stage,'POST',{...command,requestId:randomUUID(),previousDraftId:saved.id,
   entries:[{milestoneId:complete.id,expectedVersion:complete.version,label:'Current lighting schedule',selectionPrompt:'Review fixture finish'}],documents:undefined});
  expect(second.status,JSON.stringify(second.body)).toBe(201);
  const newer=await sameOrigin(page,tenant,release+'?recipientId='+homeowner.id);
  expect(newer.body).toMatchObject({state:'revoked',canRelease:true});
  const released=await sameOrigin(page,tenant,release,'POST',{action:'release',recipientId:homeowner.id,membershipId:newer.body.recipient.membershipId,
   accessId:newer.body.recipient.accessId,draftId:newer.body.draftId,draftSha256:newer.body.draftSha256,priorGrantId:newer.body.priorGrantId,confirmed:true});
  expect(released.status).toBe(200);
  expect((await read()).body.grants[0].preview.display[0].label).toBe('Current lighting schedule');
  expect((await read()).body.grants[0].changeRequests).toEqual([]);
  await load();
  const group=customer.getByRole('region',{name:'Prepare several change requests'});
  await group.getByRole('button',{name:'Prepare several changes together'}).click();
  await group.getByLabel('Current lighting schedule / Proposed date').fill(day(9));
  await group.getByLabel('Current lighting schedule / Requested selection').fill('Matte black');
  await group.getByRole('checkbox').check();
  let groupedWrites=0;
  interceptPost(customer,app+changePath,async rt=>{groupedWrites++;const payload=rt.request().postDataJSON();expect(payload.items).toHaveLength(2);
   const res=await rt.fetch({url:webUrl+changePath,maxRedirects:0,headers:{...await rt.request().allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});
   expect(res.status()).toBe(200);await rt.abort('failed');
  });
  await group.getByRole('button',{name:'Submit grouped change requests'}).click();
  await expect(customer.getByText('Exact grouped change requests recorded. No change was authorized.',{exact:true})).toBeVisible();
  expect(groupedWrites).toBe(1);
  expect((await read()).body.grants[0].changeRequests).toHaveLength(2);
  expect(await customer.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  // PW-14: the existing schedule grant does not authorize defect reporting.
  // Use the same exact-host identities and database to avoid another login budget.
  if(process.env.OPERATOROS_PW_HOMEOWNER_DEFECT_ENABLED==='1'){
   const defectPath='/api/modules/'+slug+'/homeowner-defects',managerPath=base+'/homeowner-defect-intake';
   expect((await sameOrigin(customer,tenant,defectPath)).body.grants).toEqual([]);
   await page.goto(app+workspace);await page.getByRole('combobox',{name:/^Current project/}).selectOption(job.id);
   await page.getByRole('button',{name:'Warranty callbacks',exact:true}).click();
   const defectDesk=page.getByRole('region',{name:'Private homeowner defect intake'});
   await expect(defectDesk).toBeVisible();await defectDesk.getByLabel('Verified homeowner account ID').fill(homeowner.id);
   await defectDesk.getByRole('button',{name:'Review recipient'}).click();await expect(defectDesk.getByText(/Verified account:/)).toBeVisible();
   await defectDesk.getByLabel('Homeowner-safe job label').fill('Kitchen fittings');await defectDesk.getByRole('checkbox').check();
   await defectDesk.getByRole('button',{name:'Release defect intake'}).click();await expect(defectDesk.getByRole('status')).toHaveText('Exact action recorded and verified.');
   await customer.goto(app+ownerPath);const privateDesk=customer.getByRole('region',{name:'My defect reports'});await expect(privateDesk).toBeVisible();
   await expect(privateDesk.getByText('Kitchen fittings',{exact:true})).toBeVisible();expect(await customer.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
   await privateDesk.getByLabel('Describe the defect').fill('Cabinet hinge loose');await privateDesk.getByRole('checkbox').check();
   let writes=0;
   interceptPost(customer,app+defectPath,async rt=>{writes++;const res=await rt.fetch({url:webUrl+defectPath,maxRedirects:0,headers:{...await rt.request().allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});expect(res.status()).toBe(200);await rt.abort('failed');});
   await privateDesk.getByRole('button',{name:'Submit defect report'}).click();await expect(privateDesk.getByRole('status')).toContainText('Exact report recorded');expect(writes).toBe(1);
   expect((await sameOrigin(neighbor,tenant,defectPath)).body.grants).toEqual([]);
   await defectDesk.getByRole('button',{name:'Review recipient'}).click();await expect(defectDesk.getByText('Cabinet hinge loose',{exact:true})).toBeVisible();
   await defectDesk.getByRole('button',{name:'Refer for internal callback'}).click();await expect(defectDesk.getByText('Referred for callback review',{exact:true})).toBeVisible();
   const before=await pg.query("SELECT id FROM module_workflow_items WHERE tenant_id=$1 AND item_type='industry_v1:warranty'",[tenant]);expect(before.rows).toEqual([]);
   await defectDesk.getByLabel('Callback title').fill('Review kitchen hinge');await defectDesk.getByLabel('Reviewed contact').fill('Private verified callback contact');await defectDesk.getByLabel('Internal callback note').fill('Private staff-facing callback note');await defectDesk.getByLabel('Follow-up date').fill(day(1));await defectDesk.getByRole('checkbox').check();
   let callbacks=0;interceptPost(page,app+managerPath,async rt=>{callbacks++;const res=await rt.fetch({url:webUrl+managerPath,maxRedirects:0,headers:{...await rt.request().allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});expect(res.status()).toBe(200);await rt.abort('failed');});
   await defectDesk.getByRole('button',{name:'Create native callback'}).click();await expect(defectDesk.getByRole('status')).toHaveText('Exact action recorded and verified.');expect(callbacks).toBe(1);
   const native=await pg.query("SELECT id,status,data FROM module_workflow_items WHERE tenant_id=$1 AND item_type='industry_v1:warranty'",[tenant]);expect(native.rows).toHaveLength(1);expect(native.rows[0]).toMatchObject({status:'reported',data:{projectId:job.id}});
   await privateDesk.getByRole('button',{name:'Reload my defect reports'}).click();await expect(privateDesk.getByText('Internal callback recorded',{exact:true})).toBeVisible();
   const projection=JSON.stringify((await sameOrigin(customer,tenant,defectPath)).body);for(const secret of [native.rows[0].id,job.id,'Private staff-facing callback note','Private verified callback contact','reportDigest','callbackId','commandDigest'])expect(projection).not.toContain(secret);
   // Deliberate queue refresh only after the exact receipt has remained visible.
   await defectDesk.getByRole('button',{name:'Refresh callback queue'}).click();await expect(page.getByRole('heading',{name:'Review kitchen hinge',exact:true})).toBeVisible();
   await defectDesk.getByLabel('Verified homeowner account ID').fill(homeowner.id);await defectDesk.getByRole('button',{name:'Review recipient'}).click();await expect(defectDesk.getByText('Internal callback recorded',{exact:true})).toBeVisible();
   await defectDesk.getByRole('button',{name:'Revoke defect intake'}).click();await expect(defectDesk.getByRole('status')).toHaveText('Exact action recorded and verified.');
   await privateDesk.getByRole('button',{name:'Reload my defect reports'}).click();await expect(privateDesk).toHaveCount(0);expect((await sameOrigin(customer,tenant,defectPath)).body.grants).toEqual([]);
  }
  // Deleting/rejoining the same viewer must not inherit prior authorization.
  await pg.query('DELETE FROM tenant_users WHERE tenant_id=$1 AND user_id=$2',[tenant,homeowner.id]);
  await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'viewer')",[tenant,homeowner.id]);
  const deny=await read();expect([200,404]).toContain(deny.status);
  if(deny.status===200)expect(deny.body.grants).toEqual([]);
  const grants=await pg.query("SELECT status,version,data FROM module_workflow_items WHERE tenant_id=$1 AND item_type='industry_v1:private_homeowner_schedule_release' ORDER BY (data->>'generation')::int",[tenant]);
  expect(grants.rows).toHaveLength(2);expect(grants.rows.map(x=>[x.status,x.version])).toEqual([['revoked',2],['active',1]]);
  // The private grant carries its issuing and revoking actor; neither private
  // release identity nor project ID should persist in the generic feed.
  const generic=await pg.query("SELECT id FROM activity_feed WHERE tenant_id=$1 AND (entity_type IN ('industry_v1:private_homeowner_schedule_release','industry_v1:private_homeowner_schedule_change_request','industry_v1:private_homeowner_schedule_change_receipt','industry_v1:private_homeowner_change_native_handoff') OR action IN ('permit_homeowner_schedule_released','permit_homeowner_schedule_revoked'))",[tenant]);
  expect(generic.rows).toEqual([]);
  const privateRequests=await pg.query("SELECT id,created_by_user_id,status,version,data FROM module_workflow_items WHERE tenant_id=$1 AND item_type='industry_v1:private_homeowner_schedule_change_request'",[tenant]);
  const receipts=await pg.query("SELECT id,created_by_user_id,status,version,data FROM module_workflow_items WHERE tenant_id=$1 AND item_type='industry_v1:private_homeowner_schedule_change_receipt'",[tenant]);
  expect(privateRequests.rows).toHaveLength(4);expect(privateRequests.rows.every(x=>x.status==='pending'&&x.version===1&&x.created_by_user_id===homeowner.id)).toBe(true);
  expect(receipts.rows).toHaveLength(1);expect(receipts.rows[0]).toMatchObject({id:decided.decision.id,status:'recorded',version:1,created_by_user_id:manager.id,data:{requestId:requestRow.id,disposition:'refer_for_review'}});
 }finally{
  // Finish separate context traces serially, with the origin fence still
  // active until each context closes. Preserve cleanup errors rather than
  // swallowing them, and still attempt every context and database cleanup.
  try{await householdContext.close();}
  finally{try{await otherContext.close();}
   finally{try{await alternateContext.close();}
    finally{if(connected){try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}finally{await pg.end();}}}
   }
  }
 }
});
