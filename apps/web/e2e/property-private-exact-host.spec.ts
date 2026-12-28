import { expect, test, type Page } from '@playwright/test';
import { signInToExactAppRoot } from './exact-host-sso';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { assertLocalBrowserTestEnvironment } from '../../../scripts/parity/lib/database.mjs';
async function revealPropertyTools(page:Page){
 const nav=page.getByRole('navigation',{name:'Property workspaces',exact:true});
 await expect(nav).toBeVisible();
 const more=nav.getByRole('button',{name:'More property tools',expanded:false});
 if(await more.isVisible())await more.click();
}


const slug='hoa-property-management';
const app='https://app.operatoros.net';
const privateRoute='/api/modules/'+slug+'/private-cases';
const operational='/api/modules/'+slug+'/industry-operations';

async function requestJson(page:Page,tenant:string,path:string,method='GET',body?:unknown) {
  return page.evaluate(async ({tenant,path,method,body})=>{
    const response=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
      headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
    return {status:response.status,body:await response.json(),cache:response.headers.get('cache-control')};
  },{tenant,path,method,body});
}

test('HOA exact-host resident uses private receipts without opening the general board',async({page,request,browser,context},testInfo)=>{
  test.setTimeout(70_000);
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const managerEmail='hoa-manager-'+randomUUID()+'@example.test';
  const residentEmail='hoa-resident-'+randomUUID()+'@example.test';
  const password='Hoa-Private-Disposable-842!';
  // The guarded loopback TLS proxy represents two different synthetic devices.
  const actorAddresses=['10.78.26.33','10.78.26.34'] as const;
  for(const [index,email] of [managerEmail,residentEmail].entries()){
    const res=await request.post(apiUrl+'/v1/auth/register',{headers:{
      host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https',
      'x-forwarded-for':actorAddresses[index],
    },data:{email,password,name:index?'Synthetic Resident':'Synthetic Manager'}});
    expect(res.status(),await res.text()).toBe(202);
  }
  const pg=new Client({connectionString:database.url});
  const residentContext=await browser.newContext({viewport:{width:390,height:844}});
  let cleanupFailure:AggregateError|undefined;
  let promoted=false;
  let moduleId:string|undefined;
  const permitted=new Set([rootUrl,app,'https://auth.operatoros.net']);
  try{
    for(const [index,c] of [context,residentContext].entries())await c.route('**/*',route=>{
      const browserRequest=route.request();
      if(!permitted.has(new URL(browserRequest.url()).origin))return route.abort();
      return route.continue({headers:{...browserRequest.headers(),'x-forwarded-for':actorAddresses[index]}});
    });
    await pg.connect();
    const {rows}=await pg.query<{id:string;current_tenant_id:string;email:string}>(
      'SELECT id,current_tenant_id,email FROM users WHERE email=ANY($1)',[[managerEmail,residentEmail]]);
    const manager=rows.find(row=>row.email===managerEmail)!;
    const resident=rows.find(row=>row.email===residentEmail)!;
    expect(manager.id).not.toEqual(resident.id);
    const tenant=manager.current_tenant_id;
    const found=await pg.query<{id:string;status:string}>(`SELECT id,status FROM modules
      WHERE slug=$1 AND base_url='/app/apps/hoa-property-management' AND archived_at IS NULL`,[slug]);
    expect(found.rows).toHaveLength(1);
    moduleId=found.rows[0].id;
    if(found.rows[0].status==='coming_soon'){
      const promotion=await pg.query("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon'",[moduleId]);
      promoted=promotion.rowCount===1;
    }
    await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES ($1,$2,'enabled','admin',true)",[tenant,moduleId]);
    await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES ($1,$2,'member')",[tenant,resident.id]);
    await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id=$2',[tenant,resident.id]);

    await page.setViewportSize({width:390,height:844});
    await signInToExactAppRoot(page,rootUrl,managerEmail,password);
    const unit=await requestJson(page,tenant,operational,'POST',{
      kind:'unit',status:'active',title:'Synthetic unit',data:{propertyName:'Synthetic Pines',unitCode:'TEST-1'},
    });
    expect(unit.status,JSON.stringify(unit.body)).toBe(201);
    const grant=await requestJson(page,tenant,privateRoute+'/residency/'+unit.body.id+'/'+resident.id,'PUT',{active:true});
    expect(grant.status,JSON.stringify(grant.body)).toBe(200);

    const unitClock='/api/modules/'+slug+'/managed-unit-time-zones';
    const clockEnabled=process.env.OPERATOROS_HOA_MANAGED_UNIT_TIME_ZONES_ENABLED==='1';
    if(clockEnabled){
      await page.goto(app+'/app/apps/'+slug);
      await revealPropertyTools(page);
      await page.getByRole('button',{name:'Primary ownership',exact:true}).click();
      const ownership=page.getByRole('region',{name:'Private property ownership desk'});
      await ownership.getByRole('combobox',{name:'Property unit',exact:true}).selectOption(unit.body.id);
      await ownership.getByRole('button',{name:'Scheduling time zone for this unit',exact:true}).click();
      const zone=ownership.getByRole('region',{name:'Managed unit scheduling time zone',exact:true});
      await expect(zone.getByText('No scheduling time zone declared.',{exact:true})).toBeVisible();
      await zone.getByLabel('Property IANA time zone', {exact:true}).fill('America/New_York');
      await zone.getByRole('checkbox',{name:'I confirmed this exact unit uses this time zone.'}).check();
      await zone.getByRole('button',{name:'Record time zone declaration',exact:true}).click();
      await expect(zone.getByText('Current zone: America/New_York (version 1)',{exact:true})).toBeVisible();
      const snapshot=await requestJson(page,tenant,unitClock+'/'+unit.body.id);
      expect(snapshot).toMatchObject({status:200,cache:'no-store',body:{current:{zone:'America/New_York',version:1}}});
      expect(JSON.stringify(snapshot.body)).not.toMatch(/address|vendor|booking|actor_key/);
    }else{
      expect((await requestJson(page,tenant,unitClock+'/access')).status).toBe(404);
    }
    const residentPage=await residentContext.newPage();
    await signInToExactAppRoot(residentPage,rootUrl,residentEmail,password);
    await residentPage.goto(app+'/app/apps/'+slug);
    await expect(residentPage.getByRole('heading',{name:'Private concerns'})).toBeVisible();
    await expect(residentPage.getByText('Earlier v2 records')).toHaveCount(0);
    await expect(residentPage.getByRole('button',{name:'Property operations'})).toHaveCount(0);
    await residentPage.getByRole('combobox',{name:'Unit'}).selectOption(unit.body.id);
    await residentPage.getByLabel('Concern',{exact:true}).fill('A fictional report for the private case integration test.');
    await residentPage.getByRole('button',{name:'Send private report'}).click();
    await expect(residentPage.getByText(/Private report received/)).toBeVisible();
    await residentPage.reload();
    await expect(residentPage.getByRole('region',{name:'Your report receipts'}).locator('li')).toHaveCount(1);
    const note='Fictional update: the first check is complete.';
    await residentPage.getByRole('button',{name:'View follow-ups'}).click();
    await residentPage.getByLabel('Follow-up note').fill(note);
    await residentPage.getByRole('button',{name:'Send follow-up'}).click();
    await expect(residentPage.getByText('Follow-up received.')).toBeVisible();
    await residentPage.reload();
    await residentPage.getByRole('button',{name:'View follow-ups'}).click();
    await expect(residentPage.getByText(note,{exact:true})).toHaveCount(1);
    const closeRequest=residentPage.getByRole('form',{name:'Request reviewer closure'});
    await closeRequest.getByRole('button',{name:'Check current report for closure request'}).click();
    await closeRequest.getByLabel('Reason for requesting closure').selectOption('no_longer_needed');
    await closeRequest.getByRole('checkbox',{name:/I am requesting reviewer closure/}).check();
    await closeRequest.getByRole('button',{name:'Request reviewer closure',exact:true}).click();
    await expect(residentPage.getByText('Closure request recorded privately. Only the assigned reviewer can decide whether to close the report.')).toBeVisible();
    await expect(residentPage.getByText('Resident requests reviewer closure: I no longer need action on this report. Please review before closing; this is not repair acceptance or a waiver.',{exact:true})).toHaveCount(1);
    await expect(residentPage.getByRole('region',{name:'Your report receipts'}).locator('li').first().locator('strong').first()).toHaveText('Received');
    await residentPage.reload();await residentPage.getByRole('button',{name:'View follow-ups'}).click();
    await expect(closeRequest.getByText('A closure request is already recorded in this thread. If circumstances change, add a follow-up.')).toBeVisible();

    // Current authorized daily queue routes directly to native work, not cached counters.
    await expect(residentPage.getByRole('button',{name:'Daily property work',exact:true})).toHaveCount(0);
    const order=await requestJson(page,tenant,operational,'POST',{kind:'maintenance',status:'reported',title:'Daily desk synthetic repair',data:{unitId:unit.body.id,category:'plumbing',priority:'standard',description:'Synthetic valve review',dueDate:'2027-01-02',assignee:null,scheduledDate:null,resolution:null,reviewNote:null}});
    expect(order.status,JSON.stringify(order.body)).toBe(201);
    await page.goto(app+'/app/apps/'+slug);
    await page.getByRole('button',{name:'Daily property work',exact:true}).click();
    const daily=page.getByRole('region',{name:'Daily property work desk'});
    await expect(daily.getByRole('article').filter({hasText:'New private reports'})).toContainText('1 in current queue');
    await expect(daily.getByRole('article').filter({hasText:'Maintenance assignments'})).toContainText('1 in current queue');
    await expect(daily.getByRole('article').filter({hasText:'Maintenance completion review'})).toContainText('0 in current queue');
    await expect(daily.getByText('A fictional report for the private case integration test.')).toHaveCount(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    await daily.getByRole('button',{name:'Assign reported maintenance',exact:true}).click();
    await expect(page.getByRole('combobox',{name:'Queue view',exact:true})).toHaveValue('reported');
    await page.getByRole('button',{name:/Open work order.*Daily desk synthetic repair/}).click();
    await page.getByLabel('Responsible staff member or vendor').fill('Synthetic technician');
    await page.getByRole('button',{name:'Assign work order',exact:true}).click();
    await expect(page.getByRole('region',{name:'Maintenance due queue'}).getByText('No open work orders match these filters.')).toBeVisible();
    await page.getByRole('button',{name:'Daily property work',exact:true}).click();
    await expect(daily.getByRole('article').filter({hasText:'Maintenance assignments'})).toContainText('0 in current queue');
    await expect(daily.getByRole('article').filter({hasText:'Maintenance scheduling'})).toContainText('1 in current queue');
    await daily.getByRole('button',{name:'Open unassigned case routing',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Route private cases',exact:true})).toBeVisible();
    const denied=await requestJson(residentPage,tenant,operational);
    expect(denied).toMatchObject({status:403,body:{code:'HOA_PORTAL_ONLY'}});
    if(clockEnabled){
      expect((await requestJson(residentPage,tenant,unitClock+'/access')).status).toBe(403);
      expect((await requestJson(residentPage,tenant,unitClock+'/'+unit.body.id)).status).toBe(403);
      await expect(residentPage.getByText('Managed unit scheduling time zone',{exact:true})).toHaveCount(0);
    }
    expect(await residentPage.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  } finally {
    const [databaseCleanup,browserCleanup]=await Promise.allSettled([
      (async()=>{
        try {if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[moduleId]);}
        finally {await pg.end();}
      })(),
      residentContext.close(),
    ]);
    const failures=[databaseCleanup,browserCleanup].filter(result=>result.status==='rejected');
    if(failures.length){
      if(databaseCleanup.status==='rejected')testInfo.annotations.push({type:'cleanup',description:'Disposable HOA database cleanup failed.'});
      if(browserCleanup.status==='rejected')testInfo.annotations.push({type:'cleanup',description:'Synthetic HOA resident browser cleanup failed.'});
      if(testInfo.status!=='timedOut')cleanupFailure=new AggregateError(failures.map(result=>result.reason),'HOA fixture cleanup failed');
    }
  }
  // If the test body threw, its original error has already propagated through cleanup.
  if(cleanupFailure)throw cleanupFailure;
});
