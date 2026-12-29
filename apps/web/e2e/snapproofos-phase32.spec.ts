import {expect,test,type Page} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {establishParitySession} from './parity-auth';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';

const exactHost=process.env.E2E_PRODUCTION_HOSTS==='1';
const web=process.env.E2E_SNAPPROOFOS_URL??(exactHost?'https://snapproofos.operatoros.net':process.env.E2E_WEB_URL??'http://127.0.0.1:5000');
const auth='https://auth.operatoros.net';
const prefix=exactHost?'':'/modules/snapproofos';
const target=(path:string)=>new URL(prefix+path,web).href;
const viewports=[{name:'desktop',width:1440,height:1000},{name:'tablet',width:900,height:1000},{name:'mobile',width:390,height:844}] as const;
const routes=['customers','jobs','capture','work','costs','templates','team','activity','branding','reports','review'] as const;

async function labelled(page:Page){
  const failures=await page.locator('input,select,textarea').evaluateAll(controls=>controls.flatMap(control=>{
    const node=control as HTMLInputElement,box=node.getBoundingClientRect();
    if(!box.width||!box.height||getComputedStyle(node).visibility==='hidden')return [];
    return node.getAttribute('aria-label')||node.getAttribute('aria-labelledby')||node.labels?.length||node.closest('label')
      ?[]:[node.outerHTML.slice(0,120)];
  }));
  expect(failures).toEqual([]);
}
async function exactHostSession(page:Page,retry:number){
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const allowed=new Set([rootUrl,auth,'https://app.operatoros.net','https://snapproofos.operatoros.net']);
  if(new URL(web).origin!=='https://snapproofos.operatoros.net')throw new Error('Use the canonical guarded SnapProofOS origin.');
  const fixtureIp='10.83.62.'+(20+retry);
  await page.context().route('**/*',route=>{
    const request=route.request(),url=new URL(request.url());
    if(!allowed.has(url.origin))return route.abort();
    return url.origin===auth&&url.pathname==='/api/auth/login'&&request.method()==='POST'
      ?route.continue({headers:{...request.headers(),'x-forwarded-for':fixtureIp}}):route.continue();
  });
  const email='phase32-'+randomUUID()+'@example.test';
  const password='Phase32-Disposable-Only-9!';
  const registration=await page.request.post(apiUrl+'/v1/auth/register',{
    maxRedirects:0,headers:{host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net',
      'x-forwarded-proto':'https','x-forwarded-for':'10.83.63.'+(20+retry)},
    data:{email,password,name:'Phase 32 Exact Host'},
  });
  expect(registration.status(),await registration.text()).toBe(202);
  const pg=new Client({connectionString:database.url});
  await pg.connect();
  try{
    const identity=await pg.query<{user_id:string;tenant_id:string}>('select id as user_id,current_tenant_id as tenant_id from users where email=$1',[email]);
    expect(identity.rows).toHaveLength(1);
    const owner=identity.rows[0];
    const module=await pg.query<{id:string}>("select id from modules where slug='snapproofos' and status='live' and archived_at is null");
    expect(module.rows).toHaveLength(1);
    // Exact synthetic manager access to SnapProofOS only, no subscription bypass.
    await pg.query("insert into tenant_modules(tenant_id,module_id,status,source,allow_all_members) values($1,$2,'enabled','admin',false)",[owner.tenant_id,module.rows[0].id]);
    await pg.query("insert into tenant_user_module_access(tenant_id,module_id,user_id,access_level) values($1,$2,$3,'manager')",
      [owner.tenant_id,module.rows[0].id,owner.user_id]);
  }finally{await pg.end();}
  await page.goto(target('/jobs'));
  await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
  expect(new URL(page.url()).searchParams.get('code_challenge_method')).toBe('S256');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(password);
  const [login]=await Promise.all([
    page.waitForResponse(response=>response.url()===auth+'/api/auth/login'&&response.request().method()==='POST'),
    page.getByTestId('button-login').click(),
  ]);
  expect(login.status(),'Real guarded exact-host login status').toBe(200);
  await expect(page).toHaveURL(target('/jobs'));
  const cookies=await page.context().cookies('https://snapproofos.operatoros.net');
  expect(cookies.find(cookie=>cookie.name==='operatoros_session')).toMatchObject({
    domain:'snapproofos.operatoros.net',httpOnly:true,secure:true,sameSite:'Lax',
  });
  expect(cookies.some(cookie=>cookie.name==='operatoros_session'&&cookie.domain==='.operatoros.net')).toBe(false);
}
async function showWorkspace(page:Page,section:string){
  const workspace=page.locator('#snapproofos-workspace');
  await expect(workspace).toBeVisible();
  await expect(workspace).toHaveAttribute('data-testid','snapproofos-'+section+'-route');
  await expect(workspace).toHaveAttribute('data-evidence','persisted-field-proof-and-private-evidence');
  await expect(workspace).toHaveAttribute('data-can-write','true');
  await expect(workspace).toHaveAttribute('data-can-manage','true');
  await expect(workspace.locator('#snapproofos-'+section)).toBeVisible();
  return workspace;
}
async function posted(page:Page,path:string,action:()=>Promise<void>){
  const [res]=await Promise.all([
    page.waitForResponse(res=>res.request().method()==='POST'&&new URL(res.url()).pathname==='/api/modules/snapproofos'+path),
    action(),
  ]);
  expect(res.status(),'Signed SnapProofOS POST '+path).toBe(201);
  return res.json();
}

test.describe('Phase 32 SnapProofOS field product contract',()=>{
  test.setTimeout(240_000);
  test('desktop tablet and mobile routes preserve field-console usability and accessibility',async({page},testInfo)=>{
    if(exactHost)await exactHostSession(page,testInfo.retry);
    else await establishParitySession(page.request);
    await page.emulateMedia({reducedMotion:'reduce',colorScheme:'dark'});
    for(const viewport of viewports){
      await page.setViewportSize({width:viewport.width,height:viewport.height});
      for(const section of routes){
        const url=target('/'+section);
        const navigation=await page.goto(url,{waitUntil:'domcontentloaded'});
        expect(navigation?.status(),section).toBe(200);
        await expect(page).toHaveURL(url);
        const console=await showWorkspace(page,section);
        await expect(console).not.toContainText(/coming soon|not implemented|placeholder action|fake report/i);
        expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth),
          `${viewport.name} /${section} overflow`).toBeLessThanOrEqual(1);
        await labelled(page);
      }
      await page.goto(target('/jobs'));
      await showWorkspace(page,'jobs');
      await page.screenshot({path:`test-results/playwright/snapproofos-phase32-${viewport.name}.png`,fullPage:true,animations:'disabled'});
    }
    const wholeJob='Synthetic Phase 32 field job '+randomUUID().slice(0,8);
    const jobPane=await showWorkspace(page,'jobs');
    await jobPane.getByLabel('Job title',{exact:true}).fill(wholeJob);
    const created=await posted(page,'/jobs',()=>jobPane.getByRole('button',{name:'Create job',exact:true}).click());
    expect(created.job.id).toMatch(/^[a-f0-9-]{36}$/);
    await expect(page).toHaveURL(target('/jobs/'+created.job.id));
    await expect(jobPane.getByRole('heading',{name:wholeJob,exact:true})).toBeVisible();

    await page.goto(target('/templates'));
    const templates=await showWorkspace(page,'templates');
    await templates.getByRole('button',{name:/Warranty repair/}).click();
    await expect(templates.getByText('Reported fault',{exact:true})).toBeVisible();
    const apply=templates.getByRole('button',{name:'Apply template',exact:true});
    await expect(apply).toBeDisabled();
    await templates.getByLabel('Job to update',{exact:true}).selectOption(created.job.id);
    const [applied]=await Promise.all([
      page.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname.endsWith('/jobs/'+created.job.id+'/apply-template')),
      apply.click(),
    ]);
    expect(applied.status()).toBe(200);
    expect(await applied.json()).toMatchObject({job:{id:created.job.id,jobType:'warranty_repair',sourceContext:{
      templateSections:[{key:'fault'},{key:'repair'},{key:'retest'}],
    }}});
    await expect(page).toHaveURL(target('/templates'));
    const confirmation = templates.getByRole('status').filter({hasText:'Guide attached'});
    await expect(confirmation).toContainText('Warranty repair');
    await expect(confirmation).toContainText(wholeJob);
    await expect(templates.getByRole('button',{name:'Already attached'})).toBeDisabled();

    await page.goto(target('/capture'));
    const capture=await showWorkspace(page,'capture');
    await capture.getByLabel('Job',{exact:true}).selectOption(created.job.id);
    await capture.getByText('What to capture for this job',{exact:true}).click();
    await expect(capture.getByTestId('snapproof-capture-guide').getByRole('region',{name:'Capture step evidence'}).getByText('Reported fault',{exact:true})).toBeVisible();
    await expect(capture.getByTestId('snapproof-capture-guide').getByRole('button',{name:'Capture for Reported fault',exact:true})).toBeVisible();

    await page.goto(target('/work'));
    const work=await showWorkspace(page,'work');
    await work.getByLabel('Job',{exact:true}).selectOption(created.job.id);
    const issue='Synthetic finding for the field report';
    await work.getByLabel('Issue',{exact:true}).fill(issue);
    await work.getByLabel('Cause',{exact:true}).fill('Disposable fixture inspection only');
    await work.getByRole('group',{name:'Finding category quick picks'}).getByRole('button',{name:'Electrical',exact:true}).click();
    await expect(work.getByLabel('Category (optional)')).toHaveValue('Electrical');
    const recommendation='Confirm synthetic fixture isolation before future work';
    await work.getByLabel('Recommendation',{exact:true}).fill(recommendation);
    const finding=await posted(page,'/jobs/'+created.job.id+'/findings',()=>work.getByRole('button',{name:'Add finding',exact:true}).click());
    expect(finding.finding).toMatchObject({caseId:created.job.id,status:'open',category:'Electrical',recommendation});
    await expect(work.getByRole('status').filter({hasText:'Exact open finding saved:'})).toContainText(finding.finding.id);
    await expect(work.getByText(issue,{exact:true})).toBeVisible();
    const guide=work.getByRole('region',{name:'Guided field note'});
    await guide.getByLabel('Field note quick pick').selectOption('blocker');
    await guide.getByLabel('Actual blocker').fill('Synthetic access blocked');
    await guide.getByLabel('Action already attempted').fill('Checked disposable entry');
    await guide.getByLabel('Next safe step or owner').fill('Await fixture contact');
    await guide.getByRole('button',{name:'Build editable internal note'}).click();
    const privateNote='Actual blocker: Synthetic access blocked\nAction already attempted: Checked disposable entry\nNext safe step or owner: Await fixture contact';
    await expect(work.getByLabel('Note',{exact:true})).toHaveValue(privateNote);
    await expect(work.getByLabel('Audience',{exact:true})).toHaveValue('internal');
    await expect(work.getByRole('button',{name:'Add note',exact:true})).toBeDisabled();
    await work.getByLabel('I reviewed this exact note and its audience.').check();
    const noteResult=await posted(page,'/jobs/'+created.job.id+'/notes',()=>work.getByRole('button',{name:'Add note',exact:true}).click());
    expect(noteResult.note).toMatchObject({caseId:created.job.id,body:privateNote,noteType:'internal',customerVisible:false});
    await expect(work.getByRole('status').filter({hasText:'Exact note saved:'})).toContainText(noteResult.note.id);


    await page.goto(target('/costs'));
    const costs=await showWorkspace(page,'costs');
    await costs.getByLabel('Job',{exact:true}).selectOption(created.job.id);
    await costs.getByLabel('Part',{exact:true}).fill('Synthetic material');
    await costs.getByLabel('Part number (optional)').fill('FIXTURE-1');
    await costs.getByLabel('Quantity',{exact:true}).fill('1.25');
    await costs.getByLabel('Internal unit cost (USD)').fill('4.10');
    await costs.getByLabel('Unit price',{exact:true}).fill('12.35');
    const part=await posted(page,'/jobs/'+created.job.id+'/parts',()=>costs.getByRole('button',{name:'Add part',exact:true}).click());
    expect(part.part).toMatchObject({caseId:created.job.id,name:'Synthetic material',partNumber:'FIXTURE-1'});
    expect(Number(part.part.totalPriceCents)).toBe(1544);await expect(costs.getByRole('status').filter({hasText:'Exact part recorded:'})).toBeVisible();
    await costs.getByLabel('Labor description',{exact:true}).fill('Synthetic field time');
    await costs.getByLabel('Actual work date (optional)').fill('2026-12-28');
    await costs.getByLabel('Record this as my own labor').check();
    await costs.getByRole('button',{name:'0.25 hours',exact:true}).click();
    await costs.getByLabel('Hourly rate',{exact:true}).fill('80.00');
    const labor=await posted(page,'/jobs/'+created.job.id+'/labor',()=>costs.getByRole('button',{name:'Add labor',exact:true}).click());
    expect(labor.labor).toMatchObject({caseId:created.job.id,description:'Synthetic field time'});expect(Number(labor.labor.totalCents)).toBe(2000);
    expect(labor.labor.technicianUserId).toBe(labor.labor.createdByUserId);await expect(costs.getByRole('status').filter({hasText:'Exact labor recorded:'})).toBeVisible();
    await page.goto(target('/reports'));
    const reports=await showWorkspace(page,'reports');
    const namedDraft='Synthetic technical evidence summary';
    await reports.getByLabel('Draft report title',{exact:true}).fill(namedDraft);
    await reports.getByLabel('Report type',{exact:true}).selectOption('technical_summary');
    await reports.getByLabel('Report tone',{exact:true}).selectOption('technical');
    const result=await posted(page,'/reports/generate',()=>reports.getByRole('button',{name:'Generate draft report',exact:true}).click());
    expect(result.report).toMatchObject({caseId:created.job.id,status:'draft',title:namedDraft,reportType:'technical_summary',tone:'technical'});
    await expect(reports.getByRole('status').filter({hasText:'Saved exact private draft:'})).toBeVisible();
    expect(result.report.contentHash).toMatch(/^[a-f0-9]{64}$/);
    const reportPath=target('/reports/'+result.report.id);
    await page.goto(reportPath);
    await expect(page).toHaveURL(reportPath);
    const persisted=await showWorkspace(page,'reports');
    const current=persisted.locator('#snapproof-field-report-'+result.report.id);
    await expect(current).toHaveAttribute('aria-current','true');
    await expect(current.getByRole('heading',{name:result.report.title,exact:true})).toBeVisible();
    const preview=current.getByRole('region',{name:'Private saved report review'});
    await preview.getByRole('button',{name:'Load exact saved report preview'}).click();
    await expect(preview.getByRole('status')).toContainText('Private saved report snapshot loaded');
    await expect(preview).toContainText(issue);
    await expect(preview).toContainText(recommendation);
    await expect(preview).toContainText('Synthetic material');
    await expect(preview).toContainText('Synthetic field time');
    await expect(preview).toContainText('$35.44');
    await expect(preview).toContainText('Electrical');
    await expect(preview).not.toContainText('Synthetic access blocked');
    await expect(preview.getByText(result.report.contentHash,{exact:true})).toBeVisible();
    await expect(preview.getByRole('button',{name:'Record exact report review decision'})).toHaveCount(0);
    const handoff=preview.getByRole('region',{name:'Private delivery draft'});
    await handoff.getByRole('button',{name:'Prepare internal handoff note'}).click();
    await expect(handoff.getByLabel('Internal handoff draft')).toHaveValue(new RegExp(result.report.contentHash));
    await expect(handoff.getByRole('button',{name:'Prepare customer cover note'})).toHaveCount(0);
    const saveDraft=handoff.getByRole('button',{name:'Download private text draft'});
    await expect(saveDraft).toBeDisabled();
    await handoff.getByLabel('I checked this draft and will verify any recipient and accompanying file separately.').check();
    const [draftDownload]=await Promise.all([page.waitForEvent('download'),saveDraft.click()]);
    expect(draftDownload.suggestedFilename()).toBe('snapproof-'+result.report.id+'-r'+result.report.version+'-internal-draft.txt');
    await expect(preview.getByRole('status')).toContainText('No message, attachment or report was sent.');

    await preview.getByLabel('I checked this exact saved report for independent review.').check();
    const [submitted]=await Promise.all([page.waitForResponse(res=>res.request().method()==='POST'&&new URL(res.url()).pathname.endsWith('/reports/'+result.report.id+'/submit')),current.getByRole('button',{name:'Submit for review',exact:true}).click()]);
    expect(submitted.status()).toBe(200);expect(await submitted.json()).toMatchObject({id:result.report.id,contentHash:result.report.contentHash,version:result.report.version+1,status:'in_review',replayed:false,submissionReceiptId:expect.any(String),requestId:expect.any(String)});
    await expect(current.getByText('Report submitted for review', {exact:false})).toBeVisible();
    const queue=persisted.getByRole('region',{name:'Manager report review across jobs'});await queue.getByRole('button',{name:'Open report review work'}).click();await queue.getByRole('button',{name:'Load current submitted field reports'}).click();await queue.getByRole('button',{name:'Review exact report: '+result.report.title}).click();
    const managerPreview=queue.getByRole('region',{name:'Private saved report review'});await managerPreview.getByRole('button',{name:'Load exact saved report preview'}).click();await expect(managerPreview.getByRole('status')).toContainText('Private saved report snapshot loaded');
    const approveExactOption = managerPreview.getByRole('option',{name:'Approve exact report'});
    await expect(approveExactOption).toHaveJSProperty('disabled',true);
    await expect(approveExactOption).toHaveAttribute('disabled','');
    await expect(managerPreview).toContainText(issue);
    await managerPreview.getByLabel('Review decision note').fill('Synthetic reviewer requested corrected evidence.');
    await managerPreview.getByLabel('I reviewed this exact saved report revision and checked the native evidence separately.').check();
    const [decision]=await Promise.all([page.waitForResponse(res=>res.request().method()==='POST'&&new URL(res.url()).pathname.endsWith('/reports/'+result.report.id+'/decision')),managerPreview.getByRole('button',{name:'Record exact report review decision'}).click()]);
    expect(decision.status()).toBe(200);expect(await decision.json()).toMatchObject({id:result.report.id,caseId:created.job.id,status:'rejected',version:result.report.version+2,contentHash:result.report.contentHash,decisionReceipt:{id:expect.any(String),requestId:expect.any(String),custodyEventId:expect.any(String),status:'rejected'},replayed:false});await expect(queue.getByRole('status')).toContainText('Original manager report decision confirmed');
    await expect(current.getByText('rejected',{exact:true})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    // No real customer, photo, attachment upload, send, share or provider operation.
  });
});
