import {expect,test,type Page} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {signInToExactAppRoot} from './exact-host-sso';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';

const slug='food-truck-ops',app='https://app.operatoros.net',workspace='/app/apps/'+slug,base='/api/modules/'+slug,register=base+'/register';
const definition=(label:string,priceCents:number,effectiveAt:string|null)=>({label,effectiveAt,taxBasisPoints:0,favoriteItemIds:['tea'],items:[{id:'tea',name:'Synthetic tea',allergyNotes:'',variants:[{id:'regular',name:'Regular',priceCents}],modifierGroups:[]}]});
const line={itemId:'tea',variantId:'regular',quantity:1,modifierIds:[]};
const clock=(d:Date,zone:string)=>Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(d).map(x=>[x.type,x.value]));
const dateOf=(x:Record<string,string>)=>`${x.year}-${x.month}-${x.day}`;
const timeOf=(x:Record<string,string>)=>`${x.hour}:${x.minute}`;
async function local(page:Page,tenant:string,path:string,method='GET',data?:object){
 return page.evaluate(async({tenant,path,method,data})=>{const r=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenant,...(data?{'Content-Type':'application/json'}:{})},...(data?{body:JSON.stringify(data)}:{})});return {status:r.status,body:await r.json(),cache:r.headers.get('cache-control')};},{tenant,path,method,data});
}
test('FT-02 signed manager schedule activates at exact dated stop and cashier holds the pinned edition',async({browser,request})=>{
 test.setTimeout(185_000);
 const {database,apiUrl,rootUrl,webUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
 const password='Disposable-Reviewed-Stop-Only-21!'+randomUUID(),emails=['manager','cashier','neighbor'].map(role=>'ft02-'+role+'-'+randomUUID()+'@example.test');
 const pg=new Client({connectionString:database.url});await pg.connect();let promoted:string|undefined;
 const contexts=await Promise.all([browser.newContext({viewport:{width:1366,height:900},ignoreHTTPSErrors:true}),browser.newContext({viewport:{width:390,height:844},hasTouch:true,ignoreHTTPSErrors:true}),browser.newContext({viewport:{width:390,height:844},ignoreHTTPSErrors:true})]);
 try{
  for(const [i,email] of emails.entries()){
   const r=await request.post(apiUrl+'/v1/auth/register',{headers:{host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':'10.91.15.'+(i+11)},data:{email,password,name:'Synthetic FT02 '+i}});expect(r.status()).toBe(202);
   await contexts[i].route('**/*',route=>[rootUrl,app,'https://auth.operatoros.net'].includes(new URL(route.request().url()).origin)?route.continue({headers:{...route.request().headers(),'x-forwarded-for':'10.91.16.'+(i+11)}}):route.abort());
  }
  const rows=await pg.query<{id:string;email:string;home:string}>('SELECT id,email,current_tenant_id AS home FROM users WHERE email=ANY($1)',[emails]);
  const [manager,cashier,foreign]=emails.map(email=>rows.rows.find(r=>r.email===email)!);expect(rows.rows).toHaveLength(3);const tenant=manager.home;
  const modules=await pg.query<{id:string;status:string}>('SELECT id,status FROM modules WHERE slug=$1 AND base_url=$2 AND archived_at IS NULL',[slug,workspace]);expect(modules.rows).toHaveLength(1);const m=modules.rows[0];
  if(m.status==='coming_soon'){await pg.query("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon'",[m.id]);promoted=m.id;}
  await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'member')",[tenant,cashier.id]);await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id=$2',[tenant,cashier.id]);
  await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES($1,$3,'enabled','admin',true),($2,$3,'enabled','admin',true) ON CONFLICT (tenant_id,module_id) DO UPDATE SET status='enabled',allow_all_members=true",[tenant,foreign.home,m.id]);
  await pg.query("INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES($1,$2,$3,'user')",[tenant,cashier.id,m.id]);
  const [managerPage,cashierPage,foreignPage]=await Promise.all(contexts.map(c=>c.newPage()));
  for(const [i,p] of [managerPage,cashierPage,foreignPage].entries())await signInToExactAppRoot(p,rootUrl,emails[i],password);
  const send=async(p:Page,path:string,method='GET',expected=200,body?:object,org=tenant)=>{const r=await local(p,org,path,method,body);expect(r.status,JSON.stringify(r.body)).toBe(expected);return r.body;};
  const station=randomUUID(),otherStation=randomUUID(),drawer=randomUUID(),otherDrawer=randomUUID(),oldMenu=randomUUID(),newMenu=randomUUID(),otherMenu=randomUUID();
  const stationPath=register+'/stations/'+station,otherPath=register+'/stations/'+otherStation,orders=register+'/drawers/'+drawer+'/orders/',otherOrders=register+'/drawers/'+otherDrawer+'/orders/';
  await send(managerPage,stationPath,'PUT',201,{label:'Reviewed stop station',cashierId:cashier.id});await send(managerPage,otherPath,'PUT',201,{label:'Unrelated station',cashierId:cashier.id});
  await send(managerPage,stationPath+'/menus/'+oldMenu,'PUT',201,definition('Ordinary tea menu',250,null));await send(managerPage,otherPath+'/menus/'+otherMenu,'PUT',201,definition('Other menu',700,null));
  await send(cashierPage,stationPath+'/drawers/'+drawer,'PUT',201,{floatCents:1000});await send(cashierPage,otherPath+'/drawers/'+otherDrawer,'PUT',201,{floatCents:1000});
  const oldInput={expectedMenuId:oldMenu,channel:'walk-up',note:'',tipCents:0,lines:[line]},held=randomUUID(),paid=randomUUID();
  const heldBefore=await send(cashierPage,orders+held,'PUT',201,oldInput);await send(cashierPage,orders+paid,'PUT',201,oldInput);
  const paidResult=await send(cashierPage,orders+paid+'/cash','POST',200,{operationId:randomUUID(),expectedVersion:1,receivedCents:250});
  const paidBefore=await send(cashierPage,orders+paid);expect(paidBefore.quote.totalCents).toBe(250);expect(paidResult.receiptId).toBeTruthy();
  // Actual database clock, real native scheduling and real UTC minute transition.
  const now=Number((await pg.query<{ms:string}>('SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS ms')).rows[0].ms);
  const start=new Date(Math.ceil((now+20_000)/60_000)*60_000),end=new Date(start.getTime()+15*60_000);
  const zone=start.getUTCDate()===end.getUTCDate()?'UTC':'Etc/GMT+8',localStart=clock(start,zone),localEnd=clock(end,zone);
  expect(dateOf(localStart)).toBe(dateOf(localEnd));const date=dateOf(localStart),from=timeOf(localStart),to=timeOf(localEnd);
  const stopData={date,startTime:from,location:'Synthetic stop',lead:'Fixture staff',brief:'',ordersServed:null,closeout:''};
  const stop=await send(managerPage,base+'/industry-operations','POST',201,{kind:'service_event',title:'Reviewed tea stop',data:stopData});
  const overlap=await send(managerPage,base+'/industry-operations','POST',201,{kind:'service_event',title:'Overlapping stop',data:stopData});
  const planPath=register+'/stops/'+stop.id+'/stations/'+station+'/pickup-plan',overlapPath=register+'/stops/'+overlap.id+'/stations/'+station+'/pickup-plan';
  const plan={stopVersion:1,date,timezone:zone,baseRevision:0,paused:false,reviewed:true,slots:[{start:from,end:to,limit:10}]};
  await send(managerPage,planPath+'/'+randomUUID(),'PUT',201,plan);await send(managerPage,overlapPath+'/'+randomUUID(),'PUT',201,plan);
  const scheduled=definition('Reviewed service edition',425,start.toISOString());
  const modifier=await send(managerPage,stationPath+'/menus/'+newMenu+'/modifier-review?base='+oldMenu,'POST',200,scheduled);
  await send(managerPage,stationPath+'/menus/'+newMenu+'?base='+oldMenu+'&review='+modifier.digest,'PUT',201,scheduled);
  const reviewed=await send(managerPage,planPath+'/menu-review');expect(reviewed).toMatchObject({status:'candidate',planRevision:1,menu:{id:newMenu},windowStart:start.toISOString(),windowEnd:end.toISOString()});
  const reviewCommand={planRevision:1,menuId:newMenu,reviewed:true},command=planPath+'/menu-review/'+randomUUID();
  await send(managerPage,command,'PUT',201,reviewCommand);await send(managerPage,command,'PUT',200,reviewCommand);
  const denied=await send(managerPage,overlapPath+'/menu-review/'+randomUUID(),'PUT',409,reviewCommand);expect(denied.code).toBe('PICKUP_MENU_OVERLAP');
  const stopMenu={stopId:stop.id,planRevision:1,windowStart:start.toISOString(),windowEnd:end.toISOString()};
  const reviewedInput={...oldInput,expectedMenuId:newMenu,stopMenu};
  expect((await send(cashierPage,stationPath+'/reviewed-stop')).stop).toBeNull();expect((await send(cashierPage,stationPath+'/menus/active')).id).toBe(oldMenu);
  expect((await send(cashierPage,orders+randomUUID(),'PUT',409,reviewedInput)).code).toBe('REGISTER_MENU_CHANGED');
  await send(foreignPage,stationPath+'/reviewed-stop','GET',404,undefined,foreign.home);
  await cashierPage.goto(app+workspace);await cashierPage.getByRole('button',{name:'Open register',exact:true}).click();await cashierPage.getByLabel('Register station').selectOption(station);
  await expect(cashierPage.getByRole('heading',{name:'Ordinary tea menu'})).toBeVisible();
  await expect.poll(async()=>(await local(cashierPage,tenant,stationPath+'/menus/active')).body.id,{timeout:85_000,intervals:[1000]}).toBe(newMenu);
  const active=await send(cashierPage,stationPath+'/reviewed-stop');expect(active).toMatchObject({stationId:station,stop:{...stopMenu,menuId:newMenu,title:'Reviewed tea stop'}});
  expect((await send(cashierPage,otherPath+'/reviewed-stop')).stop).toBeNull();
  expect((await send(cashierPage,otherOrders+randomUUID(),'PUT',409,{...reviewedInput,expectedMenuId:otherMenu})).code).toBe('REGISTER_STOP_MENU_CHANGED');
  expect((await send(cashierPage,orders+randomUUID(),'PUT',409,{...reviewedInput,stopMenu:{...stopMenu,planRevision:2}})).code).toBe('REGISTER_STOP_MENU_CHANGED');
  const stopDesk=cashierPage.getByRole('region',{name:'Reviewed stop register'});
  await stopDesk.getByRole('button',{name:'Use current reviewed stop'}).click();await expect(stopDesk.getByText('Reviewed tea stop',{exact:true})).toBeVisible();
  await expect(cashierPage.getByRole('heading',{name:'Reviewed service edition'})).toBeVisible();await cashierPage.getByRole('group',{name:'Menu tiles'}).getByRole('button',{name:/Synthetic tea.*4[.]25/}).click();
  let posted:{id:string;body:typeof reviewedInput}|undefined;let writes=0;
  await cashierPage.route('**/api/modules/food-truck-ops/register/drawers/'+drawer+'/orders/*',async rt=>{
   if(rt.request().method()!=='PUT')return rt.fallback();writes++;posted={id:new URL(rt.request().url()).pathname.split('/').at(-1)!,body:rt.request().postDataJSON()};
   const res=await rt.fetch({url:webUrl+new URL(rt.request().url()).pathname,maxRedirects:0,headers:{...await rt.request().allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});expect(res.status()).toBe(201);await rt.abort('failed');
  },{times:1});
  await cashierPage.getByRole('button',{name:'Hold ticket',exact:true}).click();await expect(cashierPage.getByRole('button',{name:'Check original hold'})).toBeVisible();
  await cashierPage.getByRole('button',{name:'Check original hold'}).click();await expect(cashierPage.getByText('Original ticket confirmed in Held tickets. No cash was recorded.',{exact:true})).toBeVisible();expect(writes).toBe(1);expect(posted?.body).toMatchObject({expectedMenuId:newMenu,stopMenu});
  const ticket=await send(cashierPage,orders+posted!.id);expect(ticket).toMatchObject({menuId:newMenu,stopMenu,quote:{totalCents:425},remainingCents:425});
  expect(await cashierPage.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  expect((await send(cashierPage,orders+held)).quote).toEqual(heldBefore.quote);expect((await send(cashierPage,orders+paid)).quote).toEqual(paidBefore.quote);
  // One hold and exact reviewed slot must commit together, even if the first response is lost.
  await cashierPage.getByRole('group',{name:'Menu tiles'}).getByRole('button',{name:/Synthetic tea.*4[.]25/}).click();
  await cashierPage.getByLabel('Order type').selectOption('pickup');
  const scheduledDesk=cashierPage.getByRole('region',{name:'Scheduled pickup hold'});
  await scheduledDesk.getByRole('button',{name:'Load reviewed pickup windows'}).click();
  await scheduledDesk.getByLabel('Reviewed pickup window').selectOption(from);
  let originalScheduled:unknown;
  await cashierPage.route('**/preorders/*/*',async rt=>{
    const res=await rt.fetch({url:webUrl+new URL(rt.request().url()).pathname,maxRedirects:0,headers:{...await rt.request().allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});
    expect(res.status()).toBe(201);originalScheduled=await res.json();await rt.abort('failed');
  },{times:1});
  await scheduledDesk.getByRole('button',{name:'Hold pickup and reserve reviewed window'}).click();
  await expect(cashierPage.getByRole('button',{name:'Check original hold'})).toBeVisible();
  const scheduledReplay=cashierPage.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/preorders/'));
  await cashierPage.getByRole('button',{name:'Check original hold'}).click();
  const scheduledRecovered=await scheduledReplay;expect(scheduledRecovered.status()).toBe(200);expect(await scheduledRecovered.json()).toEqual(originalScheduled);
  await expect(cashierPage.getByText('Held pickup ticket and reviewed slot saved together. No cash recorded.',{exact:true})).toBeVisible();
  // Pausing the exact plan blocks new admissions without repricing any old ticket or preventing exact replay.
  await send(managerPage,planPath+'/'+randomUUID(),'PUT',201,{...plan,baseRevision:1,paused:true});expect((await send(cashierPage,stationPath+'/reviewed-stop')).stop).toBeNull();
  expect((await send(cashierPage,orders+randomUUID(),'PUT',409,posted!.body)).code).toBe('REGISTER_STOP_MENU_CHANGED');
  expect(await send(cashierPage,orders+posted!.id,'PUT',200,posted!.body)).toEqual(ticket);
  expect((await send(cashierPage,orders+posted!.id,'PUT',409,{...posted!.body,stopMenu:{...stopMenu,planRevision:2}})).code).toBe('REGISTER_ORDER_CONFLICT');
  const exact=await pg.query<{n:string}>("SELECT count(*)::text AS n FROM food_register_orders WHERE tenant_id=$1 AND drawer_id=$2 AND create_request->'stopMenu'->>'stopId'=$3",[tenant,drawer,stop.id]);expect(exact.rows[0].n).toBe('2');
 }finally{await Promise.allSettled(contexts.map(c=>c.close()));if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);await pg.end();}
});
