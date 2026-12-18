import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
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
const vendorRoute='/api/modules/'+slug+'/vendor-work';
const preventiveRoute='/api/modules/'+slug+'/preventive-maintenance';
const ownershipRoute='/api/modules/'+slug+'/primary-owner-ledger';
const assessmentRoute='/api/modules/'+slug+'/assessment-reviews';
const closeoutRoute='/api/modules/'+slug+'/vendor-closeout-reviews';
const operational='/api/modules/'+slug+'/industry-operations';

async function login(page:Page,root:string,email:string,password:string) {
  await page.goto(root+'/app');
  await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(password);
  await page.getByTestId('button-login').click();
  // /sso can remove the query after issuing the final redirect but before it
  // commits. Wait for the actual landing document; a cookie alone is premature.
  await page.waitForURL(app+'/', {waitUntil:'domcontentloaded'});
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

test('HOA exact-host retains vendor fence after assigned work is revoked',async({page,request,browser,context})=>{
  test.setTimeout(120_000);
  const {database,apiUrl,rootUrl,webUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const managerEmail='hoa-manager-'+randomUUID()+'@example.test';
  const vendorEmail='hoa-vendor-'+randomUUID()+'@example.test';
  const reviewerEmail='hoa-reviewer-'+randomUUID()+'@example.test';
  const password='Hoa-Private-Disposable-842!';
  for(const [index,email] of [managerEmail,vendorEmail,reviewerEmail].entries()){
    const res=await request.post(apiUrl+'/v1/auth/register',{headers:{
      host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https',
      'x-forwarded-for':'10.78.27.'+(33+index),
    },data:{email,password,name:['Synthetic Manager','Synthetic Vendor','Synthetic Reviewer'][index]}});
    expect(res.status(),await res.text()).toBe(202);
  }
  const pg=new Client({connectionString:database.url});
  const vendorContext=await browser.newContext({viewport:{width:390,height:844}});
  const reviewerContext=await browser.newContext({viewport:{width:390,height:844}});
  await pg.connect();
  let promoted=false;
  let moduleId:string|undefined;
  const permitted=new Set([rootUrl,app,'https://auth.operatoros.net']);
  try{
    // The guarded loopback TLS proxy represents separate synthetic devices.
    // Keep normal production login throttles in force for both identities.
    for(const [index,c] of [context,vendorContext,reviewerContext].entries())await c.route('**/*',route=>{
      if(!permitted.has(new URL(route.request().url()).origin))return route.abort();
      return route.continue({headers:{...route.request().headers(),'x-forwarded-for':'10.78.27.'+(33+index)}});
    });
    const {rows}=await pg.query<{id:string;current_tenant_id:string;email:string}>(
      'SELECT id,current_tenant_id,email FROM users WHERE email=ANY($1)',[[managerEmail,vendorEmail,reviewerEmail]]);
    const manager=rows.find(row=>row.email===managerEmail)!;
    const vendor=rows.find(row=>row.email===vendorEmail)!;
    const reviewer=rows.find(row=>row.email===reviewerEmail)!;
    expect(new Set([manager.id,vendor.id,reviewer.id]).size).toBe(3);
    expect(manager.id).not.toEqual(vendor.id);
    const tenant=manager.current_tenant_id;
    const found=await pg.query<{id:string;status:string}>(`SELECT id,status FROM modules
      WHERE slug=$1 AND base_url='/app/apps/hoa-property-management' AND archived_at IS NULL`,[slug]);
    expect(found.rows).toHaveLength(1);
    moduleId=found.rows[0].id;
    if(found.rows[0].status==='coming_soon'){
      const promotion=await pg.query("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon'",[moduleId]);
      promoted=promotion.rowCount===1;
    }
    await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES ($1,$2,'enabled','admin',false)",[tenant,moduleId]);
    await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES ($1,$2,'member')",[tenant,vendor.id]);
    await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id=ANY($2)',[tenant,[vendor.id,reviewer.id]]);
    await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES ($1,$2,'admin')",[tenant,reviewer.id]);
    await pg.query("INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES ($1,$2,$3,'user')",[tenant,reviewer.id,moduleId]);

    await pg.query("INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES ($1,$2,$3,'manager')",[tenant,manager.id,moduleId]);
    await page.setViewportSize({width:390,height:844});
    await login(page,rootUrl,managerEmail,password);
    const unit=await requestJson(page,tenant,operational,'POST',{
      kind:'unit',status:'active',title:'Synthetic unit',data:{propertyName:'Synthetic Pines',unitCode:'TEST-1'},
    });
    expect(unit.status,JSON.stringify(unit.body)).toBe(201);
    // A manager completes one real due inspection on the same hosted workspace.
    const [{today}]=(await pg.query<{today:string}>("SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today")).rows;
    const nextDue=new Date(Date.parse(today+'T00:00:00Z')+7*86_400_000).toISOString().slice(0,10);
    await page.goto(app+'/app/apps/'+slug);
    await page.getByRole('button',{name:'Preventive maintenance',exact:true}).click();
    await page.getByRole('combobox',{name:'Property unit',exact:true}).selectOption(unit.body.id);
    await page.getByRole('textbox',{name:'Asset name',exact:true}).fill('Synthetic common gate');
    await page.getByRole('textbox',{name:'What to inspect',exact:true}).fill('Check latch movement and visible wear.');
    await page.getByRole('spinbutton',{name:'Repeat every (days)',exact:true}).fill('7');
    await page.locator('input[name="firstDue"]').fill(today);
    await page.getByRole('button',{name:'Create schedule',exact:true}).click();
    await expect(page.getByText('Schedule created. First inspection due '+today+'.',{exact:true})).toBeVisible();
    const asset=page.getByRole('article',{name:'Synthetic common gate'});
    const observation='Fictional gate latch moved normally during the inspection.';
    await asset.getByRole('textbox',{name:'Inspection observation',exact:true}).fill(observation);
    await asset.getByRole('button',{name:'Record inspection for '+today,exact:true}).click();
    await expect(page.getByText('Inspection recorded. Next due '+nextDue+'.',{exact:true})).toBeVisible();
    await asset.getByRole('button',{name:'View completed inspections',exact:true}).click();
    await expect(asset.getByText(observation,{exact:false})).toBeVisible();
    // Manager records an internal designation, not a change to the account's access.
    await revealPropertyTools(page);
    await page.getByRole('button',{name:'Primary ownership',exact:true}).click();
    const ownerDesk=page.getByRole('region',{name:'Private property ownership desk'});
    await ownerDesk.getByRole('combobox',{name:'Property unit',exact:true}).selectOption(unit.body.id);
    await ownerDesk.getByLabel('Ownership as of',{exact:true}).fill(today);
    await ownerDesk.getByRole('button',{name:'Load ownership timeline',exact:true}).click();
    await expect(ownerDesk.getByText('No primary designation recorded for this date.',{exact:true})).toBeVisible();
    await ownerDesk.getByRole('combobox',{name:'Verified owner account',exact:true}).selectOption(manager.id);
    await ownerDesk.locator('input[name="effective"]').fill(today);
    await ownerDesk.getByRole('checkbox',{name:/I verified the unit, designated owner and effective date/}).check();
    await ownerDesk.getByRole('button',{name:'Record verified designation',exact:true}).click();
    await expect(ownerDesk.getByRole('heading',{name:'Transfer recorded',exact:true})).toBeVisible();
    await expect(ownerDesk.getByRole('region',{name:'Ownership on selected date'}).getByText(/Synthetic Manager/)).toBeVisible();

    // Explicitly review a synthetic amount; neither this operation nor export bills anyone.
    await revealPropertyTools(page);
    await page.getByRole('button',{name:'Assessment review',exact:true}).click();
    const assessment=page.getByRole('region',{name:'Internal HOA assessment reviews'});
    await assessment.getByRole('textbox',{name:'Review title',exact:true}).fill('Synthetic internal assessment review');
    await assessment.locator('input[name="effective"]').fill(today);
    await assessment.getByRole('textbox',{name:'Amount per selected unit (USD)',exact:true}).fill('12.35');
    await assessment.getByRole('checkbox',{name:/Synthetic Pines/}).check();
    await assessment.getByRole('button',{name:'Create sealed preview',exact:true}).click();
    await expect(assessment.getByText('Preview sealed. Review the inputs before approving.',{exact:true})).toBeVisible();
    await assessment.getByRole('checkbox',{name:/I verified these selected units/}).check();
    await assessment.getByRole('button',{name:'Approve internal review',exact:true}).click();
    await expect(assessment.getByText('Internal review approved. No charges or balances were created.',{exact:true})).toBeVisible();
    const [receiptDownload]=await Promise.all([page.waitForEvent('download'),
      assessment.getByRole('button',{name:/Download approved receipt/}).click()]);
    const exported=JSON.parse(await readFile((await receiptDownload.path())!,'utf8'));
    expect(exported).toMatchObject({kind:'HOA_INTERNAL_ASSESSMENT_REVIEW_RECEIPT',centsPerUnit:1235,totalCents:1235});
    expect(JSON.stringify(exported)).not.toContain(manager.id);
    const sourceEnabled=process.env.OPERATOROS_HOA_RECEIVABLE_SOURCE_REVIEW_ENABLED==='1';
    const sourceChoice=assessment.getByRole('combobox',{name:'Unit for historical source review',exact:true});
    if(sourceEnabled){
      // The represented owner of the original fixture cannot file evidence for that assessment.
      await expect(sourceChoice).toBeVisible();
      await sourceChoice.selectOption(unit.body.id);
      await expect(assessment.getByRole('button',{name:'Record source attestation',exact:true})).toHaveCount(0);
      const second=await requestJson(page,tenant,operational,'POST',{kind:'unit',status:'active',
        title:'Synthetic source test unit',data:{propertyName:'Synthetic Oaks',unitCode:'TEST-2'}});
      expect(second.status,JSON.stringify(second.body)).toBe(201);
      await revealPropertyTools(page);
      await page.getByRole('button',{name:'Primary ownership',exact:true}).click();
      await ownerDesk.getByRole('combobox',{name:'Property unit',exact:true}).selectOption(second.body.id);
      await ownerDesk.getByLabel('Ownership as of',{exact:true}).fill(today);
      await ownerDesk.getByRole('button',{name:'Load ownership timeline',exact:true}).click();
      await expect(ownerDesk.getByText('No primary designation recorded for this date.',{exact:true})).toBeVisible();
      await ownerDesk.getByRole('combobox',{name:'Verified owner account',exact:true}).selectOption(vendor.id);
      await ownerDesk.locator('input[name="effective"]').fill(today);
      await ownerDesk.getByRole('checkbox',{name:/I verified the unit, designated owner and effective date/}).check();
      await ownerDesk.getByRole('button',{name:'Record verified designation',exact:true}).click();
      await expect(ownerDesk.getByRole('heading',{name:'Transfer recorded',exact:true})).toBeVisible();
      await revealPropertyTools(page);
      await page.getByRole('button',{name:'Assessment review',exact:true}).click();
      await assessment.getByRole('textbox',{name:'Review title',exact:true}).fill('Synthetic historical assessment evidence');
      await assessment.locator('input[name="effective"]').fill(today);
      await assessment.getByRole('textbox',{name:'Amount per selected unit (USD)',exact:true}).fill('18.20');
      await assessment.getByRole('checkbox',{name:/Synthetic Oaks/}).check();
      await assessment.getByRole('button',{name:'Create sealed preview',exact:true}).click();
      await assessment.getByRole('checkbox',{name:/I verified these selected units/}).check();
      await assessment.getByRole('button',{name:'Approve internal review',exact:true}).click();
      await expect(sourceChoice).toBeVisible();
      const [scoped]=await Promise.all([page.waitForResponse(response=>new URL(response.url()).pathname.endsWith('/units/'+second.body.id)
        &&new URL(response.url()).pathname.includes('/receivable-source-review/')),sourceChoice.selectOption(second.body.id)]);
      expect(scoped.status()).toBe(200);
      const approvedReviewId=new URL(scoped.url()).pathname.split('/').at(-3)!;
      const panel=assessment.getByRole('region',{name:'Internal receivable source review',exact:true});
      await expect(panel).toContainText('No balance or amount due available');
      await panel.getByLabel('Internal opaque reference',{exact:true}).fill('REF-SYNTHUNITSOURCE');
      await panel.getByLabel('Cents recorded in the historical source',{exact:true}).fill('1820');
      await panel.getByRole('checkbox',{name:/I checked separately retained historical evidence/}).check();
      await panel.getByRole('button',{name:'Record source attestation',exact:true}).click();
      await expect(panel).toContainText('REF-SYNTHUNITSOURCE');
      await expect(panel.getByRole('button',{name:'Record independent review',exact:true})).toHaveCount(0);
      const independentContext=await browser.newContext({viewport:{width:390,height:844}});
      try{
        await independentContext.route('**/*',route=>permitted.has(new URL(route.request().url()).origin)
          ?route.continue({headers:{...route.request().headers(),'x-forwarded-for':'10.78.27.39'}}):route.abort());
        const independent=await independentContext.newPage();
        await login(independent,rootUrl,reviewerEmail,password);
        await independent.goto(app+'/app/apps/'+slug);
        await revealPropertyTools(independent);
        await independent.getByRole('button',{name:'Assessment review',exact:true}).click();
        await independent.getByText('Open a saved review',{exact:true}).click();
        await independent.getByLabel('Review reference',{exact:true}).fill(approvedReviewId);
        await independent.getByRole('button',{name:'Load saved review',exact:true}).click();
        await independent.getByRole('combobox',{name:'Unit for historical source review',exact:true}).selectOption(second.body.id);
        const reviewPanel=independent.getByRole('region',{name:'Internal receivable source review',exact:true});
        await reviewPanel.getByRole('checkbox',{name:/I independently compared/}).check();
        await reviewPanel.getByRole('button',{name:'Record independent review',exact:true}).click();
        await expect(reviewPanel).toContainText('Independently reviewed.');
        await expect(reviewPanel).toContainText('No balance or amount due available');
      }finally{await independentContext.close();}
    }else await expect(sourceChoice).toHaveCount(0);

    const grant=await requestJson(page,tenant,privateRoute+'/portal-only/'+vendor.id,'PUT',{});
    expect(grant.status,JSON.stringify(grant.body)).toBe(200);
    await pg.query("INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES ($1,$2,$3,'user')",[tenant,vendor.id,moduleId]);
    const id=randomUUID();
    const instructions='Inspect the exterior latch at the fictional shared entrance.';
    const dispatch=await requestJson(page,tenant,vendorRoute+'/'+id,'PUT',{unitId:unit.body.id,vendorId:vendor.id,instructions});
    expect(dispatch.status,JSON.stringify(dispatch.body)).toBe(201);

    await revealPropertyTools(page);
    await page.getByRole('button',{name:'Vendor closeout review',exact:true}).click();
    await page.getByRole('combobox',{name:'Existing work assignment',exact:true}).selectOption(id);
    const quote='Synthetic quote '+id.slice(0,8);
    await page.getByLabel('Quote reference',{exact:true}).fill(quote);
    await page.getByLabel('Quote amount (USD)',{exact:true}).fill('100.01');
    await page.getByRole('button',{name:'Save verified quote',exact:true}).click();
    await expect(page.getByText('Accept the work and its completion proof before recording the invoice.',{exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'Record verified actual',exact:true})).toHaveCount(0);

    const vendorPage=await vendorContext.newPage();
    await login(vendorPage,rootUrl,vendorEmail,password);
    const genericRequests:string[]=[];
    vendorPage.on('request',req=>{
      const path=new URL(req.url()).pathname;
      if(path===operational||path.endsWith('/work-items')||path.endsWith('/legacy-reference'))genericRequests.push(path);
    });
    await vendorPage.goto(app+'/app/apps/'+slug);
    await vendorPage.getByRole('button',{name:'Assigned vendor work',exact:true}).click();
    await expect(vendorPage.getByRole('heading',{name:'Your assigned work',exact:true})).toBeVisible();
    await expect(vendorPage.getByText(instructions,{exact:true})).toBeVisible();
    await expect(vendorPage.getByText('Synthetic Pines')).toHaveCount(0);
    await expect(vendorPage.getByText('Earlier v2 records')).toHaveCount(0);
    await expect(vendorPage.getByRole('button',{name:'Property operations'})).toHaveCount(0);
    const visitPilot=process.env.OPERATOROS_HOA_VENDOR_VISIT_PROPOSALS_ENABLED==='1';
    const pilotPath='/api/modules/'+slug+'/vendor-visit-proposals/'+id;
    if(visitPilot){
      await vendorPage.getByRole('button',{name:'Vendor assignment offers',exact:true}).click();
      await vendorPage.getByRole('button',{name:'Acknowledge exact assignment',exact:true}).click();
      await expect(vendorPage.getByText(/Acknowledgment receipt:/)).toBeVisible();
      const zone=await requestJson(page,tenant,'/api/modules/'+slug+'/managed-unit-time-zones/'+unit.body.id+'/declarations/'+randomUUID(),
        'PUT',{zone:'America/New_York',expectedPreviousHash:null,locationZoneConfirmed:true});
      expect(zone.status,JSON.stringify(zone.body)).toBe(201);
      await revealPropertyTools(page);
      await page.getByRole('button',{name:'Dispatch vendor work',exact:true}).click();
      await page.getByRole('button',{name:'Vendor assignment offers',exact:true}).click();
      await page.getByRole('combobox',{name:'Open offer routing record',exact:true}).selectOption(id);
      const pilot=page.getByRole('region',{name:'Internal vendor visit planning',exact:true});
      await expect(pilot.getByText(/Accepted vendor offer confirmed.*Scheduling hold missing/)).toBeVisible();
      await expect(pilot.getByRole('button',{name:'Record proposed window',exact:true})).toHaveCount(0);
      await pilot.getByRole('button',{name:'Record internal scheduling hold',exact:true}).click();
      await expect(pilot.getByText(/Scheduling hold recorded.*America\/New_York/)).toBeVisible();
      const proposal=pilot.getByRole('region',{name:'Internal vendor visit proposal',exact:true});
      await proposal.getByLabel('Local start',{exact:true}).fill(nextDue+'T09:00');
      await proposal.getByLabel('Local end',{exact:true}).fill(nextDue+'T10:00');
      await proposal.getByRole('checkbox',{name:'Record this as an internal proposal only.'}).check();
      await proposal.getByRole('button',{name:'Record proposed window',exact:true}).click();
      await expect(proposal.getByText('Internal proposal version 1 saved. No visit was booked.',{exact:true})).toBeVisible();
      await expect(proposal.getByText('Current internal proposal: '+nextDue+'T09:00 to '+nextDue+'T10:00 (America/New_York).',{exact:true})).toBeVisible();
      const stored=await requestJson(page,tenant,pilotPath);
      expect(stored.status).toBe(200);
      expect(stored.body.current).toMatchObject({revision:1,localStart:nextDue+'T09:00',localEnd:nextDue+'T10:00',zone:'America/New_York'});
      expect((await requestJson(vendorPage,tenant,pilotPath)).status).toBe(403);
      await expect(vendorPage.getByText('Internal vendor visit planning',{exact:true})).toHaveCount(0);
      await expect(vendorPage.getByRole('region',{name:'My scoped vendor offers'}).getByText(instructions,{exact:true})).toBeVisible();
      await revealPropertyTools(page);
      await page.getByRole('button',{name:'Vendor closeout review',exact:true}).click();
      await page.getByRole('combobox',{name:'Open closeout record',exact:true}).selectOption({label:quote+' · Quote recorded'});
    }
    const proof='The exterior latch cycled correctly during the synthetic check.';
    const exactProof=app+vendorRoute+'/'+id+'/proof';
    let proofWrites=0;
    let originalProofAt:string|undefined;
    await vendorPage.route(exactProof,async route=>{
      if(route.request().method()!=='PUT')return route.fallback();
      proofWrites++;
      expect(proofWrites).toBe(1);
      const stored=await route.fetch({url:webUrl+vendorRoute+'/'+id+'/proof',maxRedirects:0,headers:{
        ...await route.request().allHeaders(),host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
      }});
      expect(stored.status(),await stored.text()).toBe(200);
      const receipt=await stored.json();
      expect(receipt).toMatchObject({id,proof,state:'proof_submitted'});
      originalProofAt=receipt.proofAt;
      await route.abort('failed');
    });
    await vendorPage.getByLabel('Completion proof',{exact:true}).fill(proof);
    await vendorPage.getByRole('button',{name:'Submit completion proof',exact:true}).click();
    await expect(vendorPage.getByText('Confirmed the original completion proof was saved.')).toBeVisible();
    expect(proofWrites).toBe(1);
    expect(originalProofAt).toBeTruthy();
    const savedProof=await pg.query<{proof:string;proof_at:Date}>(
      'SELECT proof,proof_at FROM hoa_vendor_work WHERE tenant_id=$1 AND job_id=$2',[tenant,id]);
    expect(savedProof.rows).toEqual([{proof,proof_at:new Date(originalProofAt!)}]);
    // Subsequent explicit revocation probes must reach the real endpoint.
    await vendorPage.unroute(exactProof);
    await revealPropertyTools(page);
    await page.getByRole('button',{name:'Dispatch vendor work',exact:true}).click();
    const workCard=page.getByRole('article',{name:'Work '+id,exact:true});
    await expect(workCard.getByText(proof,{exact:false})).toBeVisible();
    const accepted=page.waitForResponse(response=>new URL(response.url()).pathname===vendorRoute+'/'+id+'/accept'
      &&response.request().method()==='PUT');
    await workCard.getByRole('button',{name:'Accept reviewed work',exact:true}).click();
    const acceptedResult=await accepted;
    const acceptedInput=acceptedResult.request().postDataJSON();
    expect(Object.keys(acceptedInput)).toEqual(['proofDigest']);
    expect(acceptedInput.proofDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(acceptedResult.status()).toBe(200);
    expect(await acceptedResult.json()).toMatchObject({state:'accepted',proof,proofDigest:acceptedInput.proofDigest});
    await expect(workCard.getByText('Accepted',{exact:true})).toBeVisible();
    await revealPropertyTools(page);
    await page.getByRole('button',{name:'Vendor closeout review',exact:true}).click();
    await page.getByRole('combobox',{name:'Open closeout record',exact:true}).selectOption({label:quote+' · Quote recorded'});
    await page.getByLabel('Invoice reference',{exact:true}).fill('Synthetic invoice '+id.slice(0,8));
    await page.getByLabel('Invoice amount (USD)',{exact:true}).fill('107.89');
    await page.getByLabel('Variance reason',{exact:true}).fill('Additional fasteners recorded in the synthetic scope.');
    await page.getByRole('button',{name:'Record verified actual',exact:true}).click();
    await expect(page.getByText('$7.88',{exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'Confirm internal review',exact:true})).toHaveCount(0);
    const reviewerPage=await reviewerContext.newPage();
    await login(reviewerPage,rootUrl,reviewerEmail,password);
    await reviewerPage.goto(app+'/app/apps/'+slug);
    await revealPropertyTools(reviewerPage);
    await reviewerPage.getByRole('button',{name:'Vendor closeout review',exact:true}).click();
    await reviewerPage.getByRole('combobox',{name:'Open closeout record',exact:true}).selectOption({label:quote+' · Actual recorded'});
    await reviewerPage.getByRole('checkbox',{name:/I independently verified/}).check();
    await reviewerPage.getByRole('button',{name:'Confirm internal review',exact:true}).click();
    await expect(reviewerPage.getByText('Independent internal review recorded. No funds were moved.',{exact:true})).toBeVisible();
    await expect(reviewerPage.getByRole('heading',{name:'Internally reviewed',exact:true})).toBeVisible();
    await revealPropertyTools(page);
    await page.getByRole('button',{name:'Architectural review',exact:true}).click();
    await page.getByRole('button',{name:'Create request draft',exact:true}).click();
    await page.getByRole('combobox',{name:'Exact property unit',exact:true}).selectOption(unit.body.id);
    await page.getByRole('textbox',{name:'Request title',exact:true}).fill('Synthetic porch review');
    await page.getByRole('textbox',{name:'Packet summary',exact:true}).fill('Synthetic request for a small porch repair.');
    await page.getByRole('button',{name:'Save frozen request version',exact:true}).click();
    await page.getByRole('combobox',{name:'Designated reviewer',exact:true}).selectOption(reviewer.id);
    await page.getByRole('button',{name:'Assign reviewer',exact:true}).click();
    await expect(page.getByText('Reviewer assigned privately.',{exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'Record internal decision',exact:true})).toHaveCount(0);
    await revealPropertyTools(reviewerPage);
    await reviewerPage.getByRole('button',{name:'Architectural review',exact:true}).click();
    await reviewerPage.getByRole('combobox',{name:'Open request',exact:true}).selectOption({label:'Synthetic porch review · Assigned'});
    await reviewerPage.getByRole('combobox',{name:'Internal outcome',exact:true}).selectOption('recommended');
    await reviewerPage.getByRole('textbox',{name:'Decision reason',exact:true}).fill('The synthetic proposal meets the internal review criteria.');
    await reviewerPage.getByRole('checkbox',{name:/I reviewed this exact version/}).check();
    await reviewerPage.getByRole('button',{name:'Record internal decision',exact:true}).click();
    await expect(reviewerPage.getByText(/Decision receipt: [a-f0-9]{64}/)).toBeVisible();
    expect(await requestJson(vendorPage,tenant,'/api/modules/'+slug+'/architectural-review')).toMatchObject({status:403});
    await expect(vendorPage.getByRole('button',{name:'Architectural review',exact:true})).toHaveCount(0);

    await revealPropertyTools(page);
    await page.getByRole('button',{name:'Issue and cure review',exact:true}).click();
    await page.getByRole('button',{name:'Open internal issue',exact:true}).click();
    await page.getByRole('combobox',{name:'Exact property unit',exact:true}).selectOption(unit.body.id);
    await page.getByLabel('Issue title',{exact:true}).fill('Synthetic guard rail observation');
    await page.getByLabel('Internal observation',{exact:true}).fill('Synthetic guard rail requires a documented recheck.');
    await page.getByLabel('Internal follow-up date',{exact:true}).fill(nextDue);
    await page.getByRole('button',{name:'Save internal issue',exact:true}).click();
    await page.getByRole('combobox',{name:'Investigator',exact:true}).selectOption(manager.id);
    await page.getByRole('combobox',{name:'Independent reviewer',exact:true}).selectOption(reviewer.id);
    await page.getByRole('button',{name:'Assign both officers',exact:true}).click();
    await page.getByRole('combobox',{name:'Evidence type',exact:true}).selectOption('cure_check');
    await page.getByLabel('Evidence reference',{exact:true}).fill('SYNTHETIC-RAIL-CHECK-1');
    await page.getByLabel('Evidence notes',{exact:true}).fill('The synthetic guard rail passed the documented recheck.');
    await page.getByRole('button',{name:'Record evidence reference',exact:true}).click();
    await expect(page.getByText('The synthetic guard rail passed the documented recheck.',{exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'Record internal resolution',exact:true})).toHaveCount(0);
    await revealPropertyTools(reviewerPage);
    await reviewerPage.getByRole('button',{name:'Issue and cure review',exact:true}).click();
    await reviewerPage.getByRole('combobox',{name:'Open existing issue',exact:true}).selectOption({label:'Synthetic guard rail observation · Assigned for review'});
    await reviewerPage.getByRole('combobox',{name:'Internal resolution',exact:true}).selectOption('cure_recorded');
    await reviewerPage.getByLabel('Resolution reason',{exact:true}).fill('The reviewed synthetic recheck supports recording a cure.');
    await reviewerPage.getByRole('checkbox',{name:/I independently reviewed/}).check();
    await reviewerPage.getByRole('button',{name:'Record internal resolution',exact:true}).click();
    await expect(reviewerPage.getByText(/Resolution receipt: [a-f0-9]{64}/)).toBeVisible();
    expect(await requestJson(vendorPage,tenant,'/api/modules/'+slug+'/issue-cure')).toMatchObject({status:403});
    await expect(vendorPage.getByRole('button',{name:'Issue and cure review',exact:true})).toHaveCount(0);

    await revealPropertyTools(page);
    await page.getByRole('button',{name:'Board follow-through',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Signed board action follow-through',exact:true})).toBeVisible();
    expect(await requestJson(vendorPage,tenant,'/api/modules/'+slug+'/board-followthrough')).toMatchObject({status:403});
    await expect(vendorPage.getByRole('button',{name:'Board follow-through',exact:true})).toHaveCount(0);

    const vendorDeniedCloseout=await requestJson(vendorPage,tenant,closeoutRoute);
    expect(vendorDeniedCloseout).toMatchObject({status:403});
    await expect(vendorPage.getByRole('button',{name:'Vendor closeout review',exact:true})).toHaveCount(0);

    await revealPropertyTools(page);
    await page.getByRole('button',{name:'Dispatch vendor work',exact:true}).click();
    await workCard.getByText('Revoke vendor access',{exact:true}).click();
    const revokeResponse=page.waitForResponse(response=>new URL(response.url()).pathname===vendorRoute+'/'+id+'/revoke'
      &&response.request().method()==='PUT');
    await workCard.getByRole('button',{name:'Confirm revocation',exact:true}).click();
    const revoked=await revokeResponse;
    expect(revoked.status()).toBe(200);
    expect(await revoked.json()).toMatchObject({id,revokedAt:expect.any(String)});
    await expect(workCard.getByText('Vendor access revoked',{exact:true})).toBeVisible();
    await expect(workCard.getByText(proof,{exact:false})).toBeVisible();

    // Same already-issued SSO cookie: a refresh should remove the sensitive work from its live view.
    await vendorPage.getByRole('button',{name:'Refresh work',exact:true}).click();
    if(visitPilot){
      await expect(vendorPage.getByRole('region',{name:'My scoped vendor offers'})).toHaveCount(0);
      const freshOffers=await requestJson(vendorPage,tenant,'/api/modules/'+slug+'/vendor-offers/mine');
      expect(freshOffers.status).toBe(200);
      expect(freshOffers.body.offers).not.toEqual(expect.arrayContaining([expect.objectContaining({id})]));
      const state=await requestJson(page,tenant,pilotPath);
      expect(state.status).toBe(200);
      expect(state.body.current).toBeNull();
      expect(state.body.history).toHaveLength(1);
    }
    await expect(vendorPage.getByText(instructions,{exact:true})).toHaveCount(0);
    await expect(vendorPage.getByText(proof,{exact:true})).toHaveCount(0);
    await vendorPage.reload();
    await expect(vendorPage.getByRole('heading',{name:'Private concerns'})).toBeVisible();
    await expect(vendorPage.getByRole('button',{name:'Assigned vendor work',exact:true})).toHaveCount(0);
    await expect(vendorPage.getByText('Earlier v2 records')).toHaveCount(0);
    await expect(vendorPage.getByRole('button',{name:'Property operations'})).toHaveCount(0);
    expect(genericRequests).toEqual([]);
    await expect(vendorPage.getByRole('button',{name:'Preventive maintenance',exact:true})).toHaveCount(0);
    await expect(vendorPage.getByRole('button',{name:'Primary ownership',exact:true})).toHaveCount(0);
    await expect(vendorPage.getByRole('button',{name:'Assessment review',exact:true})).toHaveCount(0);
    const deniedAssessment=await requestJson(vendorPage,tenant,assessmentRoute+'/routing-options');
    expect(deniedAssessment).toMatchObject({status:403});
    const deniedOwnership=await requestJson(vendorPage,tenant,ownershipRoute+'/routing-options');
    expect(deniedOwnership).toMatchObject({status:403});
    const deniedMaintenance=await requestJson(vendorPage,tenant,preventiveRoute);
    expect(deniedMaintenance).toMatchObject({status:403});
    const denied=await requestJson(vendorPage,tenant,operational);
    expect(denied).toMatchObject({status:403,body:{code:'HOA_PORTAL_ONLY'}});
    const deniedNative=await requestJson(vendorPage,tenant,'/api/modules/'+slug+'/work-items');
    expect(deniedNative).toMatchObject({status:403,body:{code:'HOA_PORTAL_ONLY'}});
    const access=await requestJson(vendorPage,tenant,privateRoute+'/access');
    expect(access).toMatchObject({status:200,body:{portalOnly:true}});
    expect(access.body.canVendorWork).not.toBe(true);
    const oldWork=await requestJson(vendorPage,tenant,vendorRoute+'/'+id+'/proof','PUT',{proof});
    expect(oldWork).toMatchObject({status:404});
    if(process.env.OPERATOROS_HOA_VENDOR_OFFERS_ENABLED==='1'){
      // Earlier intentional probes are already asserted as denied; track only automatic requests here.
      const intentionalProbeCount=genericRequests.length;
      const secondId=randomUUID();
      const secondScope='Check the fiction-only courtyard sign.';
      const offered=await requestJson(page,tenant,vendorRoute+'/'+secondId,'PUT',{
        unitId:unit.body.id,vendorId:vendor.id,instructions:secondScope,
      });
      expect(offered).toMatchObject({status:201});
      await vendorPage.reload();
      await vendorPage.getByRole('button',{name:'Assigned vendor work',exact:true}).click();
      await vendorPage.getByRole('button',{name:'Vendor assignment offers',exact:true}).click();
      const myOffers=vendorPage.getByRole('region',{name:'My scoped vendor offers'});
      await expect(myOffers.getByText(secondScope,{exact:true})).toBeVisible();
      await myOffers.getByLabel('Decline reason',{exact:true}).fill('This synthetic appointment conflicts with another job.');
      await myOffers.getByRole('button',{name:'Decline exact assignment',exact:true}).click();
      await expect(myOffers.getByText('No active offers assigned to you.',{exact:true})).toBeVisible();
      await expect(vendorPage.getByText(secondScope,{exact:true})).toHaveCount(0);
      expect(await requestJson(vendorPage,tenant,vendorRoute+'/'+secondId+'/proof','PUT',{proof})).toMatchObject({status:404});
      expect(await requestJson(vendorPage,tenant,'/api/modules/'+slug+'/vendor-offers/manager/access')).toMatchObject({status:403});
      await revealPropertyTools(page);
      await page.getByRole('button',{name:'Dispatch vendor work',exact:true}).click();
      await page.getByRole('button',{name:'Vendor assignment offers',exact:true}).click();
      const routing=page.getByRole('region',{name:'Internal vendor offer routing'});
      await routing.getByRole('combobox',{name:'Open offer routing record',exact:true}).selectOption(secondId);
      await expect(routing.getByRole('region',{name:'Vendor offer history'})).toContainText('This synthetic appointment conflicts with another job.');
      expect(genericRequests.slice(intentionalProbeCount)).toEqual([]);
    }
    expect(await vendorPage.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  } finally {
    await reviewerContext.close();
    await vendorContext.close();
    try {if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[moduleId]);}
    finally {await pg.end();}
  }
});
