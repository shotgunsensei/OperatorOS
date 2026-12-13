import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { churchCivilInstants } from '@operatoros/sdk/church-campus-civil';
import { assertLocalBrowserTestEnvironment } from '../../../scripts/parity/lib/database.mjs';

type FixtureClient={
  connect():Promise<void>; end():Promise<void>;
  query<Row=unknown>(statement:string,values?:unknown[]):Promise<{rows:Row[];rowCount:number|null}>;
};
const {Client}=createRequire(import.meta.url)('pg') as {Client:new(options:{connectionString:string})=>FixtureClient};
const slug='church-ops';
const app='https://app.operatoros.net';
const operational='/api/modules/'+slug+'/industry-operations';
const privateRoute=operational+'/volunteer-self';

async function login(page:Page,root:string,email:string,password:string) {
  await page.goto(root+'/app');
  await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(password);
  await page.getByTestId('button-login').click();
  await expect(page).toHaveURL(/^https:\/\/app\.operatoros\.net\//);
  await expect.poll(async()=>(await page.context().cookies(app)).some(cookie=>cookie.name==='operatoros_session')).toBe(true);
  await expect.poll(()=>new URL(page.url()).searchParams.has('code')).toBe(false);
}

async function requestJson(page:Page,tenant:string,path:string,method='GET',body?:unknown) {
  return page.evaluate(async ({tenant,path,method,body})=>{
    const response=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
      headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
    return {status:response.status,body:await response.json(),cache:response.headers.get('cache-control')};
  },{tenant,path,method,body});
}

test('Compiled phone linked volunteer downloads only their exact accepted dated service as a private local ICS',async({page,request,browser,context})=>{
  test.setTimeout(100_000);
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const managerEmail='calendar-manager-'+randomUUID()+'@example.test';
  const memberEmail='calendar-volunteer-'+randomUUID()+'@example.test';
  const password='Church-Private-Disposable-519!';
  for(const [index,email] of [managerEmail,memberEmail].entries()){
    const res=await request.post(apiUrl+'/v1/auth/register',{headers:{
      host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https',
      'x-forwarded-for':'10.78.31.'+(33+index),
    },data:{email,password,name:index?'Synthetic Volunteer':'Synthetic Manager'}});
    expect(res.status(),await res.text()).toBe(202);
  }
  const pg=new Client({connectionString:database.url});
  const volunteerContext=await browser.newContext({viewport:{width:390,height:844},acceptDownloads:true});
  await pg.connect();
  let promoted=false;
  let moduleId:string|undefined;
  const permitted=new Set([rootUrl,app,'https://auth.operatoros.net']);
  try{
    // The test proxy maps these exact hosts to loopback. Never use public endpoints.
    for(const [index,c] of [context,volunteerContext].entries())await c.route('**/*',route=>{
      if(!permitted.has(new URL(route.request().url()).origin))return route.abort();
      return route.continue({headers:{...route.request().headers(),'x-forwarded-for':'10.78.31.'+(33+index)}});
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

    await login(page,rootUrl,managerEmail,password);
    async function record(kind:string,title:string,data:Record<string,unknown>){
      const response=await requestJson(page,tenant,operational,'POST',{kind,title,data});
      expect(response.status,JSON.stringify(response.body)).toBe(201);
      return response.body as {id:string;version:number};
    }
    const sunday=new Date(Date.now()+14*86_400_000);
    sunday.setUTCDate(sunday.getUTCDate()+((7-sunday.getUTCDay())%7));
    const date=sunday.toISOString().slice(0,10);
    const campus=await record('church_campus','Synthetic calendar campus',{code:'CAL',timeZone:'America/New_York'});
    const series=await record('church_service_series','Synthetic calendar series',{campusId:campus.id});
    await record('church_series_version','Synthetic calendar version',{seriesId:series.id,effectiveFrom:date,
      weeklyDay:'0',time:'09:00',durationMinutes:'75',location:'Fixture Hall',serviceName:'Synthetic service'});
    const preview=await requestJson(page,tenant,operational+'/campus-schedule/preview','POST',{seriesId:series.id,date});
    expect(preview.status,JSON.stringify(preview.body)).toBe(200);
    const materialized=await requestJson(page,tenant,operational+'/campus-schedule/materialize','POST',
      {seriesId:series.id,date,digest:preview.body.review.digest});
    expect(materialized.status,JSON.stringify(materialized.body)).toBe(200);
    const service={id:materialized.body.serviceId as string,version:1};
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
    const foreignSlot=await assign('Unrelated usher role','Fixture usher',other.id);
    const link=await requestJson(page,tenant,privateRoute+'/link','POST',{action:'link',userId:member.id,volunteerId:own.id});
    expect(link).toMatchObject({status:200,body:{linked:true}});

    const volunteer=await volunteerContext.newPage();
    await login(volunteer,rootUrl,memberEmail,password);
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
    await expect(volunteer.getByRole('button',{name:'Download service calendar file',exact:true})).toHaveCount(0);
    expect(await requestJson(volunteer,tenant,privateRoute+'/calendar/'+foreignSlot.id)).toMatchObject({status:404});
    expect(await requestJson(volunteer,tenant,privateRoute+'/calendar/'+ownSlot.id)).toMatchObject({status:404});
    await volunteer.getByRole('button',{name:'Review acceptance',exact:true}).click();
    await volunteer.getByRole('button',{name:'Confirm acceptance',exact:true}).click();
    await expect(volunteer.getByRole('status')).toContainText(/Assignment accepted\. Receipt: [\da-f-]{36}/);
    await volunteer.reload();
    await volunteer.getByRole('button',{name:'Load my assignments',exact:true}).click();
    await expect(volunteer.getByText(date+' at 09:00 · Fixture Hall · Confirmed',{exact:true})).toBeVisible();
    await expect(volunteer.getByRole('button',{name:'Review acceptance',exact:true})).toHaveCount(0);
    expect(await volunteer.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    const [file]=await Promise.all([
      volunteer.waitForEvent('download'),
      volunteer.getByRole('button',{name:'Download service calendar file',exact:true}).click(),
    ]);
    expect(file.suggestedFilename()).toBe('church-volunteer-service.ics');
    const stream=await file.createReadStream();
    expect(stream).not.toBeNull();
    const chunks:Buffer[]=[];
    for await(const chunk of stream!)chunks.push(Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk));
    const attached=Buffer.concat(chunks).toString('utf8');
    const start=churchCivilInstants(date,'09:00','America/New_York')[0];
    const stamp=(epoch:number)=>new Date(epoch).toISOString().slice(0,19).replace(/[-:]/g,'')+'Z';
    expect(attached).toContain('DTSTART:'+stamp(start)+'\r\n');
    expect(attached).toContain('DTEND:'+stamp(start+75*60_000)+'\r\n');
    expect(attached).toMatch(/UID:[a-f0-9]{40}@operatoros\.invalid/);
    expect(attached).not.toMatch(/Fixture Hall|Synthetic service|Fixture AV volunteer|Unrelated usher role|LOCATION|ATTENDEE|DESCRIPTION|URL/);
    expect(attached).not.toContain(ownSlot.id);
    await expect(volunteer.getByRole('status')).toContainText('It is a local copy and will not update automatically.');
  } finally {
    await volunteerContext.close();
    try {if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[moduleId]);}
    finally {await pg.end();}
  }
});
