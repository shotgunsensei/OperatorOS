import { expect, test, type Page } from '@playwright/test';
import { signInToExactAppRoot } from './exact-host-sso';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { assertLocalBrowserTestEnvironment } from '../../../scripts/parity/lib/database.mjs';

const slug='church-ops';
const app='https://app.operatoros.net';
const operational='/api/modules/'+slug+'/industry-operations';
const privateRoute=operational+'/volunteer-self';

async function requestJson(page:Page,tenant:string,path:string,method='GET',body?:unknown) {
  return page.evaluate(async ({tenant,path,method,body})=>{
    const response=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
      headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
    return {status:response.status,body:await response.json(),cache:response.headers.get('cache-control')};
  },{tenant,path,method,body});
}

test('Exact-host volunteer signs in via PKCE and only sees or accepts their linked assignment',async({page,request,browser,context})=>{
  test.setTimeout(100_000);
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const managerEmail='church-manager-'+randomUUID()+'@example.test';
  const memberEmail='church-volunteer-'+randomUUID()+'@example.test';
  const password='Church-Private-Disposable-519!';
  for(const [index,email] of [managerEmail,memberEmail].entries()){
    const res=await request.post(apiUrl+'/v1/auth/register',{headers:{
      host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https',
      'x-forwarded-for':'10.78.28.'+(33+index),
    },data:{email,password,name:index?'Synthetic Volunteer':'Synthetic Manager'}});
    expect(res.status(),await res.text()).toBe(202);
  }
  const pg=new Client({connectionString:database.url});
  const volunteerContext=await browser.newContext({viewport:{width:390,height:844}});
  await pg.connect();
  let promoted=false;
  let moduleId:string|undefined;
  const permitted=new Set([rootUrl,app,'https://auth.operatoros.net']);
  try{
    // The test proxy maps these exact hosts to loopback. Never use public endpoints.
    for(const [index,c] of [context,volunteerContext].entries())await c.route('**/*',route=>{
      if(!permitted.has(new URL(route.request().url()).origin))return route.abort();
      return route.continue({headers:{...route.request().headers(),'x-forwarded-for':'10.78.28.'+(33+index)}});
    });
    const {rows}=await pg.query<{id:string;current_tenant_id:string;email:string}>(
      'SELECT id,current_tenant_id,email FROM users WHERE email=ANY($1)',[[managerEmail,memberEmail]]);
    expect(rows).toHaveLength(2);
    const manager=rows.find(row=>row.email===managerEmail)!;
    const member=rows.find(row=>row.email===memberEmail)!;
    const tenant=manager.current_tenant_id;
    const found=await pg.query<{id:string;status:string}>('SELECT id,status FROM modules WHERE slug=$1 AND archived_at IS NULL',[slug]);
    expect(found.rows).toHaveLength(1);
    moduleId=found.rows[0].id;
    if(found.rows[0].status==='coming_soon'){
      const promotion=await pg.query("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon'",[moduleId]);
      promoted=promotion.rowCount===1;
    }
    await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES ($1,$2,'enabled','admin',false)",[tenant,moduleId]);
    await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES ($1,$2,'member')",[tenant,member.id]);
    await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id=$2',[tenant,member.id]);
    await pg.query("INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES ($1,$2,$3,'manager')",[tenant,manager.id,moduleId]);
    const memberGrant=await pg.query('SELECT id FROM tenant_user_module_access WHERE tenant_id=$1 AND user_id=$2 AND module_id=$3',[tenant,member.id,moduleId]);
    expect(memberGrant.rows).toHaveLength(0);

    await signInToExactAppRoot(page,rootUrl,managerEmail,password);
    async function record(kind:string,title:string,data:Record<string,unknown>){
      const response=await requestJson(page,tenant,operational,'POST',{kind,title,data});
      expect(response.status,JSON.stringify(response.body)).toBe(201);
      return response.body as {id:string;version:number};
    }
    const date=new Date(Date.now()+7*86_400_000).toISOString().slice(0,10);
    const service=await record('service','Synthetic service',{date,time:'09:00',location:'Fixture Hall',handoff:'Private run sheet note'});
    const own=await record('volunteer','Fixture AV volunteer',{team:'AV',roleNotes:'Private own roster note'});
    const other=await record('volunteer','Fixture usher',{team:'Welcome',roleNotes:'Private unrelated roster note'});
    async function assign(title:string,assignment:string,volunteerId:string) {
      const slot=await record('coverage',title,{serviceId:service.id,assignment:'',volunteerId:'',handoff:'Private coverage instructions'});
      const result=await requestJson(page,tenant,operational+'/'+slot.id,'PATCH',{
        status:'assigned',expectedVersion:slot.version,data:{assignment,volunteerId},
      });
      expect(result.status,JSON.stringify(result.body)).toBe(200);
      return result.body as {id:string;version:number};
    }
    const ownSlot=await assign('Sound board','Fixture AV volunteer',own.id);
    await assign('Unrelated usher role','Fixture usher',other.id);
    const link=await requestJson(page,tenant,privateRoute+'/link','POST',{action:'link',userId:member.id,volunteerId:own.id});
    expect(link).toMatchObject({status:200,body:{linked:true}});

    const volunteer=await volunteerContext.newPage();
    await signInToExactAppRoot(volunteer,rootUrl,memberEmail,password);
    // Select exactly the established disposable member organization; all API actions still use the real signed session.
    await volunteer.goto(app+'/church-volunteer');
    await expect(volunteer).toHaveURL(app+'/church-volunteer');
    await volunteer.evaluate(selected=>localStorage.setItem('activeTenantId',selected),tenant);
    await expect(volunteer.getByRole('heading',{name:'My Church assignments',exact:true})).toBeVisible();
    await volunteer.getByRole('button',{name:'Load my assignments',exact:true}).click();
    await expect(volunteer.getByRole('heading',{name:'Synthetic service: Sound board',exact:true})).toBeVisible();
    for(const privateText of ['Unrelated usher role','Private run sheet note','Private own roster note','Private unrelated roster note','Private coverage instructions']){
      await expect(volunteer.getByText(privateText,{exact:false})).toHaveCount(0);
    }
    const privateGet=await requestJson(volunteer,tenant,privateRoute);
    expect(privateGet.status,JSON.stringify(privateGet.body)).toBe(200);
    expect(privateGet.cache).toMatch(/no-store/i);
    expect(privateGet.body.assignments).toEqual([{coverageId:ownSlot.id,coverageVersion:ownSlot.version,
      serviceVersion:service.version,role:'Sound board',service:'Synthetic service',date,time:'09:00',location:'Fixture Hall',status:'assigned'}]);
    expect(await requestJson(volunteer,tenant,operational)).toMatchObject({status:403,body:{code:'TENANT_MODULE_ACCESS_DENIED'}});
    await volunteer.getByRole('button',{name:'Review acceptance',exact:true}).click();
    await volunteer.getByRole('button',{name:'Confirm acceptance',exact:true}).click();
    await expect(volunteer.getByRole('status')).toContainText(/Assignment accepted\. Receipt: [\da-f-]{36}/);
    await volunteer.reload();
    await volunteer.getByRole('button',{name:'Load my assignments',exact:true}).click();
    await expect(volunteer.getByText(date+' at 09:00 · Fixture Hall · Confirmed',{exact:true})).toBeVisible();
    await expect(volunteer.getByRole('button',{name:'Review acceptance',exact:true})).toHaveCount(0);
    expect(await volunteer.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    const event=await record('church_free_event','Synthetic members-only event',
      {date,time:'10:15',location:'Fixture Hall',capacity:'1'});
    const open=await requestJson(page,tenant,operational+'/'+event.id,'PATCH',
      {status:'open',expectedVersion:event.version});
    expect(open.status,JSON.stringify(open.body)).toBe(200);
    await volunteer.goto(app+'/church-events');
    await expect(volunteer).toHaveURL(app+'/church-events');
    await volunteer.getByRole('button',{name:'Load available events',exact:true}).click();
    await expect(volunteer.getByRole('heading',{name:'Synthetic members-only event',exact:true})).toBeVisible();
    await volunteer.getByRole('button',{name:'Request a free seat',exact:true}).click();
    await volunteer.getByRole('button',{name:'Confirm request',exact:true}).click();
    await expect(volunteer.getByRole('status')).toContainText(/Receipt [\da-f-]{36}/);
    await expect(volunteer.getByText('Your registration: confirmed',{exact:true})).toBeVisible();
    const eventView=await requestJson(volunteer,tenant,operational+'/free-events');
    expect(eventView.status,JSON.stringify(eventView.body)).toBe(200);
    expect(eventView.cache).toMatch(/no-store/i);
    expect(eventView.body.events).toEqual(expect.arrayContaining([expect.objectContaining(
      {id:event.id,registrationStatus:'confirmed'})]));
    expect(await requestJson(volunteer,tenant,operational)).toMatchObject({status:403});

    const group=await record('church_small_group','Synthetic adult group',{leaderUserId:member.id});
    await record('church_small_group_member','Synthetic group roster entry',{groupId:group.id,volunteerId:other.id});
    await record('church_group_meeting','Synthetic group meeting',{groupId:group.id,date,time:'11:00'});
    await volunteer.goto(app+'/church-small-groups');
    await expect(volunteer).toHaveURL(app+'/church-small-groups');
    await volunteer.getByRole('button',{name:'Load my groups',exact:true}).click();
    await volunteer.getByRole('button',{name:'Synthetic adult group',exact:true}).click();
    await volunteer.getByRole('button',{name:'Synthetic group meeting · '+date+' at 11:00',exact:true}).click();
    await expect(volunteer.getByText('Fixture usher',{exact:true})).toBeVisible();
    await expect(volunteer.getByText('Private unrelated roster note',{exact:true})).toHaveCount(0);
    await volunteer.getByRole('button',{name:'Mark present',exact:true}).click();
    await volunteer.getByRole('button',{name:'Confirm mark',exact:true}).click();
    await expect(volunteer.getByRole('status').filter({hasText:'Recorded. Receipt'})).toContainText(/Receipt [\da-f-]{36}/i);
    await volunteer.getByRole('button',{name:'Review meeting closure',exact:true}).click();
    await volunteer.getByRole('button',{name:'Confirm close',exact:true}).click();
    await expect(volunteer.getByText('Meeting closed',{exact:true})).toBeVisible();
    expect(await requestJson(volunteer,tenant,operational)).toMatchObject({status:403});

    const openGroup=await record('church_small_group','Synthetic open adult group',{leaderUserId:manager.id,joinRequests:'on'});
    await volunteer.goto(app+'/church-small-groups/join');
    await expect(volunteer).toHaveURL(app+'/church-small-groups/join');
    await volunteer.getByRole('button',{name:'Load groups accepting requests',exact:true}).click();
    await expect(volunteer.getByText('Synthetic open adult group',{exact:true})).toBeVisible();
    await expect(volunteer.getByText('Synthetic adult group',{exact:true})).toHaveCount(0);
    await volunteer.getByRole('button',{name:'Review request to join',exact:true}).click();
    await expect(volunteer.getByRole('button',{name:'Submit join request',exact:true})).toBeDisabled();
    await volunteer.getByRole('checkbox',{name:'I confirm I am an adult requesting for myself.',exact:true}).check();
    const joins=operational+'/small-group-joins';
    const [submitted]=await Promise.all([
      volunteer.waitForResponse(r=>new URL(r.url()).pathname===joins+'/apply'&&r.request().method()==='POST'),
      volunteer.getByRole('button',{name:'Submit join request',exact:true}).click(),
    ]);
    expect(submitted.ok()).toBe(true);
    const application=await submitted.json() as {requestId:string;status:string;version:number};
    expect(application).toMatchObject({requestId:expect.any(String),status:'pending',version:1});
    const entry=volunteer.getByRole('region',{name:'My group requests'})
      .getByRole('article',{name:'Synthetic open adult group request',exact:true});
    await expect(entry.getByText('Synthetic open adult group · Request history: pending',{exact:true})).toBeVisible();
    await expect(entry.getByRole('button',{name:'Withdraw my request',exact:true})).toBeEnabled();
    await expect(entry.getByRole('button',{name:'Review leaving Synthetic open adult group',exact:true})).toHaveCount(0);
    const ownRelease=operational+'/small-groups/self-roster-release/'+application.requestId;
    expect(await requestJson(volunteer,tenant,ownRelease)).toMatchObject({status:404});
    await page.goto(app+'/church-small-groups');
    await page.evaluate(selected=>localStorage.setItem('activeTenantId',selected),tenant);
    await page.getByRole('button',{name:'Load my groups',exact:true}).click();
    await page.getByRole('button',{name:'Synthetic open adult group',exact:true}).click();
    await page.getByText('Review adult group join requests',{exact:true}).click();
    await page.getByRole('button',{name:'Load pending requests',exact:true}).click();
    await page.getByRole('button',{name:'Review approval',exact:true}).click();
    await page.getByRole('button',{name:'Confirm approve',exact:true}).click();
    await expect(page.getByRole('status').filter({hasText:/^Request approved\.$/})).toHaveText('Request approved.');
    await volunteer.getByRole('button',{name:'Load groups accepting requests',exact:true}).click();
    await expect(entry.getByText('Synthetic open adult group · Request history: approved',{exact:true})).toBeVisible();
    await expect(entry.getByRole('button',{name:'Withdraw my request',exact:true})).toHaveCount(0);
    await expect(entry.getByRole('button',{name:'Review leaving Synthetic open adult group',exact:true})).toBeEnabled();
    const ownHistory=await requestJson(volunteer,tenant,joins);
    expect(ownHistory).toMatchObject({status:200,body:{requests:[{
      id:application.requestId,groupId:openGroup.id,status:'approved',version:application.version+1,
    }]}});
    const currentMembership=await requestJson(volunteer,tenant,ownRelease);
    expect(currentMembership).toMatchObject({status:200,body:{basis:{
      groupId:openGroup.id,memberId:expect.any(String),memberVersion:expect.any(Number),
      approvedRequestId:application.requestId,approvedRequestVersion:application.version+1,
    }}});
    expect(await requestJson(volunteer,tenant,operational)).toMatchObject({status:403});

    await page.goto(app+'/app/apps/'+slug);
    await page.getByRole('button',{name:/^Volunteer roster/}).click();
    await page.getByText('Newcomer internal intake',{exact:true}).click();
    const intake=page.getByRole('form',{name:'Record newcomer intake',exact:true});
    const account=page.getByRole('form',{name:'Verify internal follow-up owner',exact:true});
    await expect(intake.getByRole('button',{name:'Record private intake'})).toBeDisabled();
    await account.getByLabel('Known staff account email').fill(memberEmail);
    const [lookup]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===operational+'/newcomer-followups/owner-lookup'&&
      r.request().method()==='POST'),account.getByRole('button',{name:'Check staff account'}).click()]);
    expect(lookup.status()).toBe(200);
    expect(lookup.headers()['cache-control']).toContain('no-store');
    expect(await lookup.json()).toEqual({id:member.id,name:'Synthetic Volunteer'});
    await expect(intake.getByRole('status')).toContainText('Assign to Synthetic Volunteer');
    await intake.getByLabel('Opaque intake reference').fill('VC-N4BX2D');
    await intake.getByLabel('Optional first-name alias').fill('Synthetic alias to hide');
    await intake.getByLabel('Intake date').fill(date);
    await intake.getByLabel('Internal review due date').fill(date);
    const [createdIntake]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===operational&&r.request().method()==='POST'),
      intake.getByRole('button',{name:'Record private intake'}).click()]);
    expect(createdIntake.status()).toBe(201);
    expect(createdIntake.request().postDataJSON()).toMatchObject({data:{ownerUserId:member.id,reference:'VC-N4BX2D'}});
    expect(createdIntake.request().postData()).not.toContain(memberEmail);
    const newcomer=await createdIntake.json() as {id:string;version:number};
    const optOut=await requestJson(page,tenant,operational+'/'+newcomer.id,'PATCH',
      {status:'assigned',expectedVersion:newcomer.version,data:{contact:'opted-out'}});
    expect(optOut.status,JSON.stringify(optOut.body)).toBe(200);
    await volunteer.goto(app+'/church-newcomer-followups');
    // Match the scheduled fixture's UTC date in the browser without changing server time or auth expiry.
    await volunteer.clock.setFixedTime(new Date(date+'T00:01:00Z'));
    await volunteer.getByRole('button',{name:'Load my newcomer tasks',exact:true}).click();
    const followups=volunteer.getByLabel('Show follow-ups',{exact:true});
    const followup=volunteer.getByRole('article',{name:'VC-N4BX2D',exact:true});
    await expect(followup).toBeVisible();
    const filterRequests:string[]=[];
    const recordFilterRequest=(req:import('@playwright/test').Request)=>{
      if(new URL(req.url()).pathname.startsWith(operational+'/newcomer-followups'))filterRequests.push(req.method());
    };
    volunteer.on('request',recordFilterRequest);
    await followups.selectOption('overdue');
    await expect(followup).toHaveCount(0);
    await followups.selectOption('today');
    await expect(followup).toBeVisible();
    expect(filterRequests).toEqual([]);
    volunteer.off('request',recordFilterRequest);
    await volunteer.clock.setFixedTime(new Date());
    await expect(volunteer.getByText('Explicit opt-out: do not contact.',{exact:true})).toBeVisible();
    await expect(volunteer.getByText('Synthetic alias to hide',{exact:true})).toHaveCount(0);
    await volunteer.getByRole('button',{name:'Review task acknowledgement',exact:true}).click();
    await volunteer.getByRole('button',{name:'Confirm acknowledge',exact:true}).click();
    await expect(volunteer.getByRole('status')).toContainText('Internal task acknowledged.');
    await volunteer.getByRole('button',{name:'Review internal task completion',exact:true}).click();
    await volunteer.getByRole('button',{name:'Confirm complete',exact:true}).click();
    await expect(volunteer.getByRole('status')).toContainText('Internal task completed.');
    await expect(followup).toHaveCount(0);
    await followups.selectOption('all');
    await expect(followup).toContainText('Explicit opt-out: do not contact.');
    expect(await requestJson(volunteer,tenant,operational)).toMatchObject({status:403});

    const campus=await record('church_campus','Synthetic eastern campus',{code:'EAST-EXACT',timeZone:'America/New_York'});
    const room=async(title:string,code:string)=>record('church_resource',title,{code,category:'room',
      location:'Exact fixture campus',campusId:campus.id,campusTimeZone:'America/New_York'});
    const sourceRoom=await room('Original synthetic room','SRC-1');
    const availableRoom=await room('Available same-campus room','CLEAR-1');
    const originalBooking=await record('resource_reservation','Exact outage booking',{
      resourceId:sourceRoom.id,date,setupStart:'09:00',useStart:'09:15',useEnd:'10:00',resetEnd:'10:30',
    });
    const approved=await requestJson(page,tenant,operational+'/'+originalBooking.id,'PATCH',{
      status:'approved',expectedVersion:originalBooking.version,
    });
    expect(approved.status,JSON.stringify(approved.body)).toBe(200);
    const outage=await record('church_resource_outage','Exact synthetic outage',{
      resourceId:sourceRoom.id,startDate:date,startTime:'10:15',endDate:date,endTime:'12:00',reason:'maintenance',
    });
    const query=new URLSearchParams({reservationId:originalBooking.id,reservationVersion:String(approved.body.version),
      outageId:outage.id,outageVersion:String(outage.version)});
    await page.setViewportSize({width:390,height:844});
    await page.goto(app+'/app/apps/'+slug);
    await page.getByRole('button',{name:'Rooms and equipment',exact:true}).click();
    const schedule=page.getByRole('region',{name:'Resource schedule',exact:true});
    await schedule.getByLabel('Reservation date',{exact:true}).fill(date);
    await schedule.getByText('Review same-campus alternatives',{exact:true}).click();
    const [altRead]=await Promise.all([page.waitForResponse(res=>new URL(res.url()).pathname===operational+'/resource-alternatives'),
      schedule.getByRole('button',{name:'Check alternatives now',exact:true}).click()]);
    expect(altRead.status()).toBe(200);
    expect(altRead.request().method()).toBe('GET');
    expect(altRead.headers()['cache-control']).toContain('no-store');
    expect(await altRead.json()).toMatchObject({reservationId:originalBooking.id,reservationVersion:approved.body.version,
      outageId:outage.id,alternatives:[{id:availableRoom.id,status:'clear'}]});
    await expect(schedule.getByRole('list',{name:'Alternative resources',exact:true})).toContainText('Available same-campus room');
    await expect(schedule.getByText('Approved booking intersects an outage. It stays approved until a manager explicitly changes it.',{exact:true})).toBeVisible();
    expect(await requestJson(volunteer,tenant,operational+'/resource-alternatives?'+query)).toMatchObject({status:403});

    const after=(days:number)=>new Date(Date.parse(date+'T00:00:00Z')+days*86_400_000).toISOString().slice(0,10);
    const nextDay=after(1);
    const series=await record('church_service_series','Exact coverage series',{campusId:campus.id});
    await record('church_series_version','Exact coverage edition',{seriesId:series.id,effectiveFrom:date,
      weeklyDay:String(new Date(date+'T00:00:00Z').getUTCDay()),time:'23:30',durationMinutes:'90',
      location:'Synthetic campus room',serviceName:'Exact overnight coverage'});
    async function campusSchedule(path:string,fields:Record<string,unknown>){
      const response=await requestJson(page,tenant,operational+'/campus-schedule'+path,'POST',fields);
      expect(response.status,JSON.stringify(response.body)).toBe(200);return response.body;
    }
    const schedulePreview=await campusSchedule('/preview',{seriesId:series.id,date});
    const {serviceId:exactOvernight}=await campusSchedule('/materialize',{seriesId:series.id,date,digest:schedulePreview.review.digest});
    const uncovered=await record('coverage','Open camera role',{serviceId:exactOvernight,assignment:'',volunteerId:'',handoff:''});
    const exactCode='OVERNIGHT-AV';
    const qualified=await record('volunteer','Synthetic overnight technician',{team:'Production',roleNotes:'Private roster review reference'});
    const proof=async(through:string,proofRef:string)=>record('volunteer_qualification','Synthetic exact proof',{
      volunteerId:qualified.id,code:exactCode,from:after(-1),through,proofRef,adultAttestation:'verified',
    });
    const exactExpiring=await proof(date,'QF-EXPIRESDAYONE');
    const bridgeProof=await proof(nextDay,'QF-BRIDGEDAYTWO');
    const pendingSlot=await record('coverage','Overnight audio operator',{serviceId:exactOvernight,assignment:'',volunteerId:'',
      handoff:'Never display this handoff in coverage results',qualificationCode:exactCode});
    const assignedOvernight=await requestJson(page,tenant,operational+'/'+pendingSlot.id,'PATCH',{
      status:'assigned',expectedVersion:pendingSlot.version,data:{volunteerId:qualified.id,assignment:'Synthetic overnight technician'},
    });
    expect(assignedOvernight.status,JSON.stringify(assignedOvernight.body)).toBe(200);
    const revokedProof=await requestJson(page,tenant,operational+'/'+bridgeProof.id,'PATCH',{
      status:'revoked',expectedVersion:bridgeProof.version,
    });
    expect(revokedProof.status,JSON.stringify(revokedProof.body)).toBe(200);
    await page.goto(app+'/app/apps/'+slug);
    await page.getByRole('button',{name:date+' · 23:30 · Exact overnight coverage',exact:true}).click();
    const coverageDesk=page.getByRole('region',{name:'Coverage and handoff',exact:true});
    await coverageDesk.getByText('Manager coverage and qualification review',{exact:true}).click();
    const [coverageRead]=await Promise.all([page.waitForResponse(res=>new URL(res.url()).pathname===operational+'/coverage-review'),
      coverageDesk.getByRole('button',{name:'Check coverage now',exact:true}).click()]);
    expect(coverageRead.status()).toBe(200);
    expect(coverageRead.request().method()).toBe('GET');
    expect(coverageRead.headers()['cache-control']).toContain('no-store');
    const payload=await coverageRead.json();
    expect(payload).toMatchObject({serviceId:exactOvernight,from:date,through:nextDay,timeZone:'America/New_York'});
    expect(payload.attention).toEqual(expect.arrayContaining([
      expect.objectContaining({id:uncovered.id,flags:['open']}),
      expect.objectContaining({id:pendingSlot.id,verifiedThrough:date,flags:['awaiting-confirmation','proof-expires-before-end']}),
    ]));
    expect(payload.attention).toHaveLength(2);
    expect(JSON.stringify(payload)).not.toMatch(/QF-|Never display|Private roster/);
    const coverageResult=coverageDesk.getByRole('region',{name:'Exact service coverage results',exact:true});
    await expect(coverageResult.getByText('Open camera role',{exact:true})).toBeVisible();
    await expect(coverageResult.getByText(/Proof expires before the final occupied day/)).toBeVisible();
    await expect.poll(()=>coverageResult.evaluate(node=>node.scrollWidth-node.clientWidth)).toBeLessThanOrEqual(1);
    const deniedCoverage=await requestJson(volunteer,tenant,operational+'/coverage-review?'+new URLSearchParams({
      serviceId:exactOvernight,serviceVersion:String(payload.serviceVersion),
    }));
    expect(deniedCoverage).toMatchObject({status:403});

    const managerView=await requestJson(page,tenant,operational);
    expect(managerView.status,JSON.stringify(managerView.body)).toBe(200);
    expect(managerView.body.records).toEqual(expect.arrayContaining([
      expect.objectContaining({id:ownSlot.id,status:'confirmed'}),
      expect.objectContaining({id:pendingSlot.id,status:'assigned',version:assignedOvernight.body.version}),
      expect.objectContaining({id:exactExpiring.id,status:'verified',version:exactExpiring.version}),
      expect.objectContaining({id:originalBooking.id,status:'approved',version:approved.body.version,data:expect.objectContaining({resourceId:sourceRoom.id})}),
      expect.objectContaining({kind:'coverage_receipt',data:expect.objectContaining({coverageId:ownSlot.id,source:'volunteer-self-accept'})}),
    ]));
  } finally {
    await volunteerContext.close();
    try {if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[moduleId]);}
    finally {await pg.end();}
  }
});
