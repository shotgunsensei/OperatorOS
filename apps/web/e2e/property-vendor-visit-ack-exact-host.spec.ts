import {expect,test,type Page} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';
async function revealPropertyTools(page:Page){
 const nav=page.getByRole('navigation',{name:'Property workspaces',exact:true});
 await expect(nav).toBeVisible();
 const more=nav.getByRole('button',{name:'More property tools',expanded:false});
 if(await more.isVisible())await more.click();
}


const {Client}=createRequire(import.meta.url)('pg') as {Client:new(options:{connectionString:string})=>{
 connect():Promise<void>; end():Promise<void>;
 query<T=Record<string,unknown>>(sql:string,params?:unknown[]):Promise<{rows:T[];rowCount:number|null}>;
}};
const slug='hoa-property-management';
const product='https://app.operatoros.net';
const auth='https://auth.operatoros.net';
const modulePath='/app/apps/'+slug;
const api='/api/modules/'+slug;
const proposalRoot=api+'/vendor-visit-proposals';
const workRoot=api+'/vendor-work';

async function signIn(page:Page,root:string,email:string,password:string){
 await page.goto(root+'/app');
 await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
 await page.getByTestId('input-email').fill(email);
 await page.getByTestId('input-password').fill(password);
 await page.getByTestId('button-login').click();
 await page.waitForURL(product+'/',{waitUntil:'domcontentloaded'});
 await expect.poll(async()=>(await page.context().cookies(product)).some(cookie=>cookie.name==='operatoros_session')).toBe(true);
}
async function sameOrigin(page:Page,tenant:string,path:string,method='GET',body?:unknown){
 expect(new URL(page.url()).origin).toBe(product);
 return page.evaluate(async({tenant,path,method,body})=>{
  const response=await fetch(path,{method,cache:'no-store',credentials:'same-origin',redirect:'error',
   headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
  return {status:response.status,cache:response.headers.get('cache-control'),body:await response.json()};
 },{tenant,path,method,body});
}

// Register only for an explicit opt-in run; broad default-off suites should not skip or exercise it.
if(process.env.OPERATOROS_HOA_VENDOR_VISIT_ACK_ENABLED==='1'){
test('HOA vendor recovers an exact committed window acknowledgment after a lost response at 390px',async({page,request,browser,context})=>{
 test.setTimeout(120_000);
 const {database,apiUrl,rootUrl,webUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
 for(const key of ['OPERATOROS_HOA_VENDOR_VISIT_PROPOSALS_ENABLED','OPERATOROS_HOA_VENDOR_OFFERS_ENABLED','OPERATOROS_HOA_MANAGED_UNIT_TIME_ZONES_ENABLED']){
  expect(process.env[key],key+' must be set in this opt-in run').toBe('1');
 }
 const ids=[randomUUID(),randomUUID()];
 const emails=ids.map((id,index)=>'hoa-window-'+index+'-'+id+'@example.test');
 const password='Hoa-Window-Disposable-842!';
 const appOrigins=new Set([rootUrl,product,auth]);
 const pg=new Client({connectionString:database.url});
 await pg.connect();
 let vendorContext:Awaited<ReturnType<typeof browser.newContext>>|undefined;
 let moduleId:string|undefined,promoted=false;
 try{
  const name=decodeURIComponent(new URL(database.url).pathname.slice(1));
  const safe=await pg.query<{ok:boolean}>(`SELECT current_database()=$1 AND (inet_server_addr()<<='127.0.0.0/8' OR inet_server_addr()='::1') AS ok`,[name]);
  expect(safe.rows[0]?.ok,'Require the named disposable PostgreSQL listener before registering fixture users').toBe(true);
  const ackSchema=await pg.query<{ready:boolean}>("SELECT to_regclass('hoa_vendor_visit_acknowledgments') IS NOT NULL AS ready");
  expect(ackSchema.rows[0]?.ready,'Module-local acknowledgment DDL must already be installed by the disposable runner').toBe(true);
  vendorContext=await browser.newContext({viewport:{width:390,height:844}});
  await page.setViewportSize({width:390,height:844});
  for(const [index,ctx] of [context,vendorContext].entries())await ctx.route('**/*',route=>{
   if(!appOrigins.has(new URL(route.request().url()).origin))return route.abort();
   return route.continue({headers:{...route.request().headers(),'x-forwarded-for':'10.78.28.'+(21+index)}});
  });
  for(const [index,email] of emails.entries()){
   const registered=await request.post(apiUrl+'/v1/auth/register',{headers:{host:'auth.operatoros.net',
    'x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':'10.78.28.'+(21+index)},
    data:{email,password,name:index?'Synthetic Vendor':'Synthetic Manager'}});
   expect(registered.status(),await registered.text()).toBe(202);
  }
  const users=await pg.query<{id:string;email:string;current_tenant_id:string}>(
   'SELECT id,email,current_tenant_id FROM users WHERE email=ANY($1)',[emails]);
  expect(users.rows).toHaveLength(2);
  const manager=users.rows.find(row=>row.email===emails[0])!;
  const vendor=users.rows.find(row=>row.email===emails[1])!;
  const tenant=manager.current_tenant_id,otherTenant=vendor.current_tenant_id;
  expect(tenant).not.toBe(otherTenant);
  const modules=await pg.query<{id:string;status:string}>(
   "SELECT id,status FROM modules WHERE slug=$1 AND base_url=$2 AND archived_at IS NULL",[slug,modulePath]);
  expect(modules.rows).toHaveLength(1);
  moduleId=modules.rows[0].id;
  if(modules.rows[0].status==='coming_soon')promoted=(await pg.query(
   "UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon'",[moduleId])).rowCount===1;
  for(const scope of [tenant,otherTenant])await pg.query(
   "INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES($1,$2,'enabled','admin',false)",[scope,moduleId]);
  await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'member')",[tenant,vendor.id]);
  await pg.query("UPDATE users SET current_tenant_id=$1 WHERE id=$2",[tenant,vendor.id]);
  await pg.query("INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES($1,$2,$3,'manager'),($4,$5,$3,'manager')",
   [tenant,manager.id,moduleId,otherTenant,vendor.id]);

  await signIn(page,rootUrl,emails[0],password);
  const unit=await sameOrigin(page,tenant,api+'/industry-operations','POST',{kind:'unit',status:'active',title:'Fictional vendor scheduling unit',
   data:{propertyName:'Fictional Grove',unitCode:'TEST-WINDOW'}});
  expect(unit.status,JSON.stringify(unit.body)).toBe(201);
  expect((await sameOrigin(page,tenant,api+'/private-cases/portal-only/'+vendor.id,'PUT',{})).status).toBe(200);
  await pg.query("INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES($1,$2,$3,'user')",[tenant,vendor.id,moduleId]);
  const job=randomUUID(),instructions='Check the fictional courtyard latch.';
  const assign=await sameOrigin(page,tenant,workRoot+'/'+job,'PUT',{unitId:unit.body.id,vendorId:vendor.id,instructions});
  expect(assign.status,JSON.stringify(assign.body)).toBe(201);
  const zone=await sameOrigin(page,tenant,api+'/managed-unit-time-zones/'+unit.body.id+'/declarations/'+randomUUID(),'PUT',
   {zone:'America/New_York',expectedPreviousHash:null,locationZoneConfirmed:true});
  expect(zone.status,JSON.stringify(zone.body)).toBe(201);
  const day=new Date(Date.now()+7*86_400_000).toISOString().slice(0,10);
  const start=day+'T09:00',end=day+'T10:00';

  const vendorPage=await vendorContext.newPage();
  await signIn(vendorPage,rootUrl,emails[1],password);
  const generic:string[]=[];
  vendorPage.on('request',req=>{
   const path=new URL(req.url()).pathname;
   if(path===api+'/industry-operations'||path===api+'/work-items'||path===api+'/legacy-reference')generic.push(path);
  });
  await vendorPage.goto(product+modulePath);
  await vendorPage.getByRole('button',{name:'Assigned vendor work',exact:true}).click();
  await vendorPage.getByRole('button',{name:'Vendor assignment offers',exact:true}).click();
  const offer=vendorPage.getByRole('article',{name:'Offered maintenance assignment',exact:true}).filter({hasText:instructions});
  await offer.getByRole('button',{name:'Acknowledge exact assignment',exact:true}).click();
  await expect(offer).toContainText('Acknowledgment receipt:');
  const vendorDesk=offer.getByRole('region',{name:'My proposed visit window',exact:true});
  await vendorDesk.getByRole('button',{name:'Load proposed visit window',exact:true}).click();
  await expect(vendorDesk).toContainText('No scoped visit window is available.');

  await page.goto(product+modulePath);
  await revealPropertyTools(page);
  await page.getByRole('button',{name:'Dispatch vendor work',exact:true}).click();
  await page.getByRole('button',{name:'Vendor assignment offers',exact:true}).click();
  await page.getByRole('combobox',{name:'Open offer routing record',exact:true}).selectOption(job);
  const managerDesk=page.getByRole('region',{name:'Internal vendor visit planning',exact:true});
  await managerDesk.getByRole('button',{name:'Record internal scheduling hold',exact:true}).click();
  const proposal=managerDesk.getByRole('region',{name:'Internal vendor visit proposal',exact:true});
  await proposal.getByLabel('Local start',{exact:true}).fill(start);
  await proposal.getByLabel('Local end',{exact:true}).fill(end);
  await proposal.getByRole('checkbox',{name:'Record this as an internal proposal only.'}).check();
  await proposal.getByRole('button',{name:'Record proposed window',exact:true}).click();
  await expect(proposal).toContainText('Internal proposal version 1 saved. No visit was booked.');

  const path=proposalRoot+'/'+job,vendorWindow=path+'/vendor-window';
  const managerRead=await sameOrigin(page,tenant,path);
  expect(managerRead).toMatchObject({status:200,body:{current:{localStart:start,localEnd:end},acknowledgment:null}});
  const hash=managerRead.body.current.proposalHash;
  const ack={proposalHash:hash,internalOnlyConfirmed:true};
  for(const [actor,scope,target] of [[page,tenant,vendorWindow],[vendorPage,otherTenant,vendorWindow],
    [vendorPage,tenant,proposalRoot+'/'+randomUUID()+'/vendor-window']] as const){
   const result=await sameOrigin(actor,scope,target);
   expect([403,404],JSON.stringify(result.body)).toContain(result.status);
   expect(JSON.stringify(result.body)).not.toMatch(/localStart|localEnd|proposalHash|receiptHash/);
   const denied=await sameOrigin(actor,scope,target+'/'+randomUUID(),'PUT',ack);
   expect([403,404],JSON.stringify(denied.body)).toContain(denied.status);
  }
  expect((await sameOrigin(vendorPage,tenant,path)).status).toBe(403);
  const allowed=await sameOrigin(vendorPage,tenant,vendorWindow);
  expect(allowed).toMatchObject({status:200,cache:'no-store',body:{current:{proposalHash:hash,localStart:start,localEnd:end}}});
  expect(JSON.stringify(allowed.body)).not.toMatch(/unitId|vendorId|offerHash|holdHash|instructions/);
  const writes:string[]=[],reads:string[]=[];
  let accepted:{id:string;proposalHash:string;receiptHash:string}|undefined;
  vendorPage.on('request',req=>{
   const url=new URL(req.url());
   if(url.origin!==product)return;
   if(url.pathname===vendorWindow&&req.method()==='GET')reads.push(url.pathname);
   if(url.pathname.startsWith(vendorWindow+'/')&&req.method()==='PUT')writes.push(url.pathname);
  });
  await vendorPage.route(url=>url.origin===product&&url.pathname.startsWith(vendorWindow+'/'),async route=>{
   if(route.request().method()!=='PUT'||accepted)return route.fallback();
   // Use only the already-verified loopback web listener, preserving the signed browser request.
   const upstream=await route.fetch({url:webUrl+new URL(route.request().url()).pathname,maxRedirects:0,maxRetries:0,headers:{
    ...await route.request().allHeaders(),host:'app.operatoros.net',
    'x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
   }});
   expect(upstream.status(),await upstream.text()).toBe(201);
   accepted=await upstream.json();
   await route.abort('connectionreset');
  });
  await vendorDesk.getByRole('button',{name:'Load proposed visit window',exact:true}).click();
  await expect(vendorDesk).toContainText(start+' to '+end+' (America/New_York).');
  await vendorDesk.getByRole('checkbox',{name:/I acknowledge this exact proposed window/}).check();
  await vendorDesk.getByRole('button',{name:'Acknowledge visit window',exact:true}).click();
  await expect.poll(()=>accepted?.receiptHash).toMatch(/^[a-f0-9]{64}$/);
  await expect(vendorDesk.getByRole('status')).toContainText('No visit was booked. Receipt '+accepted!.receiptHash);
  const receipt=accepted!,receiptPath=vendorWindow+'/'+receipt.id;
  expect(receipt).toMatchObject({proposalHash:hash,receiptHash:expect.stringMatching(/^[a-f0-9]{64}$/)});
  expect(writes).toEqual([receiptPath]);
  expect(reads).toEqual([vendorWindow,vendorWindow]);
  await expect(vendorDesk.getByRole('button',{name:'Acknowledge visit window',exact:true})).toHaveCount(0);
  const rows=await pg.query('SELECT id, ack_hash FROM hoa_vendor_visit_acknowledgments WHERE tenant_id=$1 AND job_id=$2',[tenant,job]);
  expect(rows.rows).toEqual([{id:receipt.id,ack_hash:receipt.receiptHash}]);
  expect(await sameOrigin(vendorPage,tenant,receiptPath,'PUT',ack)).toMatchObject({status:200,body:receipt});
  await proposal.getByRole('button',{name:'Refresh appointment source',exact:true}).click();
  await expect(proposal).toContainText('Assigned vendor acknowledged this exact window. No visit was booked.');
  expect(await sameOrigin(page,tenant,path)).toMatchObject({status:200,body:{acknowledgment:receipt,acknowledgmentHistory:[receipt]}});
  expect(await sameOrigin(vendorPage,tenant,workRoot+'/mine')).toMatchObject({status:200,body:{work:[expect.objectContaining({id:job,state:'dispatched'})]}});
  expect(await vendorPage.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);

  expect((await sameOrigin(page,tenant,workRoot+'/'+job+'/revoke','PUT',{})).status).toBe(200);
  expect((await sameOrigin(vendorPage,tenant,vendorWindow)).status).toBe(404);
  expect((await sameOrigin(vendorPage,tenant,receiptPath,'PUT',ack)).status).toBe(404);
  await vendorPage.reload();
  await expect(vendorPage.getByRole('heading',{name:'Private concerns',exact:true})).toBeVisible();
  await expect(vendorPage.getByRole('button',{name:'Assigned vendor work',exact:true})).toHaveCount(0);
  await expect(vendorPage.getByRole('region',{name:'My proposed visit window',exact:true})).toHaveCount(0);
  await expect(vendorPage.getByRole('button',{name:'Property operations',exact:true})).toHaveCount(0);
  expect(generic).toEqual([]);
  expect(await sameOrigin(page,tenant,path)).toMatchObject({status:200,body:{current:null,acknowledgment:null,acknowledgmentHistory:[receipt]}});
 }finally{
  try{await vendorContext?.close();}
  finally{
   try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[moduleId]);}
   finally{await pg.end();}
  }
 }
});
}
