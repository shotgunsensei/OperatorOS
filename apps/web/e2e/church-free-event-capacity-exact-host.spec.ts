import { expect,test,type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { assertLocalBrowserTestEnvironment } from '../../../scripts/parity/lib/database.mjs';

type FixtureClient={connect():Promise<void>;end():Promise<void>;
  query<Row=unknown>(statement:string,values?:unknown[]):Promise<{rows:Row[];rowCount:number|null}>};
const {Client}=createRequire(import.meta.url)('pg') as {Client:new(options:{connectionString:string})=>FixtureClient};
const app='https://app.operatoros.net',auth='https://auth.operatoros.net',slug='church-ops';
const ops='/api/modules/'+slug+'/industry-operations';

async function json(page:Page,tenant:string,path:string,body?:unknown){
  return page.evaluate(async input=>{
    const response=await fetch(input.path,{method:input.body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
      headers:{'X-Tenant-Id':input.tenant,...(input.body?{'Content-Type':'application/json'}:{})},
      ...(input.body?{body:JSON.stringify(input.body)}:{})});
    return {status:response.status,body:await response.json()};
  },{tenant,path,body});
}
async function patch(page:Page,tenant:string,path:string,body:unknown){
  return page.evaluate(async input=>{
    const response=await fetch(input.path,{method:'PATCH',credentials:'same-origin',cache:'no-store',redirect:'error',
      headers:{'X-Tenant-Id':input.tenant,'Content-Type':'application/json'},body:JSON.stringify(input.body)});
    return {status:response.status,body:await response.json()};
  },{tenant,path,body});
}
const exact=(route:string,method='POST')=>(res:{url():string;request():{method():string}})=>
  new URL(res.url()).origin===app&&new URL(res.url()).pathname===route&&res.request().method()===method;

test('Exact-host phone coordinator promotes a waiting adult and revalidates seating without overwriting prior readiness',async({page,context,request})=>{
  test.setTimeout(120_000);
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const managerEmail='church-capacity-'+randomUUID()+'@example.test';
  const password='Church-Capacity-Disposable-519!';
  const address='10.78.38.41';
  const waitingEmail='church-capacity-waiting-'+randomUUID()+'@example.test';
  const signup=await request.post(apiUrl+'/v1/auth/register',{headers:{
    host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':address,
  },data:{email:managerEmail,password,name:'Synthetic event coordinator'}});
  expect(signup.status(),await signup.text()).toBe(202);
  const waitingSignup=await request.post(apiUrl+'/v1/auth/register',{headers:{
    host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':address,
  },data:{email:waitingEmail,password,name:'Synthetic waiting adult'}});
  expect(waitingSignup.status(),await waitingSignup.text()).toBe(202);
  const pg=new Client({connectionString:database.url});
  await pg.connect();
  let promoted=false,moduleId:string|undefined;
  try{
    // Preserve genuine browser/API traffic; prevent all network access outside the mapped loopback stack.
    const origins=new Set([rootUrl,app,auth]);
    await context.route('**/*',route=>{
      if(!origins.has(new URL(route.request().url()).origin))return route.abort();
      return route.continue({headers:{...route.request().headers(),'x-forwarded-for':address}});
    });
    const users=await pg.query<{id:string;current_tenant_id:string}>('SELECT id,current_tenant_id FROM users WHERE email=$1',[managerEmail]);
    expect(users.rows).toHaveLength(1);
    const user=users.rows[0],tenant=user.current_tenant_id;
    const modules=await pg.query<{id:string;status:string}>('SELECT id,status FROM modules WHERE slug=$1 AND archived_at IS NULL',[slug]);
    expect(modules.rows).toHaveLength(1);
    moduleId=modules.rows[0].id;
    if(modules.rows[0].status==='coming_soon'){
      const change=await pg.query("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon'",[moduleId]);
      promoted=change.rowCount===1;
    }
    await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES ($1,$2,'enabled','admin',false)",[tenant,moduleId]);
    await pg.query("INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES ($1,$2,$3,'manager')",[tenant,user.id,moduleId]);

    await page.setViewportSize({width:390,height:844});
    await page.goto(rootUrl+'/app');
    await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
    await page.getByTestId('input-email').fill(managerEmail);
    await page.getByTestId('input-password').fill(password);
    await page.getByTestId('button-login').click();
    await expect(page).toHaveURL(/^https:\/\/app\.operatoros\.net\//);
    await expect.poll(async()=>(await context.cookies(app)).some(cookie=>cookie.name==='operatoros_session')).toBe(true);
    // The intermediate callback can scrub its code and set the cookie before leaving.
    // Only the final signed workspace may issue the fixture's single seed writes.
    await expect(page).toHaveURL(app+'/');
    await page.waitForLoadState('domcontentloaded');
    const identity=await json(page,tenant,'/api/auth/me');
    expect(identity).toMatchObject({status:200,body:{user:{id:user.id,email:managerEmail}}});
    await expect(page).toHaveURL(app+'/');
    expect(new URL(page.url()).searchParams.has('code')).toBe(false);
    await page.evaluate(selected=>localStorage.setItem('activeTenantId',selected),tenant);

    async function record(kind:string,title:string,data:Record<string,unknown>){
      const result=await json(page,tenant,ops,{kind,title,data});
      expect(result.status,JSON.stringify(result.body)).toBe(201);
      return result.body as {id:string;version:number;status:string;data:Record<string,unknown>};
    }
    async function stage(row:{id:string;version:number},status:string,data?:Record<string,unknown>){
      const result=await patch(page,tenant,ops+'/'+row.id,{status,expectedVersion:row.version,...(data?{data}:{})});
      expect(result.status,JSON.stringify(result.body)).toBe(200);
      return result.body as {id:string;version:number;status:string;data:Record<string,unknown>};
    }
    const nextSunday=new Date(Date.now()+14*86_400_000);
    nextSunday.setUTCDate(nextSunday.getUTCDate()+((7-nextSunday.getUTCDay())%7));
    const date=nextSunday.toISOString().slice(0,10),location='Exact synthetic hall',title='Synthetic open coordination event';
    const campus=await record('church_campus','Synthetic Eastern campus',{code:'EAST',timeZone:'America/New_York'});
    const resource=await record('church_resource','Synthetic room',{code:'ROOMCAP',category:'room',location,
      campusId:campus.id,campusTimeZone:'America/New_York'});
    const booking=await stage(await record('resource_reservation','Synthetic approved booking',{resourceId:resource.id,date,
      setupStart:'10:00',useStart:'10:15',useEnd:'12:00',resetEnd:'12:30'}),'approved');
    const series=await record('church_service_series','Synthetic crew series',{campusId:campus.id});
    await record('church_series_version','Synthetic crew schedule',{seriesId:series.id,effectiveFrom:date,weeklyDay:'0',
      time:'10:00',durationMinutes:'120',location,serviceName:'Synthetic door crew'});
    const reviewSchedule=await json(page,tenant,ops+'/campus-schedule/preview',{seriesId:series.id,date});
    expect(reviewSchedule.status,JSON.stringify(reviewSchedule.body)).toBe(200);
    const openedSchedule=await json(page,tenant,ops+'/campus-schedule/materialize',{seriesId:series.id,date,digest:reviewSchedule.body.review.digest});
    expect(openedSchedule.status,JSON.stringify(openedSchedule.body)).toBe(200);
    const serviceId=openedSchedule.body.serviceId as string;
    const adult=await record('volunteer','Synthetic qualified opener',{team:'Operations',roleNotes:'Not part of readiness views'});
    await record('volunteer_qualification','Synthetic opening certification',{volunteerId:adult.id,code:'EVENT-DESK',
      from:date,through:date,proofRef:'QF-EXACTCAPACITY',adultAttestation:'verified'});
    const vacancy=await record('coverage','Synthetic opening desk',{serviceId,assignment:'',volunteerId:'',handoff:'',qualificationCode:'EVENT-DESK'});
    const duty=await stage(await stage(vacancy,'assigned',{assignment:'Synthetic qualified opener',volunteerId:adult.id}),'confirmed');
    const event=await stage(await record('church_free_event',title,{date,time:'10:30',location,capacity:'1'}),'open');
    const attendees=await pg.query<{id:string}>('SELECT id FROM users WHERE email=$1',[waitingEmail]);
    expect(attendees.rows).toHaveLength(1);
    const waiter=attendees.rows[0].id;
    await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES ($1,$2,'member')",[tenant,waiter]);
    const held=await json(page,tenant,ops+'/free-events/request',{action:'register',eventId:event.id,
      eventVersion:event.version,requestId:randomUUID()});
    expect(held).toMatchObject({status:200,body:{status:'confirmed'}});
    // Seed the initial waiting row in the disposable database so the signed
    // browser can stay in the actual coordinator session throughout the promotion.
    const waiting=await pg.query<{id:string}>(`INSERT INTO module_workflow_items
      (tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
      VALUES($1,$2,$3,'industry_v1:church_free_registration','Free event registration','waitlisted',$4) RETURNING id`,
      [tenant,waiter,slug,JSON.stringify({eventId:event.id})]);
    const waitingId=waiting.rows[0].id;
    const readiness=ops+'/free-events-readiness/'+event.id,cap=ops+'/free-events/'+event.id+'/coordinator/increase-capacity';
    const plan={eventVersion:event.version,roomReservationId:booking.id,roomReservationVersion:booking.version,serviceId,serviceVersion:1,
      coverageId:duty.id,coverageVersion:duty.version,durationMinutes:60,verifiedSeatLimit:1,deskPlan:'alternate-desk-verified',
      adultLeadVerified:true,seatLimitVerified:true};
    const checked=await json(page,tenant,readiness+'/review',plan);
    expect(checked.status,JSON.stringify(checked.body)).toBe(200);
    const sealed=await json(page,tenant,readiness+'/release',{...plan,expectedDigest:checked.body.review.digest,confirmed:true});
    expect(sealed.status,JSON.stringify(sealed.body)).toBe(201);
    const original=sealed.body.receipt;
    expect(original.checks.seats).toBe(1);

    await page.goto(app+'/app/apps/'+slug);
    await page.getByRole('button',{name:/Volunteer roster/}).click();
    await page.getByText('Free events and waitlists',{exact:true}).click();
    const card=page.getByRole('article',{name:title,exact:true});
    await expect(card.getByText(/1 seats · open/)).toBeVisible();
    const workspace=card.getByText('Internal event readiness and opening handoff',{exact:true});
    await workspace.click();
    await card.getByRole('button',{name:'Check latest internal release',exact:true}).click();
    await expect(card.getByRole('status').filter({hasText:original.id})).toContainText('Readiness verified at this check');

    await card.getByRole('button',{name:'Review higher registration limit',exact:true}).click();
    const increase=card.getByRole('form',{name:'Review exact registration limit increase'});
    await increase.getByLabel('New registration limit',{exact:true}).fill('2');
    await increase.getByRole('combobox',{name:'Reason for increasing',exact:true}).selectOption('seating-plan-reviewed');
    await increase.getByRole('checkbox',{name:/new internal registration limit is appropriate/}).check();
    const [raised]=await Promise.all([page.waitForResponse(exact(cap)),
      increase.getByRole('button',{name:'Confirm registration limit increase',exact:true}).click()]);
    expect(raised.status()).toBe(200);
    expect(raised.request().postDataJSON()).toMatchObject({eventVersion:event.version,expectedCapacity:1,capacity:2,
      seatLimitVerified:true,confirmed:true});
    const capacity=await raised.json();
    expect(capacity).toMatchObject({capacity:2,newVersion:event.version+1,promotedCount:1});
    await expect(page.getByRole('status').filter({hasText:capacity.receiptId})).toContainText('Registration limit increased to 2 · 1 promoted from the waitlist');
    // During and after the authorized reload the old open details can remain as an inert transition.
    // Locate the exact fresh server-backed card, then open its own summary if it remounted closed.
    const updatedCard=page.locator('article[aria-label="'+title+'"]').filter({hasText:'2 seats · open'});
    await expect(updatedCard).toHaveCount(1);
    const eventsDetails=updatedCard.locator('xpath=..');
    const opening=eventsDetails.locator(':scope > summary');
    if(!await updatedCard.isVisible())await opening.click();
    await expect(updatedCard.getByText(/2 seats · open/)).toBeVisible();
    const queueRoute=ops+'/free-events/'+event.id+'/coordinator';
    const [queueResponse]=await Promise.all([page.waitForResponse(exact(queueRoute,'GET')),
      updatedCard.getByRole('button',{name:'Load coordinator queue',exact:true}).click()]);
    expect(queueResponse.status()).toBe(200);
    const {registrations}=await queueResponse.json();
    expect(registrations).toHaveLength(2);
    expect(registrations).toEqual(expect.arrayContaining([
      expect.objectContaining({userId:user.id,status:'confirmed',version:1}),
      expect.objectContaining({id:waitingId,userId:waiter,status:'confirmed',version:2}),
    ]));
    await expect(updatedCard.getByRole('region',{name:'Coordinator queue'})).toContainText('2 confirmed · 0 waitlisted');
    const latest=updatedCard.getByRole('button',{name:'Check latest internal release',exact:true});
    if(!await latest.isVisible())await updatedCard.getByText('Internal event readiness and opening handoff',{exact:true}).click();
    await latest.click();
    await expect(updatedCard.getByRole('status').filter({hasText:original.id})).toContainText('Earlier readiness is no longer current');
    const old=await json(page,tenant,readiness+'/latest');
    expect(old).toMatchObject({status:200,body:{receipt:original,current:false}});

    const ready=updatedCard.getByRole('form',{name:'Review event opening readiness'});
    await ready.getByRole('combobox',{name:'Exact approved room booking',exact:true}).selectOption(booking.id);
    await ready.getByRole('combobox',{name:'Exact confirmed adult opening duty',exact:true}).selectOption(duty.id);
    await ready.getByLabel('Reviewed event length in minutes').fill('60');
    await ready.getByLabel('Verified operational seat limit').fill('2');
    await ready.getByRole('combobox',{name:'Opening desk plan',exact:true}).selectOption('alternate-desk-verified');
    await ready.getByRole('checkbox',{name:/exact adult opening duty/}).check();
    await ready.getByRole('checkbox',{name:/operational seat limit/}).check();
    const [rechecked]=await Promise.all([page.waitForResponse(exact(readiness+'/review')),
      ready.getByRole('button',{name:'Review exact readiness',exact:true}).click()]);
    expect(rechecked.status()).toBe(200);
    expect(rechecked.request().postDataJSON()).toMatchObject({...plan,eventVersion:event.version+1,verifiedSeatLimit:2});
    const reviewed=updatedCard.getByRole('region',{name:'Confirm exact internal event release'});
    await expect(reviewed).toContainText('2 seats / 2 verified operational limit');
    await reviewed.getByRole('checkbox').check();
    const [renewed]=await Promise.all([page.waitForResponse(exact(readiness+'/release')),
      reviewed.getByRole('button',{name:'Record internal readiness release',exact:true}).click()]);
    expect(renewed.status()).toBe(201);
    const released=(await renewed.json()).receipt;
    expect(released.id).not.toBe(original.id);
    expect(released.checks).toMatchObject({eventVersion:event.version+1,seats:2,limit:2});
    await expect(updatedCard.getByRole('status').filter({hasText:released.id})).toContainText('Readiness verified at this check');
    expect(await updatedCard.evaluate(node=>node.scrollWidth-node.clientWidth)).toBeLessThanOrEqual(1);
  } finally {
    try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[moduleId]);}
    finally{await pg.end();}
  }
});
