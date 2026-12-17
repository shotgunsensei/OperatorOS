import {expect,test,type Page} from '@playwright/test';
import {createHash,randomInt,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';
const {Client}=createRequire(import.meta.url)('pg') as {Client:new(options:{connectionString:string})=>{
  connect():Promise<void>;end():Promise<void>;
  query<T=unknown>(sql:string,parameters:unknown[]):Promise<{rows:T[];rowCount:number|null}>;
}};

const slug='permit-warranty';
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

async function json<T>(page:Page,tenant:string,path:string,method:'GET'|'POST'|'PATCH'='GET',body?:object) {
  const result=await page.evaluate(async({tenant,path,method,body})=>{
    const response=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
      headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
    return {status:response.status,text:await response.text(),cache:response.headers.get('cache-control')};
  },{tenant,path,method,body});
  expect(result.status,result.text).toBe(method==='POST'?201:200);
  return {data:JSON.parse(result.text) as T,cache:result.cache};
}
type Permit={id:string;title:string;status:string;version:number;data:{authority:string;number:string;note:string;projectId:string;nextDate:string}};
type Desk={packets:Array<{id:string;serial:number;recordedAt:string;digest:string;manifest:Record<string,unknown>;
  receipt:null|{packetId:string;packetDigest:string;externalReference:string;recordedBy:string;submittedOn:string;method:string}}>};

test('Permit exact-host signed manager verifies readiness and logs an actual reference without changing authority status',async({page,context,request},testInfo)=>{
  test.setTimeout(90_000);
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const allowed=new Set([rootUrl,app,auth]);
  // Guarded local TLS edge only: give this independent browser fixture its own
  // synthetic client IP for the real sign-in. Do not relax or reset throttles.
  const browserIp='10.83.52.'+(10+testInfo.retry);
  await context.route('**/*',route=>{
    const request=route.request(),url=new URL(request.url());
    if(!allowed.has(url.origin))return route.abort();
    if(url.origin===auth&&url.pathname==='/api/auth/login'&&request.method()==='POST')
      return route.continue({headers:{...request.headers(),'x-forwarded-for':browserIp}});
    return route.continue();
  });
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  const suffix=randomUUID().slice(0,12);
  const email='permit-readiness-'+suffix+'@example.test';
  const password='Disposable-Permit-Readiness-94!';
  const authorityReference='SYN-RECEIPT-'+suffix;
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

    await page.goto(rootUrl+'/app');
    await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
    expect(new URL(page.url()).searchParams.get('code_challenge_method')).toBe('S256');
    await page.getByTestId('input-email').fill(email);
    await page.getByTestId('input-password').fill(password);
    const [login]=await Promise.all([
      page.waitForResponse(response=>response.url()===auth+'/api/auth/login'&&response.request().method()==='POST'),
      page.getByTestId('button-login').click(),
    ]);
    const loginCode=login.ok()?undefined:(await login.json().catch(()=>null))?.code;
    expect(login.status(), 'Real exact-host login status ('+(loginCode??'no API error code')+')').toBe(200);
    await expect(page).toHaveURL(/^https:\/\/app\.operatoros\.net\//);
    await expect.poll(async()=>(await context.cookies(app)).find(cookie=>cookie.name==='operatoros_session'))
      .toMatchObject({domain:'app.operatoros.net',secure:true,httpOnly:true,sameSite:'Lax'});
    // /sso can set the HttpOnly cookie and scrub the code before it leaves the
    // callback document. Do not begin a seed write while that document is navigating.
    await expect(page).toHaveURL(app+'/');
    await page.waitForLoadState('domcontentloaded');
    const identityProof=await json<{user:{id:string;email:string}}>(page,tenant,'/api/auth/me');
    expect(identityProof.data.user).toMatchObject({id:manager.id,email});
    await expect(page).toHaveURL(app+'/');
    expect(new URL(page.url()).searchParams.has('code')).toBe(false);

    const date=new Date(Date.now()+14*86_400_000).toISOString().slice(0,10);
    const job=await json<{id:string}>(page,tenant,operations,'POST',{kind:'project',title:'Synthetic permit readiness job',
      data:{site:'Synthetic north worksite',owner:'Synthetic client',targetDate:date}});
    const opened=await json<Permit>(page,tenant,operations,'POST',{kind:'permit',title:'Synthetic building permit',
      data:{projectId:job.data.id,authority:'Synthetic County Permit Office',number:'',nextDate:date,note:'Authority status baseline'}});
    const permit=opened.data;
    expect(permit.status).toBe('pending');
    const listing=await json<{capabilities:{manager:boolean};records:Permit[]}>(page,tenant,operations);
    expect(listing.data.capabilities.manager).toBe(true);
    expect(listing.data.records.find(row=>row.id===permit.id)).toEqual(permit);

    await page.goto(app+workspace);
    await expect(page).toHaveURL(app+workspace);
    await expect(page.getByRole('heading',{name:'Project Control Desk'})).toBeVisible();
    const permitCard=page.locator('article').filter({has:page.getByRole('heading',{name:'Synthetic building permit',exact:true})});
    await expect(permitCard.getByText('Pending',{exact:true})).toBeVisible();
    await permitCard.getByRole('button',{name:'Jurisdiction packet and receipts'}).click();
    const panel=permitCard.getByRole('region',{name:'Jurisdiction submission desk'});
    const packetPath='/api/modules/'+slug+'/projects/'+job.data.id+'/permits/'+permit.id+'/submission-packets';

    await panel.getByLabel('Document 1 label',{exact:true}).fill('Site diagram');
    await panel.getByRole('button',{name:'Add required document'}).click();
    await panel.getByLabel('Document 2 label',{exact:true}).fill('Inspection scope');
    await panel.getByLabel('Document 2 reference',{exact:true}).fill('SYN-SCOPE-1');
    await panel.getByRole('button',{name:'Save document checklist'}).click();
    await expect(panel.getByText('Missing required references: Site diagram')).toBeVisible();
    await expect(panel.getByRole('button',{name:'Mark packet internally ready'})).toHaveCount(0);

    await panel.getByLabel('Document 1 reference',{exact:true}).fill('SYN-DIAGRAM-1');
    await panel.getByRole('button',{name:'Save document checklist'}).click();
    const freeze=panel.getByRole('button',{name:'Mark packet internally ready'});
    await expect(freeze).toBeDisabled();
    await panel.getByRole('checkbox',{name:/I reviewed this exact required-reference/}).check();
    const [frozen]=await Promise.all([page.waitForResponse(res=>new URL(res.url()).pathname===packetPath+'/ready'&&res.request().method()==='POST'),freeze.click()]);
    expect(frozen.status()).toBe(201);
    await expect(panel.getByText('Packet marked internally ready. Nothing was submitted.')).toBeVisible();
    const index=await json<Desk>(page,tenant,packetPath);
    expect(index.cache).toContain('no-store');
    expect(index.data.packets).toHaveLength(1);
    const packet=index.data.packets[0];
    expect(packet).toMatchObject({serial:1,receipt:null,manifest:{projectId:job.data.id,permitId:permit.id,
      recordedBy:manager.id,requirements:[{label:'Site diagram',reference:'SYN-DIAGRAM-1'},{label:'Inspection scope',reference:'SYN-SCOPE-1'}]}});
    const [readyDownload]=await Promise.all([page.waitForEvent('download'),
      panel.getByRole('button',{name:'Download verified readiness manifest'}).click()]);
    expect(readyDownload.suggestedFilename()).toBe('permit-readiness-v1.json');
    const bytes=await readFile((await readyDownload.path())!);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(packet.digest);
    expect(JSON.parse(bytes.toString('utf8'))).toEqual(packet.manifest);

    const today=packet.recordedAt.slice(0,10);
    await panel.getByLabel('Authority receipt reference',{exact:true}).fill(authorityReference);
    await panel.getByLabel('Actual submission date',{exact:true}).fill(today);
    const record=panel.getByRole('button',{name:'Record actual submission receipt'});
    await expect(record).toBeDisabled();
    // The reference is a deliberately fictional record of an outside action.
    // The UI must store it without performing or simulating any regulator action.
    await panel.getByRole('checkbox',{name:/I already submitted this exact version/}).check();
    const [logged]=await Promise.all([page.waitForResponse(res=>new URL(res.url()).pathname===packetPath+'/'+packet.id+'/receipt'
      &&res.request().method()==='POST'),record.click()]);
    expect(logged.status()).toBe(201);
    await expect(panel.getByText('Actual submission recorded: '+today+' · '+authorityReference)).toBeVisible();
    await expect(permitCard.getByText('Pending',{exact:true})).toBeVisible();

    await page.reload({waitUntil:'domcontentloaded'});
    await permitCard.getByRole('button',{name:'Jurisdiction packet and receipts'}).click();
    await panel.getByRole('button',{name:'Version 1 · Receipt recorded'}).click();
    await expect(panel.getByText('Actual submission recorded: '+today+' · '+authorityReference)).toBeVisible();
    const persisted=await json<Desk>(page,tenant,packetPath);
    expect(persisted.data.packets).toHaveLength(1);
    expect(persisted.data.packets[0]).toMatchObject({digest:packet.digest,manifest:packet.manifest,
      receipt:{packetId:packet.id,packetDigest:packet.digest,externalReference:authorityReference,recordedBy:manager.id,submittedOn:today,method:'authority_portal'}});
    const updated=await json<{records:Permit[]}>(page,tenant,operations);
    expect(updated.data.records.find(row=>row.id===permit.id)).toEqual(permit);
    const day=(n:number)=>new Date(Date.now()+n*86_400_000).toISOString().slice(0,10);
    const initial=day(3),replacement=day(5),priorRef='SYN-AUTHORITY-ATTEMPT';
    const inspection=await json<{id:string;version:number}>(page,tenant,operations,'POST',{
      kind:'inspection',title:'Synthetic structural check',data:{permitId:permit.id,date:initial,inspector:'',result:''},
    });
    await json<{id:string}>(page,tenant,operations,'POST',{kind:'inspection_attempt',title:'Synthetic prior visit',
      data:{inspectionId:inspection.data.id,occurred:day(-1),inspector:'Synthetic reviewer',
        outcome:'corrections_required',findings:'Synthetic crew recheck needed.',correctionDue:day(1),reference:priorRef}});
    await page.reload({waitUntil:'domcontentloaded'});
    const card=page.locator('article').filter({hasText:'Synthetic structural check'});
    const schedule=card.locator('details').filter({has:page.getByText('Internal inspection schedule and move history',{exact:true})});
    await schedule.getByText('Internal inspection schedule and move history',{exact:true}).click();
    await expect(schedule.getByText('Current internal date: '+initial,{exact:true})).toBeVisible();
    await expect(schedule.getByText(new RegExp('Most recent authority attempt already on file:.*'+priorRef))).toBeVisible();
    await schedule.getByLabel('New internal inspection date').fill(replacement);
    await schedule.getByLabel('Reason for moving the slot').fill('Synthetic crew became unavailable.');
    await schedule.getByRole('checkbox',{name:/I reviewed the existing date and authority reference/}).check();
    await schedule.getByRole('button',{name:'Move internal inspection slot',exact:true}).click();
    await expect(schedule.getByText('Internal slot moved to '+replacement+'. No authority booking or notice was created.',{exact:true})).toBeVisible();
    await expect(schedule.getByText('Current internal date: '+replacement,{exact:true})).toBeVisible();
    await expect(schedule.getByText(new RegExp('Preserved authority record: '+priorRef))).toBeVisible();
    const afterMove=await json<{records:Permit[]}>(page,tenant,operations);
    expect(afterMove.data.records.find(row=>row.id===permit.id)).toEqual(permit);
    type Versioned={id:string;version:number};
    const estimate=(await json<Versioned>(page,tenant,operations,'POST',{kind:'job_estimate',title:'Synthetic accepted comparison baseline',
      data:{projectId:job.data.id,scope:'Synthetic scope only',laborCents:'65000',materialCents:'25000',allowanceCents:'10000',
        validThrough:day(7),presentedOn:'',decidedOn:'',decisionBy:'',approvalRef:''}})).data;
    const shown=(await json<Versioned>(page,tenant,operations+'/'+estimate.id,'PATCH',{expectedVersion:estimate.version,
      status:'presented',data:{presentedOn:today}})).data;
    await json<Versioned>(page,tenant,operations+'/'+estimate.id,'PATCH',{expectedVersion:shown.version,status:'accepted',
      data:{decidedOn:today,decisionBy:'Synthetic external approver',approvalRef:'SYN-ACCEPTED-COMPARE'}});
    const drafted=(await json<Versioned>(page,tenant,operations,'POST',{kind:'change_order_plan',title:'Synthetic ready comparison proposal',
      data:{estimateId:estimate.id,scope:'Synthetic documented scope change',costDeltaCents:'12550',scheduleDeltaDays:'2',reason:'Synthetic evidence'}})).data;
    await json<Versioned>(page,tenant,operations+'/'+drafted.id,'PATCH',{expectedVersion:drafted.version,status:'ready_for_review'});
    await page.reload({waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:'Job estimates',exact:true}).click();
    const cost=page.getByRole('region',{name:'Accepted estimate cost controls',exact:true});
    await page.getByRole('button',{name:'Estimate vs trade costs',exact:true}).click();
    await cost.getByText('Compare and record written change approval',{exact:true}).click();
    const proposalChoice=cost.getByRole('combobox',{name:'Exact change-order proposal',exact:true});
    await expect(proposalChoice).toBeVisible();
    await proposalChoice.selectOption({label:'Synthetic ready comparison proposal'});
    await expect(proposalChoice).toHaveValue(drafted.id);
    const comparison=cost.getByRole('region',{name:'Exact change comparison',exact:true});
    await expect(comparison.getByText('$1,000.00',{exact:true})).toBeVisible();
    await expect(comparison.getByText('$1,125.50',{exact:true})).toBeVisible();
    await expect(comparison.getByText('None on file',{exact:true})).toBeVisible();
    await expect(comparison.getByText(/SYN-ACCEPTED-COMPARE/)).toBeVisible();
    const approve=comparison.getByRole('button',{name:'Record written approval',exact:true});
    await expect(approve).toBeDisabled();
    await comparison.getByLabel('External approver name',{exact:true}).fill('Synthetic external approver');
    await comparison.getByLabel('Written approval reference',{exact:true}).fill('SYN-WRITTEN-COMPARE');
    await comparison.getByLabel('Approval date',{exact:true}).fill(today);
    await comparison.getByRole('checkbox',{name:/I reviewed the exact comparison/}).check();
    await approve.click();
    await expect(cost.getByText('Written approval recorded against the exact compared figures.',{exact:true})).toBeVisible();
    await expect(cost.getByText(/Recorded authorized total: \$1,000.00 → \$1,125.50/)).toBeVisible();
    await expect(cost.getByText(/SYN-WRITTEN-COMPARE/)).toBeVisible();
    expect((await json<{records:Permit[]}>(page,tenant,operations)).data.records.find(row=>row.id===permit.id)).toEqual(permit);
    const crew=(title:string)=>json<Versioned>(page,tenant,operations,'POST',{kind:'crew_milestone',title,data:{
      projectId:job.data.id,crew:'Synthetic electrical crew',workArea:'North bay',start:day(8),due:day(12),
      blocker:'',completed:'',completionNote:'',proofRef:'',
    }});
    const occupiedCrew=(await crew('Recorded occupied milestone')).data;
    const proposedCrew=(await crew('Exact proposed milestone')).data;
    const predecessor=(await json<Versioned>(page,tenant,operations,'POST',{kind:'crew_milestone',title:'Earlier structural proof',
      data:{projectId:job.data.id,crew:'Synthetic structural crew',workArea:'North bay',start:day(-4),due:day(-3),
        blocker:'',completed:'',completionNote:'',proofRef:''},
    })).data;
    const crewPath='/api/modules/'+slug+'/projects/'+job.data.id+'/crew-dispatch';
    const occupied=(await json<{appointment:Versioned}>(page,tenant,crewPath,'POST',{
      requestId:randomUUID(),milestoneId:occupiedCrew.id,assigneeId:manager.id,startsAt:day(9)+'T13:00:00.000Z',
      endsAt:day(9)+'T15:00:00.000Z',assignmentNote:'Synthetic internal work',
    })).data.appointment;
    await page.reload({waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:'Crew milestones',exact:true}).click();
    const board=page.getByRole('region',{name:'Crew dispatch board',exact:true});
    await board.getByText('Schedule a crew appointment',{exact:true}).click();
    await board.getByRole('combobox',{name:/^Open crew milestone/}).selectOption(proposedCrew.id);
    await board.getByRole('combobox',{name:/^Assigned worker/}).selectOption(manager.id);
    const localField=(iso:string)=>page.evaluate(value=>{
      const d=new Date(value);const local=new Date(d.getTime()-d.getTimezoneOffset()*60_000);return local.toISOString().slice(0,16);
    },iso);
    await board.getByLabel('Local start time',{exact:true}).fill(await localField(day(9)+'T14:00:00.000Z'));
    await board.getByLabel('Local end time',{exact:true}).fill(await localField(day(9)+'T16:00:00.000Z'));
    const agendaDate=board.getByLabel('Crew agenda date',{exact:true});
    const occupiedLabel=board.getByRole('heading',{name:/Recorded occupied milestone/});
    await agendaDate.fill((await localField(day(9)+'T13:00:00.000Z')).slice(0,10));
    await expect(occupiedLabel).toBeVisible();
    await board.getByRole('button',{name:'Next day',exact:true}).click();
    await expect(occupiedLabel).toHaveCount(0);
    await expect(board.getByText('No verified loaded crew appointments overlap this day.')).toBeVisible();
    await board.getByRole('button',{name:'All loaded appointments',exact:true}).click();
    await expect(occupiedLabel).toBeVisible();
    await expect(board.getByLabel('Local start time',{exact:true})).toHaveValue(await localField(day(9)+'T14:00:00.000Z'));
    const [crewWindow]=await Promise.all([page.waitForResponse(res=>new URL(res.url()).pathname===crewPath+'/preflight'),
      board.getByRole('button',{name:'Check worker and window',exact:true}).click()]);
    expect(crewWindow.status()).toBe(200);
    expect(crewWindow.headers()['cache-control']).toContain('no-store');
    expect(await crewWindow.json()).toMatchObject({windowStatus:'recorded_overlap',overlaps:[{id:occupied.id,kind:'crew'}]});
    const checkWindow=board.getByRole('region',{name:'Crew window preflight',exact:true});
    await expect(checkWindow).toContainText('Official authority appointment and inspection dependencies are unverified. No time was reserved or changed.');
    await board.getByLabel('Local start time',{exact:true}).fill(await localField(day(9)+'T15:00:00.000Z'));
    await expect(checkWindow).toHaveCount(0);
    expect((await json<{appointments:Versioned[]}>(page,tenant,crewPath)).data.appointments).toEqual([
      expect.objectContaining({id:occupied.id,version:occupied.version}),
    ]);

    await board.getByText('Internal milestone predecessors',{exact:true}).click();
    await board.getByRole('combobox',{name:/^Dependent milestone/}).selectOption(proposedCrew.id);
    await board.getByRole('combobox',{name:/^Earlier predecessor milestone/}).selectOption(predecessor.id);
    await board.getByLabel('Manager reason',{exact:true}).fill('Verify structural proof before the next scoped crew confirmation.');
    const dependency=crewPath+'/dependencies';
    const [linked]=await Promise.all([page.waitForResponse(res=>new URL(res.url()).pathname===dependency&&res.request().method()==='POST'),
      board.getByRole('button',{name:'Save exact milestone prerequisite'}).click()]);
    expect(linked.status(),await linked.text()).toBe(201);
    const confirmedLink=await linked.json();
    expect(confirmedLink.link.data).toMatchObject({milestoneId:proposedCrew.id,predecessorId:predecessor.id,predecessorVersion:predecessor.version});
    await expect(board.getByText('Worker confirmation blocked until predecessor is completed',{exact:false})).toBeVisible();
    const started=(await json<Versioned>(page,tenant,operations+'/'+predecessor.id,'PATCH',{
      expectedVersion:predecessor.version,status:'in_progress',
    })).data;
    await json<Versioned>(page,tenant,operations+'/'+predecessor.id,'PATCH',{
      expectedVersion:started.version,status:'complete',
      data:{completed:day(-3),completionNote:'Verified synthetic earlier field work.',proofRef:'SYN-CREW-PREREQ'},
    });
    await board.getByRole('button',{name:'Reload milestone readiness'}).click();
    await expect(board.getByText('Recorded predecessor completion verified',{exact:false})).toBeVisible();
    expect((await json<{appointments:Versioned[]}>(page,tenant,crewPath)).data.appointments).toEqual([
      expect.objectContaining({id:occupied.id,version:occupied.version}),
    ]);

    const warrantyJob=(await json<Versioned>(page,tenant,operations,'POST',{kind:'project',title:'Synthetic warranty evidence job',
      data:{site:'Independent synthetic site',owner:'Synthetic project lead',targetDate:day(14)}})).data;
    const turnover=(await json<Versioned>(page,tenant,operations,'POST',{kind:'closeout',title:'Referenced equipment sign-off',
      data:{projectId:warrantyJob.id,due:day(9),signedBy:'',note:'SYN-INSTALL-REF'}})).data;
    await json<Versioned>(page,tenant,operations+'/'+turnover.id,'PATCH',{
      status:'signed',expectedVersion:turnover.version,data:{signedBy:'Synthetic installation reviewer'},
    });
    const warrantyBase='/api/modules/'+slug+'/projects/'+warrantyJob.id;
    const preview=await json<{sourceSha256:string;expectedVersion:number}>(page,tenant,warrantyBase+'/closeout-packets/review');
    const sealed=(await json<{packet:{id:string;digest:string}}>(page,tenant,warrantyBase+'/closeout-packets','POST',{
      requestId:randomUUID(),expectedVersion:preview.data.expectedVersion,expectedSourceSha256:preview.data.sourceSha256,
    })).data.packet;
    const asset=(await json<{edition:Versioned}>(page,tenant,warrantyBase+'/equipment-warranty-register','POST',{
      requestId:randomUUID(),expectedVersion:0,assetTag:'SYNTH-AHU-17',equipment:'Synthetic air handler',warrantyReference:'SYN-WRITTEN-REF',
      startsOn:day(1),endsOn:day(300),sourceId:sealed.id,sourceSha256:sealed.digest,reviewNote:'Reviewed synthetic installation and written terms.',
    })).data.edition;
    const callback=(await json<Versioned>(page,tenant,operations,'POST',{kind:'warranty',title:'Synthetic exact warranty review callback',
      data:{projectId:warrantyJob.id,reported:day(3),due:day(10),contact:'Synthetic contact not in evidence',note:'Synthetic note not in evidence',resolution:''},
    })).data;
    await page.reload({waitUntil:'domcontentloaded'});
    await page.getByRole('combobox',{name:/^Current project/}).selectOption(warrantyJob.id);
    await page.getByRole('button',{name:'Warranty callbacks',exact:true}).click();
    const callbackCard=page.locator('article').filter({has:page.getByRole('heading',{name:'Synthetic exact warranty review callback',exact:true})});
    const evidencePath=warrantyBase+'/warranty/'+callback.id+'/evidence-review';
    await callbackCard.getByText('Review warranty evidence for this callback',{exact:true}).click();
    await callbackCard.getByRole('combobox',{name:/^Current equipment edition/}).selectOption(asset.id);
    await callbackCard.getByRole('combobox',{name:/^Referenced turnover entry/}).selectOption(turnover.id);
    const exact=callbackCard.getByRole('region',{name:'Exact claim evidence',exact:true});
    await expect(exact).toContainText('Eligibility is not determined');
    await expect(exact).toContainText('SYN-INSTALL-REF');
    await expect(exact.getByText(/Synthetic contact not in evidence|Synthetic note not in evidence/)).toHaveCount(0);
    await exact.getByRole('combobox',{name:/^Internal evidence decision/}).selectOption('ready_for_manual_review');
    await exact.getByLabel('Internal review reason',{exact:true}).fill('Exact written dates and signed installation were checked. Legal review remains separate.');
    await exact.getByRole('checkbox',{name:/I checked that the selected turnover entry applies/}).check();
    const [evidenceWrite]=await Promise.all([page.waitForResponse(response=>new URL(response.url()).pathname===evidencePath&&response.request().method()==='POST'),
      exact.getByRole('button',{name:'Save exact evidence review',exact:true}).click()]);
    expect(evidenceWrite.status(),await evidenceWrite.text()).toBe(201);
    expect(await evidenceWrite.json()).toMatchObject({review:{legalCoverageDetermined:false,decision:'ready_for_manual_review',
      snapshot:{claim:{id:callback.id,version:callback.version},asset:{id:asset.id},installation:{entryId:turnover.id}}}});
    await expect(callbackCard).toContainText('Coverage, dispatch and payments are unchanged.');
    const stillOriginal=(await json<{records:Versioned[]}>(page,tenant,operations)).data.records.find(row=>row.id===callback.id);
    expect(stillOriginal).toMatchObject({status:'reported',version:callback.version});
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  } finally {
    try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}
    finally{await pg.end();}
  }
});
