import {expect,test,type Page} from '@playwright/test';
import {signInToExactAppRoot} from './exact-host-sso';
import {randomInt,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';
const {Client}=createRequire(import.meta.url)('pg') as {Client:new(options:{connectionString:string})=>{
  connect():Promise<void>;end():Promise<void>;
  query<T=unknown>(sql:string,parameters:unknown[]):Promise<{rows:T[];rowCount:number|null}>;
}};

const slug='pet-service-manager';
const app='https://app.operatoros.net';
const auth='https://auth.operatoros.net';
const workspace='/app/apps/'+slug;
const operations='/api/modules/'+slug+'/industry-operations';
const rawPort=process.env.E2E_PROXY_PORT??'443';
const proxyPort=/^\d{1,5}$/.test(rawPort)?Number(rawPort):0;
if(proxyPort<1||proxyPort>65535)throw new Error('Invalid isolated exact-host TLS proxy port');

// Canonical hostnames resolve only to the guarded local proxy; no production traffic.
test.use({ignoreHTTPSErrors:true,serviceWorkers:'block',acceptDownloads:true,viewport:{width:390,height:844},launchOptions:{
  executablePath:process.env.OPOS_TEST_CHROMIUM||undefined,
  args:['--no-proxy-server','--disable-background-networking','--ignore-certificate-errors',
    '--host-resolver-rules=MAP operatoros.net 127.0.0.1:'+proxyPort+', MAP *.operatoros.net 127.0.0.1:'+proxyPort+', EXCLUDE localhost'],
}});

async function json<T>(page:Page,tenant:string,path:string,method:'GET'|'POST'='GET',body?:object) {
  const result=await page.evaluate(async({tenant,path,method,body})=>{
    const response=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
      headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
    return {status:response.status,text:await response.text(),cache:response.headers.get('cache-control')};
  },{tenant,path,method,body});
  expect(result.status,result.text).toBe(method==='POST'?201:200);
  return {data:JSON.parse(result.text) as T,cache:result.cache};
}
test('Pet exact-host manager issues one dated successor without rolling over credits',async({page,context,request})=>{
  test.setTimeout(90_000);
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const allowed=new Set([rootUrl,app,auth]);
  // Only network containment: allowed requests and responses are not mocked.
  await context.route('**/*',route=>allowed.has(new URL(route.request().url()).origin)?route.continue():route.abort());
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  const suffix=randomUUID().slice(0,12);
  const email='pet-renewal-'+suffix+'@example.test';
  const password='Disposable-Permit-Readiness-94!';
  const register=await request.post(apiUrl+'/v1/auth/register',{maxRedirects:0,headers:{host:'auth.operatoros.net',
    'x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':'10.88.35.'+randomInt(10,230)},
    data:{email,password,name:'Synthetic Permit Manager'}});
  expect(register.status(),await register.text()).toBe(202);
  const pg=new Client({connectionString:database.url});
  await pg.connect();
  let promoted:string|undefined;
  try {
    const identity=await pg.query<{id:string;tenant_id:string}>('SELECT id,current_tenant_id AS tenant_id FROM users WHERE email=$1',[email]);
    expect(identity.rows).toHaveLength(1);
    const manager=identity.rows[0],tenant=manager.tenant_id;
    const module=await pg.query<{id:string;status:string}>(`SELECT id,status FROM modules
      WHERE slug=$1 AND base_url=$2 AND archived_at IS NULL AND entitlement_webhook_url IS NULL`,[slug,workspace]);
    expect(module.rows).toHaveLength(1);
    const moduleId=module.rows[0].id;
    if(module.rows[0].status==='coming_soon'){
      const updated=await pg.query<{id:string}>("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon' RETURNING id",[moduleId]);
      promoted=updated.rows[0]?.id;
      expect(promoted).toBe(moduleId);
    }else expect(['beta','live','active']).toContain(module.rows[0].status);
    await pg.query(`INSERT INTO tenant_modules (tenant_id,module_id,status,source,allow_all_members)
      VALUES ($1,$2,'enabled','admin',false) ON CONFLICT (tenant_id,module_id) DO UPDATE SET status='enabled',source='admin',allow_all_members=false`,
      [tenant,moduleId]);
    const access=await pg.query("INSERT INTO tenant_user_module_access (tenant_id,user_id,module_id,access_level) VALUES ($1,$2,$3,'manager')",
      [tenant,manager.id,moduleId]);
    expect(access.rowCount).toBe(1);

    await signInToExactAppRoot(page,rootUrl,email,password);

    const h=(await json<{id:string}>(page,tenant,operations,'POST',{kind:'household',title:'Synthetic renewal household',data:{handoff:''}})).data;
    const p=(await json<{id:string}>(page,tenant,operations,'POST',{kind:'pet_profile',title:'Synthetic Moss',
      data:{householdId:h.id,species:'Dog',handling:''}})).data;
    const now=Date.now();
    const date=(days:number)=>new Date(now+days*86400000).toISOString().slice(0,10);
    const original=(await json<{id:string,version:number}>(page,tenant,operations,'POST',{kind:'visit_package',title:'Original dated cycle',
      data:{petId:p.id,credits:3,noShowPolicy:'consume',serviceType:'training',validFrom:date(1),validThrough:date(29)}})).data;
    await page.goto(app+workspace);
    const wallet=page.getByRole('region',{name:'Pet visit packages'});
    const desk=wallet.getByLabel('Renew Original dated cycle');
    await desk.getByText('Review next package cycle',{exact:true}).click();
    const form=desk.getByRole('form',{name:'Draft renewal for Original dated cycle'});
    await form.getByLabel('Next package name').fill('Synthetic successor cycle');
    await form.getByLabel('New cycle credits').fill('2');
    await form.getByLabel('Next cycle starts').fill(date(30));
    await form.getByLabel('Next cycle ends').fill(date(60));
    await form.getByRole('button',{name:'Preview next cycle'}).click();
    const receipt=desk.getByRole('article',{name:'Synthetic successor cycle renewal'});
    await expect(receipt.getByText(/2 new credits/)).toBeVisible();
    await expect(receipt.getByText(/No-show credit: consumed/)).toBeVisible();
    type Row={id:string,kind:string,title:string,status:string,version:number,data:Record<string,unknown>};
    const current=async()=>(await json<{records:Row[]}>(page,tenant,operations)).data.records;
    expect((await current()).filter(r=>r.kind==='visit_package')).toHaveLength(1);
    await receipt.getByRole('button',{name:'Check exact successor receipt'}).click();
    await expect(receipt.getByRole('status')).toContainText('This exact draft had not issued a successor');
    page.once('dialog',d=>void d.accept());
    await receipt.getByRole('button',{name:'Approve and issue successor'}).click();
    await expect(wallet.locator('article > strong').filter({hasText:/^Synthetic successor cycle$/})).toBeVisible();
    await page.reload({waitUntil:'domcontentloaded'});
    await expect(wallet.locator('article > strong').filter({hasText:/^Synthetic successor cycle$/})).toBeVisible();
    await desk.getByText('Review next package cycle',{exact:true}).click();
    await receipt.getByRole('button',{name:'Check exact successor receipt'}).click();
    await expect(receipt.getByRole('status')).toContainText('Successor verified · 2 originally issued credits');
    const balanceResponse=page.waitForResponse(response=>{
      const url=new URL(response.url());
      return url.pathname===operations+'/renewal-receipt'&&url.searchParams.get('includeCurrent')==='1'&&response.request().method()==='GET';
    });
    await receipt.getByRole('button',{name:'Check successor credit balance'}).click();
    expect((await balanceResponse).status()).toBe(200);
    await expect(receipt.getByRole('status')).toContainText('2 originally issued · 2 unallocated · 0 reserved · 0 consumed');
    await expect(receipt.getByRole('status')).toContainText('Not a booking or payment approval.');
    await expect(receipt.getByRole('button',{name:'Approve and issue successor'})).toHaveCount(0);
    const retained=await current();
    expect(retained.find(r=>r.id===original.id)).toMatchObject({version:original.version,data:{credits:3,validThrough:date(29)}});
    const issued=retained.filter(r=>r.kind==='visit_package'&&r.title==='Synthetic successor cycle');
    expect(issued).toEqual([expect.objectContaining({data:{petId:p.id,credits:2,noShowPolicy:'consume',serviceType:'training',
      validFrom:date(30),validThrough:date(60)}})]);
    expect(retained.find(r=>r.kind==='package_renewal')).toMatchObject({status:'approved',data:{successorPackageId:issued[0].id}});
    const post=async(kind:string,title:string,data:Record<string,unknown>)=>(await json<Row>(page,tenant,operations,'POST',{kind,title,data})).data;
    const pine=await post('pet_profile','Synthetic Pine',{householdId:h.id,species:'Dog',handling:'Synthetic private handling'});
    const occurrence=await post('group_class','Synthetic exact readiness class',{classLabel:'Synthetic exact readiness class',
      date:date(6),startTime:'09:00',duration:45,capacity:3});
    const mossSeat=await post('class_enrollment','Moss reservation',{classId:occurrence.id,petId:p.id});
    const pineSeat=await post('class_enrollment','Pine reservation',{classId:occurrence.id,petId:pine.id});
    const visitDay=date(8);
    const targetVisit=await post('service_booking','Selected Pet eligibility visit',{petId:pine.id,date:visitDay,startTime:'10:00',
      duration:30,staff:'Synthetic targeted staff',location:'Synthetic selected location',instruction:'Never reveal selected notes in the desk',followUp:''});
    const decoyVisit=await post('service_booking','Same time Pet eligibility decoy',{petId:p.id,date:visitDay,startTime:'10:00',
      duration:30,staff:'Synthetic decoy staff',location:'Synthetic decoy location',instruction:'Never reveal decoy notes in the desk',followUp:''});
    await post('eligibility_review','Exact dated Pine review',{petId:pine.id,effectiveFrom:date(6),decision:'hold',
      validThrough:null,reviewNote:'Synthetic private review'});
    const safetyRequest=await post('staff_request_intake','Verified synthetic pre-visit request',{
      householdId:h.id,petId:pine.id,visitId:targetVisit.id,visitVersion:targetVisit.version,requestType:'previsit_safety_review',
      source:'in_person_verified',staffVerified:true,preferredDate:null,preferredWindow:null});
    await page.reload({waitUntil:'domcontentloaded'});
    const roster=page.getByRole('article',{name:'Synthetic exact readiness class',exact:true});
    await roster.getByRole('button',{name:'Show class roster',exact:true}).click();
    const readiness=roster.getByRole('region',{name:'Pre-class roster readiness',exact:true});
    const check=readiness.getByRole('button',{name:'Check reserved roster',exact:true});
    await expect(check).toBeEnabled();
    const [verified]=await Promise.all([
      page.waitForResponse(res=>new URL(res.url()).pathname===operations+'/class-readiness'),
      check.click(),
    ]);
    expect(verified.status()).toBe(200);
    expect(verified.request().method()).toBe('GET');
    expect(verified.headers()['cache-control']).toContain('no-store');
    expect(await verified.text()).not.toMatch(/Synthetic private|householdId|reviewNote|contact/);
    await expect(readiness.getByText('Synthetic Moss · Recorded checks passed',{exact:true})).toBeVisible();
    await expect(readiness.getByText('Synthetic Pine · Blocked by these checks',{exact:true})).toBeVisible();
    await expect(readiness.getByText('Dated service eligibility or required intake is not clear.',{exact:true})).toBeVisible();
    await readiness.getByText('Find pet or filter by reason',{exact:true}).click();
    const reason=readiness.getByLabel('Filter by readiness reason');
    await reason.selectOption('eligibility_not_clear');
    await expect(readiness.getByText('Showing 1 of 2 checked reservations.',{exact:true})).toBeVisible();
    await expect(readiness.getByRole('article',{name:'Synthetic Moss readiness',exact:true})).toHaveCount(0);
    const find=readiness.getByRole('searchbox',{name:'Find a pet in these checks'});
    await find.fill('moss');
    await expect(readiness.getByText('No reservations match this filter.',{exact:true})).toBeVisible();
    await expect(readiness.getByRole('button',{name:'Review blocked reservation'})).toHaveCount(0);
    await find.fill('Píne');
    await expect(readiness.getByRole('article',{name:'Synthetic Pine readiness',exact:true})).toBeVisible();
    await readiness.getByRole('button',{name:'Clear readiness filters'}).click();
    await expect(readiness.getByRole('article')).toHaveCount(2);
    expect((await current()).filter(row=>row.id===mossSeat.id||row.id===pineSeat.id)
      .map(({id,version,status})=>({id,version,status})).sort((x,y)=>x.id.localeCompare(y.id)))
      .toEqual([mossSeat,pineSeat].map(({id,version,status})=>({id,version,status})).sort((x,y)=>x.id.localeCompare(y.id)));
    const reviewBlocked=readiness.getByRole('button',{name:'Review blocked reservation',exact:true});
    await expect(reviewBlocked).toHaveCount(1);
    await reviewBlocked.click();
    const exactReservation=roster.getByRole('group',{name:'Synthetic Pine reservation',exact:true});
    await expect(exactReservation).toBeFocused();
    await expect(exactReservation.getByRole('status')).toContainText('Selected from the readiness check');
    const releaseSeat=exactReservation.getByRole('button',{name:'Release seat',exact:true});
    page.once('dialog',dialog=>void dialog.dismiss());
    await releaseSeat.click();
    expect((await current()).find(row=>row.id===pineSeat.id)).toMatchObject({status:'reserved',version:pineSeat.version});
    page.once('dialog',dialog=>void dialog.accept());
    const [release]=await Promise.all([page.waitForResponse(res=>
      new URL(res.url()).pathname===operations+'/'+pineSeat.id&&res.request().method()==='PATCH'),releaseSeat.click()]);
    expect(release.status(),await release.text()).toBe(200);
    expect(release.request().postDataJSON()).toMatchObject({status:'cancelled',expectedVersion:pineSeat.version});
    await expect(exactReservation.getByText('Synthetic Pine · Cancelled',{exact:true})).toBeVisible();
    const currentRoster=await current();
    expect(currentRoster.find(row=>row.id===pineSeat.id)).toMatchObject({status:'cancelled',version:pineSeat.version+1});
    expect(currentRoster.find(row=>row.id===mossSeat.id)).toMatchObject({status:'reserved',version:mossSeat.version,data:mossSeat.data});
    // Open the actual signed staff-request handoff; the navigation makes no request or booking changes.
    const safetyIntake=page.getByLabel('Staff-recorded Pet requests',{exact:true});
    await safetyIntake.getByText('Staff-recorded visit requests',{exact:true}).click();
    const safetyCard=safetyIntake.getByRole('article',{name:'Pre-visit safety review request',exact:true});
    await safetyCard.getByRole('button',{name:'Open eligibility for this request',exact:true}).click();
    expect((await current()).find(row=>row.id===safetyRequest.id)).toMatchObject({status:'pending',version:safetyRequest.version,data:safetyRequest.data});
    const eligibility=page.getByRole('region',{name:'Private service eligibility queue',exact:true});
    await expect(eligibility).toBeFocused();
    const [eligibilityRead]=await Promise.all([
      page.waitForResponse(res=>new URL(res.url()).pathname===operations+'/eligibility-desk'),
      eligibility.getByRole('button',{name:'Check selected appointment'}).click(),
    ]);
    expect(eligibilityRead.status()).toBe(200);
    expect(eligibilityRead.request().method()).toBe('GET');
    expect(Object.fromEntries(new URL(eligibilityRead.url()).searchParams)).toEqual({start:visitDay,days:'1'});
    expect(eligibilityRead.headers()['cache-control']).toContain('no-store');
    const evidence=await eligibilityRead.json() as {items:{visitId:string;visitVersion:number;proof:string}[]};
    const exactEvidence=evidence.items.find(row=>row.visitId===targetVisit.id);
    expect(exactEvidence).toMatchObject({visitId:targetVisit.id,visitVersion:targetVisit.version,proof:expect.stringMatching(/^[0-9a-f]{64}$/)});
    expect(evidence.items.some(row=>row.visitId===decoyVisit.id)).toBe(true);
    expect(await eligibilityRead.text()).not.toMatch(/Never reveal|Synthetic selected location|Synthetic decoy location/);
    const petReview=eligibility.getByRole('article',{name:'Synthetic Pine eligibility',exact:true});
    await expect(petReview).toBeVisible();
    await expect(eligibility.getByRole('article',{name:'Synthetic Moss eligibility',exact:true})).toHaveCount(0);
    await petReview.getByLabel('Manager disposition').selectOption('follow_up_required');
    await petReview.getByRole('button',{name:'Record review',exact:true}).click();
    await expect(petReview.getByText(/Review recorded · Follow-up required/)).toBeVisible();
    const reviewed=await current();
    expect(reviewed.filter(row=>row.kind==='eligibility_desk_receipt')).toEqual([expect.objectContaining({
      data:expect.objectContaining({visitId:targetVisit.id,visitVersion:targetVisit.version,proof:exactEvidence?.proof,disposition:'follow_up_required'}),
    })]);
    expect(reviewed.find(row=>row.id===targetVisit.id)).toMatchObject({status:targetVisit.status,version:targetVisit.version,data:targetVisit.data});
    expect(reviewed.find(row=>row.id===safetyRequest.id)).toMatchObject({status:'pending',version:safetyRequest.version,data:safetyRequest.data});
    expect(reviewed.find(row=>row.id===decoyVisit.id)).toMatchObject({status:decoyVisit.status,version:decoyVisit.version,data:decoyVisit.data});
    const packageAudit=wallet.getByRole('region',{name:'Package credit reconciliation',exact:true});
    await packageAudit.getByRole('combobox',{name:'Package to audit',exact:true}).selectOption(original.id);
    await packageAudit.getByLabel('Recorded from (UTC)',{exact:true}).fill(date(0));
    await packageAudit.getByLabel('Recorded through (UTC)',{exact:true}).fill(date(0));
    const review=packageAudit.getByRole('button',{name:'Review credit history',exact:true});
    const [history]=await Promise.all([page.waitForResponse(response=>new URL(response.url()).pathname===operations+'/package-reconciliation'),review.click()]);
    expect(history.status()).toBe(200);
    expect(history.request().method()).toBe('GET');
    expect(history.headers()['cache-control']).toContain('no-store');
    expect(await history.text()).not.toMatch(/householdId|petId|reviewNote|amountCents/);
    await expect(packageAudit.getByText(/Originally issued: 3 · Opening unallocated: 0 · Unallocated as recorded today: 3/)).toBeVisible();
    await packageAudit.getByLabel('Recorded through (UTC)',{exact:true}).fill(date(1));
    await review.click();
    await expect(packageAudit.getByText('Future records are unknown. Choose a period that ends today or earlier.',{exact:true})).toBeVisible();
    expect((await current()).find(row=>row.id===original.id)).toMatchObject({version:original.version,data:{credits:3}});
    await post('service_booking','Synthetic separate Pet visit on requested day',{petId:p.id,date:date(5),startTime:'13:00',
      duration:30,staff:'Separate legacy worker',location:'Unmanaged address',instruction:'Do not expose private schedule notes',followUp:''});
    const scheduled=await post('service_booking','Synthetic exact Pet visit',{petId:p.id,date:date(4),startTime:'09:00',
      duration:30,staff:'Private schedule staff',location:'Private address',instruction:'Private note',followUp:''});
    await page.reload({waitUntil:'domcontentloaded'});
    const intake=page.getByLabel('Staff-recorded Pet requests',{exact:true});
    await intake.getByText('Staff-recorded visit requests',{exact:true}).click();
    await intake.getByRole('button',{name:'Record staff intake',exact:true}).click();
    const intakeForm=intake.getByRole('form',{name:'Record a verified visit request',exact:true});
    await intakeForm.getByRole('combobox',{name:/Exact booked visit/}).selectOption(scheduled.id);
    await intakeForm.getByRole('combobox',{name:/^How staff verified the request/}).selectOption('in_person_verified');
    await intakeForm.getByLabel('Preferred date',{exact:true}).fill(date(5));
    await intakeForm.getByRole('combobox',{name:/^Preferred time window/}).selectOption('afternoon');
    await intakeForm.getByRole('checkbox').check();
    await intakeForm.getByRole('button',{name:'Record as pending',exact:true}).click();
    const requestCard=intake.getByRole('article',{name:'Alternate timing request',exact:true});
    await expect(requestCard.getByText(/Pending staff review/)).toBeVisible();
    const alternative=requestCard.getByRole('region',{name:'Check requested timing alternatives',exact:true});
    await alternative.getByLabel('First candidate time',{exact:true}).fill('13:15');
    await alternative.getByLabel('Second candidate time (optional)',{exact:true}).fill('14:00');
    await alternative.getByRole('button',{name:'Record slot check',exact:true}).click();
    await expect(alternative.getByRole('article',{name:'13:15 candidate',exact:true})).toContainText('Blocked');
    await expect(alternative.getByRole('article',{name:'14:00 candidate',exact:true})).toContainText('Unknown');
    await expect(alternative.getByText(/Do not expose private schedule notes/)).toHaveCount(0);
    const checkedSlots=(await current()).filter(row=>row.kind==='request_slot_review');
    expect(checkedSlots).toHaveLength(1);
    expect(JSON.parse(String(checkedSlots[0].data.results))).toMatchObject([
      {time:'13:15',verdict:'blocked',blocked:['schedule_conflict']},
      {time:'14:00',verdict:'unknown',unknown:expect.arrayContaining(['named_worker_only','unmanaged_location'])},
    ]);
    await alternative.getByLabel('First candidate time',{exact:true}).fill('15:00');
    await alternative.getByLabel('Second candidate time (optional)',{exact:true}).fill('');
    await alternative.getByRole('button',{name:'Record slot check',exact:true}).click();
    await expect(alternative.getByRole('article',{name:'15:00 candidate',exact:true})).toContainText('Unknown');
    await expect(alternative.getByRole('article',{name:'13:15 candidate',exact:true})).toHaveCount(0);
    const reviews=(await current()).filter(row=>row.kind==='request_slot_review')
      .sort((left,right)=>String(left.data.checkedAt).localeCompare(String(right.data.checkedAt)));
    expect(reviews).toHaveLength(2);
    expect(reviews[1].data).toMatchObject({firstTime:'15:00',secondTime:null,visitVersion:scheduled.version});
    expect(String(reviews[1].data.checkedAt)>String(reviews[0].data.checkedAt)).toBe(true);
    expect((await current()).find(row=>row.id===scheduled.id)).toMatchObject({status:'booked',version:scheduled.version});
    await requestCard.getByRole('combobox',{name:/Review outcome/}).selectOption('follow_up_reviewed');
    await requestCard.getByRole('button',{name:'Record review outcome',exact:true}).click();
    await expect(requestCard.getByText(/Reviewed: staff follow-up needed/)).toBeVisible();
    await page.reload({waitUntil:'domcontentloaded'});
    await intake.getByText('Staff-recorded visit requests',{exact:true}).click();
    await expect(requestCard.getByText(/No appointment or billing change was made/)).toBeVisible();
    const reviewedRows=await current();
    expect(reviewedRows.filter(row=>row.kind==='staff_request_intake'&&row.data.requestType==='alternate_time')).toEqual([expect.objectContaining({status:'follow_up_reviewed',
      data:expect.objectContaining({visitId:scheduled.id,visitVersion:scheduled.version})})]);
    expect(reviewedRows.find(row=>row.id===scheduled.id)).toMatchObject({status:'booked',version:scheduled.version,
      data:{date:date(4),startTime:'09:00'}});

    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  } finally {
    try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}
    finally{await pg.end();}
  }
});
