import {expect,test,type Page} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
const {Client}=createRequire(import.meta.url)('pg') as {Client:new(options:{connectionString:string})=>{connect():Promise<void>;end():Promise<void>;query<T=unknown>(sql:string,parameters:unknown[]):Promise<{rows:T[];rowCount:number|null}>;}};
import {signInToExactAppRoot} from './exact-host-sso';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';

const slug='permit-warranty',app='https://app.operatoros.net',workspace='/app/apps/'+slug,base='/api/modules/'+slug;
const week='2027-04-05',start='2027-04-05T00:00:00.000Z',end='2027-04-12T00:00:00.000Z';
async function requestFrom(page:Page,tenant:string,path:string,method='GET',data?:object){
 return page.evaluate(async({tenant,path,method,data})=>{const r=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenant,...(data?{'Content-Type':'application/json'}:{})},...(data?{body:JSON.stringify(data)}:{})});return {status:r.status,body:await r.json(),cache:r.headers.get('cache-control')};},{tenant,path,method,data});
}
test('PW-03 signed weekly resource calendar identifies exact cross-job conflicts and reopens the native dispatch',async({browser,request})=>{
 test.setTimeout(185_000);
 const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
 const password='Disposable-Weekly-Crew-Only-21!'+randomUUID(),emails=['manager','worker-a','worker-b','foreign'].map(role=>'pw03-'+role+'-'+randomUUID()+'@example.test');
 const pg=new Client({connectionString:database.url});await pg.connect();let promoted:string|undefined;
 const contexts=await Promise.all([browser.newContext({viewport:{width:1366,height:900},ignoreHTTPSErrors:true,serviceWorkers:'block',timezoneId:'UTC'}),browser.newContext({viewport:{width:390,height:844},hasTouch:true,ignoreHTTPSErrors:true,serviceWorkers:'block',timezoneId:'UTC'}),browser.newContext({ignoreHTTPSErrors:true,serviceWorkers:'block'}),browser.newContext({ignoreHTTPSErrors:true,serviceWorkers:'block'})]);
 try{
  for(const [i,email] of emails.entries()){
   const r=await request.post(apiUrl+'/v1/auth/register',{headers:{host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':'10.93.15.'+(i+11)},data:{email,password,name:i===1||i===2?'Synthetic same name':'Synthetic PW03 '+i}});expect(r.status()).toBe(202);
   await contexts[i].route('**/*',route=>[rootUrl,app,'https://auth.operatoros.net'].includes(new URL(route.request().url()).origin)?route.continue({headers:{...route.request().headers(),'x-forwarded-for':'10.93.16.'+(i+11)}}):route.abort());
  }
  const rows=await pg.query<{id:string;email:string;home:string}>('SELECT id,email,current_tenant_id AS home FROM users WHERE email=ANY($1)',[emails]);
  const [manager,workerA,workerB,foreign]=emails.map(email=>rows.rows.find(r=>r.email===email)!);expect(rows.rows).toHaveLength(4);const tenant=manager.home;
  const modules=await pg.query<{id:string;status:string}>('SELECT id,status FROM modules WHERE slug=$1 AND base_url=$2 AND archived_at IS NULL',[slug,workspace]);expect(modules.rows).toHaveLength(1);const m=modules.rows[0];
  if(m.status==='coming_soon'){await pg.query("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon'",[m.id]);promoted=m.id;}
  await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'member'),($1,$3,'member')",[tenant,workerA.id,workerB.id]);
  await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id IN ($2,$3)',[tenant,workerA.id,workerB.id]);
  await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES($1,$3,'enabled','admin',true),($2,$3,'enabled','admin',true) ON CONFLICT (tenant_id,module_id) DO UPDATE SET status='enabled',allow_all_members=true",[tenant,foreign.home,m.id]);
  await pg.query("INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES($1,$2,$4,'user'),($1,$3,$4,'user'),($1,$5,$4,'manager'),($6,$7,$4,'manager')",[tenant,workerA.id,workerB.id,m.id,manager.id,foreign.home,foreign.id]);
  const [managerPage,mobile,staffPage,foreignPage]=await Promise.all(contexts.map(c=>c.newPage()));
  for(const [i,p] of [managerPage,mobile,staffPage,foreignPage].entries())await signInToExactAppRoot(p,rootUrl,emails[i<2?0:i===2?1:3],password);
  const send=async(p:Page,path:string,method='GET',expected=200,data?:object,org=tenant)=>{const r=await requestFrom(p,org,base+path,method,data);expect(r.status,JSON.stringify(r.body)).toBe(expected);return r.body;};
  expect((await requestFrom(staffPage,tenant,'/api/tenants/'+tenant+'/switch','POST')).status).toBe(200);
  const add=(kind:string,title:string,data:object)=>send(managerPage,'/industry-operations','POST',201,{kind,title,data});
  const p1=await add('project','Synthetic tower job',{site:'Site A',owner:'Synthetic owner',targetDate:'2027-04-12'});
  const p2=await add('project','Synthetic library job',{site:'Site B',owner:'Synthetic owner',targetDate:'2027-04-12'});
  const mk=(projectId:string,title:string)=>add('crew_milestone',title,{projectId,crew:'Synthetic crew',workArea:'Frame hall',start:'2027-04-01',due:'2027-04-10',blocker:'',completed:'',completionNote:'',proofRef:''});
  const preceding=await add('crew_milestone','Synthetic prerequisite',{projectId:p1.id,crew:'Synthetic crew',workArea:'Bracket',start:'2027-03-25',due:'2027-03-31',blocker:'',completed:'',completionNote:'',proofRef:''});
  const m1=await mk(p1.id,'Synthetic overnight crew'),m2=await mk(p2.id,'Synthetic overlapping crew'),m3=await mk(p2.id,'Synthetic second worker');
  const dispatch=(project:string)=>'/projects/'+project+'/crew-dispatch';
  await send(managerPage,dispatch(p1.id)+'/dependencies','POST',201,{requestId:randomUUID(),action:'link',milestoneId:m1.id,expectedMilestoneVersion:m1.version,predecessorId:preceding.id,expectedPredecessorVersion:preceding.version,previousLinkId:null,reason:'Synthetic work needs bracket completion.'});
  const a1=(await send(managerPage,dispatch(p1.id),'POST',201,{requestId:randomUUID(),milestoneId:m1.id,assigneeId:workerA.id,startsAt:'2027-04-04T23:00:00.000Z',endsAt:'2027-04-05T02:00:00.000Z',assignmentNote:'Synthetic private note'})).appointment;
  const a2=randomUUID();
  // Deliberately seed a legacy overlap via the disposable database only, so the manager can discover and repair the real conflict.
  await pg.query("INSERT INTO module_workflow_items(id,tenant_id,module_slug,item_type,title,status,created_by_user_id,data) VALUES($1,$2,$3,'construction_crew_dispatch_v1','Synthetic overlapping crew','scheduled',$4,$5::jsonb)",[a2,tenant,slug,manager.id,JSON.stringify({projectId:p2.id,milestoneId:m2.id,assigneeId:workerA.id,startsAt:'2027-04-05T01:00:00.000Z',endsAt:'2027-04-05T03:00:00.000Z',crew:'Synthetic crew',workArea:'Frame hall'})]);
  const a3=(await send(managerPage,dispatch(p2.id),'POST',201,{requestId:randomUUID(),milestoneId:m3.id,assigneeId:workerB.id,startsAt:'2027-04-07T10:00:00.000Z',endsAt:'2027-04-07T12:00:00.000Z',assignmentNote:''})).appointment;
  const warranty=await add('warranty','Synthetic private warranty',{projectId:p2.id,reported:'2027-03-01',due:'2027-04-10',contact:'Private callback contact',note:'Private callback note',resolution:''});
  const denied=await send(managerPage,'/projects/'+p2.id+'/warranty/'+warranty.id+'/service-dispatch','POST',409,{requestId:randomUUID(),assigneeId:workerA.id,startsAt:'2027-04-05T01:15:00.000Z',endsAt:'2027-04-05T01:45:00.000Z',workNote:'Synthetic overlapping visit'});
  expect(denied.error).toContain('already has a scheduled crew assignment');
  const visit=(await send(managerPage,'/projects/'+p2.id+'/warranty/'+warranty.id+'/service-dispatch','POST',201,{requestId:randomUUID(),assigneeId:workerA.id,startsAt:'2027-04-05T14:00:00.000Z',endsAt:'2027-04-05T16:00:00.000Z',workNote:'Private visit note'})).visit;
  const invalid=randomUUID();await pg.query("INSERT INTO module_workflow_items(id,tenant_id,module_slug,item_type,title,status,created_by_user_id,data) VALUES($1,$2,$3,'construction_crew_dispatch_v1','Broken synthetic record','scheduled',$4,$5::jsonb)",[invalid,tenant,slug,manager.id,JSON.stringify({projectId:p2.id,milestoneId:m1.id,assigneeId:workerA.id,startsAt:'2027-04-05T04:00:00.000Z',endsAt:'2027-04-05T05:00:00.000Z'})]);
  const weekly='/crew-week?start='+week;
  const data=await send(managerPage,weekly);expect(data).toMatchObject({start,end,unverified:1});
  expect(data.rows.map((r:{id:string})=>r.id)).toEqual([a1.id,a2,visit.id,a3.id]);
  expect(data.rows[0]).toMatchObject({id:a1.id,projectId:p1.id,prerequisite:'recorded_incomplete',worker:{id:workerA.id}});
  expect(data.rows[1]).toMatchObject({id:a2,projectId:p2.id,prerequisite:'none_recorded'});
  expect(data.rows[2]).toMatchObject({id:visit.id,kind:'warranty_service'});
  expect(JSON.stringify(data)).not.toMatch(/Private callback contact|Private visit note|Synthetic private note|Private callback note/);
  await send(staffPage,weekly,'GET',404);expect((await send(foreignPage,weekly,'GET',200,undefined,foreign.home)).rows).toEqual([]);
  await send(managerPage,'/crew-week?start=2027-02-29','GET',400);
  await managerPage.goto(app+workspace);
  await managerPage.getByRole('button',{name:'Crew across jobs'}).click();
  await managerPage.getByRole('button',{name:'Weekly crew planning'}).click();
  const desk=managerPage.getByRole('region',{name:'Weekly crew planning'});
  await desk.getByLabel('Week starts (UTC)').fill(week);await desk.getByRole('button',{name:'Load UTC week'}).click();
  await expect(desk).toContainText('1 recorded assignment could not be verified');
  await expect(desk).toContainText('Recorded internal overlap');
  await expect(desk).toContainText('Recorded predecessor incomplete');
  await expect(desk).toContainText('Warranty service visit');
  const selector=desk.getByLabel('Recorded staff member');await selector.selectOption(workerB.id);
  await expect(desk).toContainText('Synthetic second worker');await expect(desk).not.toContainText('Synthetic overnight crew');
  await selector.selectOption(workerA.id);
  await expect(desk).toContainText('Synthetic overnight crew');await expect(desk).not.toContainText('Synthetic second worker');
  await mobile.goto(app+workspace);await mobile.getByRole('button',{name:'Crew across jobs'}).click();await mobile.getByRole('button',{name:'Weekly crew planning'}).click();
  const mobileDesk=mobile.getByRole('region',{name:'Weekly crew planning'});await mobileDesk.getByLabel('Week starts (UTC)').fill(week);await mobileDesk.getByRole('button',{name:'Load UTC week'}).click();
  await expect(mobileDesk).toContainText('2027-04-04 23:00');await expect(mobileDesk).toContainText('In this day: 00:00-02:00 UTC');
  expect(await mobile.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  await desk.getByRole('button',{name:'Open exact dispatch: Synthetic overnight crew'}).click();
  const focused=desk.getByRole('region',{name:'Exact crew appointment'});await focused.getByText('Reschedule appointment',{exact:true}).click();
  await expect(focused.getByLabel('Assigned worker')).toHaveValue(workerA.id);
  await focused.getByLabel('New local start time').fill('2027-04-05T01:30');await focused.getByLabel('New local end time').fill('2027-04-05T02:30');
  await focused.getByLabel('Reason for rescheduling').fill('Synthetic conflict correction');
  await focused.getByRole('button',{name:'Check worker and window'}).click();await expect(focused.getByRole('region',{name:'Crew window preflight'})).toContainText('Recorded internal overlap');
  await focused.getByRole('button',{name:'Replace appointment'}).click();await expect(focused.getByRole('alert')).toContainText('already has an appointment');
  await focused.getByLabel('New local start time').fill('2027-04-05T14:30');await focused.getByLabel('New local end time').fill('2027-04-05T15:00');
  await focused.getByRole('button',{name:'Check worker and window'}).click();await expect(focused.getByRole('region',{name:'Crew window preflight'})).toContainText('Warranty service visit');
  await focused.getByRole('button',{name:'Replace appointment'}).click();await expect(focused.getByRole('alert')).toContainText('already has a warranty visit');
  await focused.getByLabel('New local start time').fill('2027-04-05T10:00');await focused.getByLabel('New local end time').fill('2027-04-05T11:00');
  await focused.getByRole('button',{name:'Replace appointment'}).click();await expect(focused.getByRole('status')).toContainText('Appointment replaced');
  const read=await send(managerPage,dispatch(p1.id));
  expect(read.appointments.find((x:{id:string})=>x.id===a1.id).status).toBe('replaced');
  expect(read.appointments.find((x:{data:{replacesId:string}})=>x.data.replacesId===a1.id)).toMatchObject({status:'scheduled',data:{startsAt:'2027-04-05T10:00:00.000Z',endsAt:'2027-04-05T11:00:00.000Z'}});
 }finally{await Promise.allSettled(contexts.map(c=>c.close()));if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);await pg.end();}
});
