import {expect,test,type Page} from '@playwright/test';
import {signInToExactAppRoot} from './exact-host-sso';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';
const app='https://app.operatoros.net',auth='https://auth.operatoros.net',slug='church-ops';
const operations='/api/modules/'+slug+'/industry-operations',interest=operations+'/volunteer-interest';
const kind='industry_v1:private_adult_volunteer_interest';
const consentEdition='adult-volunteer-interest-v1';
async function api(page:Page,tenant:string,path:string,method='GET',body?:object){
 return page.evaluate(async({tenant,path,method,body})=>{
  const r=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
   headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  return {status:r.status,body:await r.json(),cache:r.headers.get('cache-control')};
 },{tenant,path,method,body});
}
test('Adult Church interest follows exact signed consent to a coordinator-linked roster review without granting work',async({page,request,browser,context})=>{
 test.setTimeout(150_000);
 const {database,apiUrl,rootUrl,webUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
 const tenant=process.env.OPERATOROS_CH_VOLUNTEER_INTEREST_PILOT_TENANT_ID;
 expect(tenant).toMatch(/^[a-f0-9-]{36}$/);if(!tenant)throw Error('Dedicated pilot only');
 expect(process.env.OPERATOROS_CH_VOLUNTEER_INTEREST_ENABLED).toBe('1');
 const emails=['manager','adult','neighbor'].map(n=>'ch-interest-'+n+'-'+randomUUID()+'@example.test');
 const password='Synthetic-Church-Interest-108!'+randomUUID();
 const pg=new Client({connectionString:database.url}),phone=await browser.newContext({viewport:{width:390,height:844},ignoreHTTPSErrors:true,serviceWorkers:'block'}),
 neighborCtx=await browser.newContext({viewport:{width:390,height:844},ignoreHTTPSErrors:true,serviceWorkers:'block'});
 let promoted:string|undefined,connected=false;
 try{
  const permitted=new Set([rootUrl,auth,app]);
  for(const [i,c] of [context,phone,neighborCtx].entries())await c.route('**/*',route=>{
   const req=route.request();if(!permitted.has(new URL(req.url()).origin))return route.abort();
   return route.continue({headers:{...req.headers(),'x-forwarded-for':'10.78.67.'+String(31+i)}});
  });
  for(const [i,email] of emails.entries()){
   const r=await request.post(apiUrl+'/v1/auth/register',{headers:{host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net',
    'x-forwarded-proto':'https','x-forwarded-for':'10.78.68.'+String(31+i)},data:{email,password,name:'Synthetic adult interest '+i}});
   expect(r.status(),await r.text()).toBe(202);
  }
  await pg.connect();connected=true;
  const u=await pg.query<{id:string;email:string;home:string}>('SELECT id,email,current_tenant_id AS home FROM users WHERE email=ANY($1)',[emails]);
  expect(u.rows).toHaveLength(3);const [manager,adult,neighbor]=emails.map(email=>u.rows.find(row=>row.email===email)!);
  const modules=await pg.query<{id:string;status:string}>('SELECT id,status FROM modules WHERE slug=$1 AND archived_at IS NULL',[slug]);
  expect(modules.rows).toHaveLength(1);const mod=modules.rows[0];
  if(mod.status==='coming_soon'){
   const r=await pg.query<{id:string}>("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon' RETURNING id",[mod.id]);
   promoted=r.rows[0]?.id;expect(promoted).toBe(mod.id);
  }else expect(['live','active','beta']).toContain(mod.status);
  await pg.query("INSERT INTO tenants(id,name,slug,type,owner_user_id,status) VALUES($1,'Synthetic Church adult interest',$2,'company',$3,'active')",[tenant,'church-interest-fixture-'+tenant,manager.id]);
  await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'owner'),($1,$3,'member'),($1,$4,'member')",[tenant,manager.id,adult.id,neighbor.id]);
  await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id=ANY($2)',[tenant,[manager.id,adult.id,neighbor.id]]);
  await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES($1,$2,'enabled','admin',false)",[tenant,mod.id]);
  await pg.query("INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES($1,$2,$3,'manager')",[tenant,manager.id,mod.id]);
  await page.setViewportSize({width:1440,height:900});
  await signInToExactAppRoot(page,rootUrl,emails[0],password);
  const volunteer=await phone.newPage(),other=await neighborCtx.newPage();
  await signInToExactAppRoot(volunteer,rootUrl,emails[1],password);await signInToExactAppRoot(other,rootUrl,emails[2],password);
  expect(await api(volunteer,tenant,interest+'/availability')).toMatchObject({status:200,body:{tenantId:tenant,accountId:adult.id,enabled:true}});
  expect(await api(volunteer,adult.home,interest+'/availability')).toMatchObject({status:200,body:{tenantId:adult.home,accountId:adult.id,enabled:false}});
  expect((await api(volunteer,adult.home,interest)).status).toBe(404);
  expect((await api(volunteer,tenant,operations)).status).toBe(403);
  expect((await api(volunteer,tenant,interest+'/admin')).status).toBe(403);
  const template={requestId:randomUUID(),interest:'service-setup',consentEdition,adultAttested:true,consentConfirmed:true};
  expect((await api(volunteer,tenant,interest,'POST',{...template,adultAttested:false})).status).toBe(400);
  expect((await api(volunteer,tenant,interest,'POST',{...template,consentConfirmed:false})).status).toBe(400);
  expect((await api(volunteer,tenant,interest,'POST',{...template,roleNotes:'unapproved free text'})).status).toBe(400);
  await volunteer.goto(app+'/app');
  const entry=volunteer.getByRole('region',{name:'Adult volunteer interest',exact:true});
  await expect(entry.getByRole('link',{name:'Open adult volunteer interest'})).toBeVisible();
  await entry.getByRole('link').click();
  await expect(volunteer.getByRole('heading',{name:'Adult volunteer interest',exact:true})).toBeVisible();
  const own=volunteer.getByRole('region',{name:'My adult volunteer interest'});
  await expect(own.getByRole('button',{name:'Check my volunteer interest'})).toBeVisible({timeout:15_000});
  await own.getByRole('button',{name:'Check my volunteer interest'}).click();
  await own.getByLabel('Area of interest').selectOption('service-setup');
  await expect(own.getByRole('button',{name:'Submit adult interest'})).toBeDisabled();
  await own.getByLabel('I am at least 18 years old.').check();
  await expect(own.getByRole('button',{name:'Submit adult interest'})).toBeDisabled();
  await own.getByLabel(/I consent to this organization/).check();
  let submits=0;
  await volunteer.route(app+interest,async route=>{
   if(route.request().method()!=='POST')return route.continue();
   submits++;
   const r=await route.fetch({url:webUrl+interest,maxRedirects:0,headers:{...await route.request().allHeaders(),
    host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});
   expect(r.status(),await r.text()).toBe(201);await route.abort('failed');
  },{times:1});
  await own.getByRole('button',{name:'Submit adult interest'}).click();
  await expect(own.getByRole('status')).toContainText('Awaiting coordinator review. Receipt');
  expect(submits).toBe(1);
  const first=await api(volunteer,tenant,interest);
  expect(first).toMatchObject({status:200,cache:'private, no-store',body:{tenantId:tenant,accountId:adult.id,canSubmit:false,requests:[{interest:'service-setup',state:'pending',version:1}]}});
  const row=first.body.requests[0];
  expect(JSON.stringify(row)).not.toContain(adult.id);expect(JSON.stringify(row)).not.toContain(emails[1]);
  expect((await api(volunteer,tenant,interest,'POST',{...template,requestId:row.requestId})).status).toBe(200);
  expect((await api(volunteer,tenant,interest,'POST',{...template,requestId:row.requestId,interest:'general'})).status).toBe(409);
  expect((await api(volunteer,tenant,interest,'POST',template)).status).toBe(409);
  expect((await api(other,tenant,interest)).body.requests).toEqual([]);
  expect((await api(other,tenant,interest+'/withdraw','POST',{requestId:row.id,expectedVersion:1,confirmed:true})).status).toBe(404);
  expect((await api(other,neighbor.home,interest)).status).toBe(404);
  expect(await volunteer.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  const initialReview=await api(page,tenant,interest+'/admin');
  expect(initialReview.body.requests).toEqual([expect.objectContaining({id:row.id,accountId:adult.id,linked:null,canAccept:false})]);
  expect((await api(page,tenant,interest+'/admin','POST',{action:'accept',requestId:row.id,expectedVersion:1,confirmed:true,
   evidence:{linkId:randomUUID(),linkVersion:1,rosterId:randomUUID(),rosterVersion:1}})).status).toBe(409);
  const roster=await api(page,tenant,operations,'POST',{kind:'volunteer',title:'Synthetic exact roster',data:{team:'Service',roleNotes:'Private roster note'}});
  expect(roster.status,JSON.stringify(roster.body)).toBe(201);
  const linked=await api(page,tenant,operations+'/volunteer-self/link','POST',{action:'link',userId:adult.id,volunteerId:roster.body.id});
  expect(linked).toMatchObject({status:200,body:{linked:true}});
  const snap=async()=>(await pg.query("SELECT id,item_type,status,version,data FROM module_workflow_items WHERE tenant_id=$1 AND item_type<>$2 ORDER BY id",[tenant,kind])).rows;
  const before=await snap();
  await page.goto(app+'/app/apps/'+slug);
  await page.getByRole('button',{name:/^Volunteer roster/}).click();
  const desk=page.getByRole('region',{name:'Coordinator adult volunteer interests'});
  await desk.getByRole('button',{name:'Load current volunteer interests'}).click();
  await expect(desk.getByText(/Existing roster link: Synthetic exact roster/)).toBeVisible();
  await expect(desk.getByText(/Private roster note/)).toHaveCount(0);
  await desk.getByRole('button',{name:'Review exact interest'}).click();
  await expect(desk.getByRole('button',{name:'Accept exact interest for follow-up'})).toBeDisabled();
  await desk.getByRole('checkbox').check();
  let decisions=0;
  await page.route(app+interest+'/admin',async route=>{
   if(route.request().method()!=='POST')return route.continue();
   decisions++;
   const r=await route.fetch({url:webUrl+interest+'/admin',maxRedirects:0,headers:{...await route.request().allHeaders(),
    host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});
   expect(r.status(),await r.text()).toBe(200);await route.abort('failed');
  },{times:1});
  await desk.getByRole('button',{name:'Accept exact interest for follow-up'}).click();
  await expect(desk.getByRole('status')).toContainText('Interest accepted for roster follow-up. Receipt');
  expect(decisions).toBe(1);expect(await snap()).toEqual(before);
  const accepted=await api(volunteer,tenant,interest);
  expect(accepted.body.requests[0]).toMatchObject({id:row.id,state:'accepted',version:2});
  expect(JSON.stringify(accepted.body.requests[0])).not.toContain(roster.body.id);
  const ordinary=await api(page,tenant,operations);expect(JSON.stringify(ordinary.body)).not.toContain(row.id);
  expect((await api(page,tenant,operations+'/'+row.id,'PATCH',{expectedVersion:2,status:'active'})).status).toBe(404);
  const removed=await api(page,tenant,operations+'/volunteer-self/link','POST',{action:'revoke',userId:adult.id,volunteerId:roster.body.id});
  expect(removed.status).toBe(200);
  await volunteer.reload();await own.getByRole('button',{name:'Check my volunteer interest'}).click();
  await expect(own.getByText(/Roster link changed; coordinator review required/)).toBeVisible();
  await own.getByRole('button',{name:'Review withdrawal'}).click();
  await own.getByLabel('Withdraw my consent for this exact interest request.').check();
  await own.getByRole('button',{name:'Withdraw exact consent'}).click();
  await expect(own.getByRole('status')).toContainText('Consent withdrawn. Receipt');
  expect((await api(page,tenant,interest+'/admin')).body.requests).toEqual([]);
  expect((await api(volunteer,tenant,interest)).body.requests[0]).toMatchObject({state:'withdrawn',version:3});
  const old=await pg.query<{data:Record<string,unknown>}>('SELECT data FROM module_workflow_items WHERE id=$1',[row.id]);
  expect(old.rows[0].data).toMatchObject({decisionAction:'accept',rosterId:roster.body.id,adultAttested:true,consentConfirmed:true});
  const second=await api(volunteer,tenant,interest,'POST',{...template,requestId:randomUUID()});expect(second.status).toBe(201);
  const id2=second.body.request.id;
  await pg.query('DELETE FROM tenant_users WHERE tenant_id=$1 AND user_id=$2',[tenant,adult.id]);
  expect((await api(volunteer,tenant,interest)).status).toBe(404);
  await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'member')",[tenant,adult.id]);
  expect((await api(volunteer,tenant,interest)).body.requests).toEqual([]);
  expect((await api(page,tenant,interest+'/admin?requestId='+id2)).status).toBe(404);
  expect((await api(volunteer,tenant,interest+'/withdraw','POST',{requestId:id2,expectedVersion:1,confirmed:true})).status).toBe(404);
  const count=await pg.query<{n:number}>('SELECT count(*)::int n FROM module_workflow_items WHERE tenant_id=$1 AND item_type=$2',[tenant,kind]);
  expect(count.rows[0].n).toBe(2);
  if(process.env.OPERATOROS_CH_GROUP_MEETING_INTENT_ENABLED==='1'){
   const joins=operations+'/small-group-joins',groups=operations+'/small-groups',intent=operations+'/small-group-meeting-intent';
   // Independently re-establish an exact current member link after the prior CH-02
   // withdrawal exercise; never use interest consent as group authority.
   expect((await api(page,tenant,operations+'/volunteer-self/link','POST',{action:'link',userId:adult.id,volunteerId:roster.body.id})).status).toBe(200);
   const group=await api(page,tenant,operations,'POST',{kind:'church_small_group',title:'Synthetic adult fellowship',data:{leaderUserId:neighbor.id,joinRequests:'on'}});
   expect(group.status,JSON.stringify(group.body)).toBe(201);
   const requested=await api(volunteer,tenant,joins+'/apply','POST',{groupId:group.body.id,groupVersion:group.body.version,adultAttested:true});
   expect(requested.status).toBe(200);const approvalId=requested.body.requestId;
   const pending=await api(other,tenant,joins+'/'+group.body.id+'/leader');expect(pending.body.requests[0]).toMatchObject({id:approvalId,rosterId:roster.body.id,canApprove:true});
   expect((await api(other,tenant,joins+'/action','POST',{action:'approve',requestId:approvalId,expectedVersion:requested.body.version,expectedRosterId:roster.body.id,expectedGroupVersion:group.body.version})).status).toBe(200);
   const rosterRelease=await api(other,tenant,groups+'/'+group.body.id+'/roster-release');expect(rosterRelease.body.eligible).toHaveLength(1);const membership=rosterRelease.body.eligible[0];
   const date=new Date(Date.now()+6*86400000).toISOString().slice(0,10),time='09:30';
   const newMeeting=async(title:string,start=time)=>api(page,tenant,operations,'POST',{kind:'church_group_meeting',title,data:{groupId:group.body.id,date,time:start}});
   const meeting=await newMeeting('PRIVATE manager meeting label');expect(meeting.status).toBe(201);
   const another=await newMeeting('PRIVATE successor meeting label','11:30');expect(another.status).toBe(201);
   const pair={groupId:group.body.id,meetingId:meeting.body.id,memberId:membership.id},q='?'+new URLSearchParams(pair);
   const review=()=>api(other,tenant,intent+'/leader'+q);
   const proof=await review();expect(proof.status,JSON.stringify(proof.body)).toBe(200);expect(proof.body).toMatchObject({canRelease:true,source:{window:{date,time},rosterName:'Synthetic exact roster'}});
   expect((await api(page,tenant,intent+'/leader'+q)).status).toBe(404);expect((await api(volunteer,tenant,intent+'/leader'+q)).status).toBe(404);
   expect((await api(other,tenant,operations)).status).toBe(403); // scoped leader not module manager
   expect((await api(volunteer,tenant,intent+'/mine')).body.requests).toEqual([]);
   const release={...pair,action:'release',grantId:randomUUID(),sourceDigest:proof.body.source.sourceDigest,priorId:null,confirmed:true};
   expect((await api(other,tenant,intent+'/leader','POST',{...release,sourceDigest:'0'.repeat(64)})).status).toBe(409);
   expect([403,404]).toContain((await api(other,neighbor.home,intent+'/leader','POST',release)).status);
   await other.setViewportSize({width:1440,height:900});await other.goto(app+'/church-small-groups');
   await other.getByRole('button',{name:'Load my groups',exact:true}).click();await other.getByRole('button',{name:'Synthetic adult fellowship',exact:true}).click();
   await other.getByRole('button',{name:/PRIVATE manager meeting label/}).click();
   const leaderDesk=other.getByRole('region',{name:'Adult group meeting intent release'});
   await expect(leaderDesk).toBeVisible();
   await leaderDesk.getByLabel('Approved group member').selectOption(membership.id);await leaderDesk.getByRole('button',{name:'Review exact meeting and member'}).click();
   await expect(leaderDesk.getByText('Verified roster member: Synthetic exact roster')).toBeVisible();await leaderDesk.getByRole('checkbox').check();
   let releaseWrites=0;let exactRelease:object|undefined;
   await other.route(app+intent+'/leader',async route=>{if(route.request().method()!=='POST')return route.fallback();releaseWrites++;exactRelease=route.request().postDataJSON();
    const r=await route.fetch({url:webUrl+intent+'/leader',maxRedirects:0,headers:{...await route.request().allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});expect(r.status()).toBe(200);await route.abort('failed');},{times:1});
   await leaderDesk.getByRole('button',{name:'Release meeting intent request'}).click();await expect(leaderDesk.getByRole('status')).toHaveText('Exact meeting intent request released. Nothing was sent.');expect(releaseWrites).toBe(1);
   const mine=await api(volunteer,tenant,intent+'/mine');expect(mine.cache).toBe('private, no-store');expect(mine.body.requests).toHaveLength(1);const granted=mine.body.requests[0];expect(granted.window).toEqual({date,time});
   expect((await api(other,tenant,intent+'/leader','POST',exactRelease)).body.grantId).toBe(granted.id);
   for(const hidden of [group.body.id,meeting.body.id,membership.id,roster.body.id,neighbor.id,'PRIVATE manager','Private roster note','sourceDigest','leaderId','memberId','approval'])expect(JSON.stringify(mine.body)).not.toContain(hidden);
   expect((await api(other,tenant,intent+'/mine')).body.requests).toEqual([]);
   expect((await api(other,tenant,intent+'/mine','POST',{grantId:granted.id,expectedVersion:1,responseId:randomUUID(),priorResponseId:null,choice:'attending',confirmed:true})).status).toBe(404);
   await volunteer.goto(app+'/church-small-groups/join');await volunteer.getByRole('button',{name:'Load groups accepting requests'}).click();
   const memberDesk=volunteer.getByRole('region',{name:'My adult group meeting intent'});await expect(memberDesk.getByText(new RegExp(date+' at '+time))).toBeVisible();
   await memberDesk.getByLabel('My meeting intent').selectOption('attending');await memberDesk.getByRole('checkbox').check();
   let writes=0;let exactResponse:object|undefined;
   await volunteer.route(app+intent+'/mine',async route=>{if(route.request().method()!=='POST')return route.fallback();writes++;exactResponse=route.request().postDataJSON();
    const r=await route.fetch({url:webUrl+intent+'/mine',maxRedirects:0,headers:{...await route.request().allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https'}});expect(r.status()).toBe(200);await route.abort('failed');},{times:1});
   await memberDesk.getByRole('button',{name:'Record meeting intent'}).click();await expect(memberDesk.getByRole('status')).toHaveText('Exact meeting intent recorded. This is not attendance.');expect(writes).toBe(1);
   const first=(await api(volunteer,tenant,intent+'/mine')).body.requests[0];expect(first.response).toMatchObject({choice:'attending',revision:1,priorId:null});
   expect((await api(volunteer,tenant,intent+'/mine','POST',exactResponse)).body.response).toEqual(first.response);
   await memberDesk.getByLabel('My meeting intent').selectOption('not_attending');await memberDesk.getByRole('checkbox').check();await memberDesk.getByRole('button',{name:'Record meeting intent'}).click();
   await expect(memberDesk.getByText('Current intent revision 2: Do not intend to attend')).toBeVisible();
   const latest=(await api(volunteer,tenant,intent+'/mine')).body.requests[0];expect(latest.response).toMatchObject({choice:'not_attending',revision:2,priorId:first.response.id});
   expect((await api(volunteer,tenant,intent+'/mine','POST',exactResponse)).status).toBe(409); // obsolete response cannot claim current intent
   await leaderDesk.getByRole('button',{name:'Review exact meeting and member'}).click();await expect(leaderDesk.getByText('Current intent revision 2: Do not intend to attend')).toBeVisible();
   expect(await volunteer.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
   expect((await api(other,tenant,groups+'/'+pair.groupId+'/'+pair.meetingId)).body.history).toEqual([]);
   const rowBefore=(await pg.query<{data:object}>('SELECT data FROM module_workflow_items WHERE id=$1 AND tenant_id=$2',[granted.id,tenant])).rows[0].data;
   expect(rowBefore).toMatchObject({responses:[first.response,latest.response]});
   const past=Date.now()-8*86400000;await pg.query("UPDATE module_workflow_items SET data=data||jsonb_build_object('releasedAt',$1::text,'expiresAt',$2::text) WHERE id=$3 AND tenant_id=$4",[new Date(past).toISOString(),new Date(past+7*86400000).toISOString(),granted.id,tenant]);
   expect((await api(volunteer,tenant,intent+'/mine')).body.requests).toEqual([]);await pg.query('UPDATE module_workflow_items SET data=$1 WHERE id=$2 AND tenant_id=$3',[rowBefore,granted.id,tenant]);
   await leaderDesk.getByRole('checkbox').check();await leaderDesk.getByRole('button',{name:'Revoke meeting intent access'}).click();await expect(leaderDesk.getByRole('status')).toHaveText('Exact meeting intent access revoked.');
   expect((await api(volunteer,tenant,intent+'/mine')).body.requests).toEqual([]);
   const rerun=(await review()).body;const again={...release,grantId:randomUUID(),priorId:rerun.priorId,sourceDigest:rerun.source.sourceDigest};
   expect((await api(other,tenant,intent+'/leader','POST',again)).status).toBe(200);expect((await api(volunteer,tenant,intent+'/mine')).body.requests[0]).toMatchObject({id:again.grantId,response:null});
   expect((await api(other,tenant,groups+'/record','POST',{action:'close',groupId:pair.groupId,meetingId:pair.meetingId,meetingVersion:meeting.body.version,requestId:randomUUID()})).status).toBe(200);
   expect((await api(volunteer,tenant,intent+'/mine')).body.requests).toEqual([]);
   expect((await review()).body.grant.state).toBe('stale');
   const nextPair={...pair,meetingId:another.body.id},next=(await api(other,tenant,intent+'/leader?'+new URLSearchParams(nextPair))).body;
   expect((await api(other,tenant,intent+'/leader','POST',{...release,...nextPair,grantId:randomUUID(),priorId:null,sourceDigest:next.source.sourceDigest})).status).toBe(200);
   expect((await api(volunteer,tenant,intent+'/mine')).body.requests).toHaveLength(1);
   // Revoking/recreating the exact manager-verified link never revives the old authorization.
   expect((await api(page,tenant,operations+'/volunteer-self/link','POST',{action:'revoke',userId:adult.id,volunteerId:roster.body.id})).status).toBe(200);
   expect((await api(volunteer,tenant,intent+'/mine')).body.requests).toEqual([]);
   expect((await api(page,tenant,operations+'/volunteer-self/link','POST',{action:'link',userId:adult.id,volunteerId:roster.body.id})).status).toBe(200);
   expect((await api(volunteer,tenant,intent+'/mine')).body.requests).toEqual([]);
   const stale=(await api(other,tenant,intent+'/leader?'+new URLSearchParams(nextPair))).body;
   expect((await api(other,tenant,intent+'/leader','POST',{...nextPair,action:'revoke',grantId:stale.grant.id,expectedVersion:stale.grant.version,confirmed:true})).status).toBe(200);
   const reissue=(await api(other,tenant,intent+'/leader?'+new URLSearchParams(nextPair))).body;
   expect((await api(other,tenant,intent+'/leader','POST',{...release,...nextPair,grantId:randomUUID(),priorId:reissue.priorId,sourceDigest:reissue.source.sourceDigest})).status).toBe(200);
   expect((await api(volunteer,tenant,intent+'/mine')).body.requests).toHaveLength(1);
   const leave=(await api(volunteer,tenant,groups+'/self-roster-release/'+approvalId)).body.basis;
   const withdrawn=await api(volunteer,tenant,groups+'/self-roster-release','POST',{...leave,requestId:randomUUID(),reason:'member-request',confirmed:true});
   expect(withdrawn.status).toBe(201);expect(withdrawn.body.receipt.memberId).toBe(membership.id);
   expect((await api(volunteer,tenant,intent+'/mine')).body.requests).toEqual([]);
   expect((await pg.query('SELECT count(*)::int n FROM module_workflow_items WHERE tenant_id=$1 AND item_type=\'industry_v1:church_group_attendance\'',[tenant])).rows[0].n).toBe(0);
   expect(JSON.stringify((await api(page,tenant,operations)).body)).not.toContain('private_church_group_meeting_intent');
   expect((await pg.query('SELECT count(*)::int n FROM module_workflow_items WHERE tenant_id=$1 AND item_type=$2',[tenant,kind])).rows[0].n).toBe(2);
  }
 }finally{
  try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}
  finally{if(connected)await pg.end();await phone.close();await neighborCtx.close();}
 }
});
