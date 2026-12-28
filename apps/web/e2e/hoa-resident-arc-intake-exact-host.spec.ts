import {expect,test,type Page} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {signInToExactAppRoot} from './exact-host-sso';
import {hoaResidentRouteHarness} from './hoa-resident-route-harness';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';

const slug='hoa-property-management',app='https://app.operatoros.net',auth='https://auth.operatoros.net';
const workspace='/app/apps/'+slug;
const base='/api/modules/'+slug+'/resident-architectural-intake';
const ops='/api/modules/'+slug+'/industry-operations';
const privateCases='/api/modules/'+slug+'/private-cases';
const arc='/api/modules/'+slug+'/architectural-review';
async function api(page:Page,tenant:string,path:string,method='GET',body?:object){
 return page.evaluate(async ({tenant,path,method,body})=>{
  const response=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
   headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  return {status:response.status,body:await response.json(),cache:response.headers.get('cache-control')};
 },{tenant,path,method,body});
}
test('Signed resident request: current-unit intake, exact manager forwarding and revocation without approval or duplicate writes',async({page,request,browser,context})=>{
 test.setTimeout(240_000);
 const {database,apiUrl,rootUrl,webUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
 const tenant=process.env.OPERATOROS_HOA_ARC_RESIDENT_INTAKE_PILOT_TENANT_ID;
 expect(tenant).toMatch(/^[a-f0-9-]{36}$/);if(!tenant)throw Error('Dedicated pilot tenant required');
 expect(process.env.OPERATOROS_HOA_ARC_RESIDENT_INTAKE_ENABLED).toBe('1');
 const emails=['manager','resident','neighbor','reviewer'].map(n=>'hoa-arc-intake-'+n+'-'+randomUUID()+'@example.test');
 const password='Synthetic-Arc-Intake-108!'+randomUUID();
 const pg=new Client({connectionString:database.url});
 const residentContext=await browser.newContext({viewport:{width:390,height:844},ignoreHTTPSErrors:true,serviceWorkers:'block'});
 const neighborContext=await browser.newContext({viewport:{width:390,height:844},ignoreHTTPSErrors:true,serviceWorkers:'block'});
 const reviewerContext=await browser.newContext({viewport:{width:1440,height:900},ignoreHTTPSErrors:true,serviceWorkers:'block'});
 let promoted:string|undefined,connected=false;
 try{
  const permitted=new Set([rootUrl,auth,app]);
  const addresses=['10.83.85.41','10.83.85.42','10.83.85.43','10.83.85.44'];
  const [managerTraffic,residentTraffic]=await Promise.all([context,residentContext,neighborContext,reviewerContext].map((c,i)=>hoaResidentRouteHarness(c,permitted,addresses[i])));
  for(const [i,email] of emails.entries()){
   const response=await request.post(apiUrl+'/v1/auth/register',{headers:{host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net',
    'x-forwarded-proto':'https','x-forwarded-for':addresses[i]},data:{email,password,name:'Synthetic architectural intake '+i}});
   expect(response.status(),await response.text()).toBe(202);
  }
  await pg.connect();connected=true;
  const identities=await pg.query<{id:string;email:string;home:string}>('SELECT id,email,current_tenant_id AS home FROM users WHERE email=ANY($1)',[emails]);
  expect(identities.rows).toHaveLength(4);
  const [manager,resident,neighbor,reviewer]=emails.map(email=>identities.rows.find(r=>r.email===email)!);
  const modules=await pg.query<{id:string;status:string}>('SELECT id,status FROM modules WHERE slug=$1 AND base_url=$2 AND archived_at IS NULL',[slug,workspace]);
  expect(modules.rows).toHaveLength(1);const mod=modules.rows[0];
  if(mod.status==='coming_soon'){
   const result=await pg.query<{id:string}>("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon' RETURNING id",[mod.id]);
   promoted=result.rows[0]?.id;expect(promoted).toBe(mod.id);
  }else expect(['live','active','beta']).toContain(mod.status);
  await pg.query("INSERT INTO tenants(id,name,slug,type,owner_user_id,status) VALUES($1,'Synthetic association',$2,'company',$3,'active')",[tenant,'hoa-arc-fixture-'+tenant,manager.id]);
  await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES($1,$2,'owner'),($1,$3,'member'),($1,$4,'member'),($1,$5,'admin')",[tenant,manager.id,resident.id,neighbor.id,reviewer.id]);
  await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id=ANY($2)',[tenant,[manager.id,resident.id,neighbor.id,reviewer.id]]);
  await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES($1,$2,'enabled','admin',true)",[tenant,mod.id]);
  await page.setViewportSize({width:1440,height:900});await signInToExactAppRoot(page,rootUrl,emails[0],password);
  async function unit(name:string){
   const result=await api(page,tenant,ops,'POST',{kind:'unit',status:'active',title:name,data:{propertyName:'Synthetic property',unitCode:name}});
   expect(result.status,JSON.stringify(result.body)).toBe(201);return result.body as {id:string;version:number};
  }
  const first=await unit('OWN-1'),others=await unit('OTHER-2');
  const grant=(u:string,person:string,active:boolean)=>api(page,tenant,privateCases+'/residency/'+u+'/'+person,'PUT',{active});
  expect((await grant(first.id,resident.id,true)).status).toBe(200);
  expect((await grant(others.id,neighbor.id,true)).status).toBe(200);
  const rpage=await residentContext.newPage();await signInToExactAppRoot(rpage,rootUrl,emails[1],password);
  await rpage.goto(app+workspace);const desk=rpage.getByRole('region',{name:'Private architectural request intake'});
  await expect(desk.getByRole('heading',{name:'Request a property change'})).toBeVisible();
  const units=desk.getByLabel('Architectural request unit');
  await expect(units.locator('option')).toHaveCount(2);
  await expect(units.locator('option', {hasText:'OTHER-2'})).toHaveCount(0);
  expect((await api(rpage,tenant,base+'/'+randomUUID(),'PUT',{unitId:others.id,unitVersion:others.version,title:'Forbidden change',summary:'Another resident unit must not be available.',confirmed:true})).status).toBe(404);
  expect((await api(rpage,tenant,ops)).status).toBe(403);
  expect((await api(rpage,tenant,base+'/queue')).status).toBe(403);
  const title='Synthetic porch change',summary='Add a fictional covered porch on my selected unit for an internal review.';
  await units.selectOption(first.id);await desk.getByLabel('Proposed change title').fill(title);await desk.getByLabel('Proposed change details').fill(summary);
  await desk.getByRole('checkbox').check();
  let submittedId='',puts=0;
  residentTraffic.arm('PUT',new RegExp(app+base+'/[a-f0-9-]{36}$'),async (rt,headers)=>{
   puts++;const pathname=new URL(rt.request().url()).pathname;submittedId=pathname.split('/').at(-1)!;
   const response=await rt.fetch({url:webUrl+pathname,maxRedirects:0,headers:{...headers,
    host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':addresses[1]}});
   expect(response.status()).toBe(201);await rt.abort('failed');
  });
  // A signed read matching the armed URL pattern must not consume the pending PUT.
  expect((await api(rpage,tenant,base+'/'+randomUUID())).status).toBe(404);expect(puts).toBe(0);
  await desk.getByRole('button',{name:'Submit private architectural request'}).click();
  await expect(desk.getByText(/Exact architectural request received/)).toBeVisible();expect(puts).toBe(1);expect(submittedId).toMatch(/^[a-f0-9-]{36}$/);
  const mine=await api(rpage,tenant,base+'/mine');expect(mine).toMatchObject({status:200,cache:'private, no-store'});
  expect(mine.body.requests).toHaveLength(1);expect(mine.body.requests[0]).toMatchObject({id:submittedId,title,summary,version:1,status:'received'});
  expect(JSON.stringify(mine.body)).not.toMatch(/membershipId|grantEpoch|principalEpoch|moduleGrantKey|convertedBy|digest/);
  expect((await api(rpage,tenant,base+'/'+submittedId,'PUT',{unitId:first.id,unitVersion:first.version,title,summary:'A changed replay must never overwrite the original.',confirmed:true})).status).toBe(409);
  expect((await api(rpage,tenant,base+'/'+submittedId+'/forward','PUT',{expectedVersion:1,digest:'0'.repeat(64),confirmed:true})).status).toBe(403);
  await rpage.reload();await expect(desk.getByRole('region',{name:'My architectural request receipts'}).getByText(title,{exact:true})).toBeVisible();
  expect(await rpage.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  const npage=await neighborContext.newPage();await signInToExactAppRoot(npage,rootUrl,emails[2],password);await npage.goto(app+workspace);
  expect((await api(npage,tenant,base+'/'+submittedId)).status).toBe(404);
  const neighborList=await api(npage,tenant,base+'/mine');expect(neighborList.status).toBe(200);expect(neighborList.body.requests).toEqual([]);
  expect(JSON.stringify(neighborList.body)).not.toContain(title);
  expect([403,404]).toContain((await api(rpage,neighbor.home,base+'/'+submittedId)).status);
  const before=await pg.query('SELECT case_id FROM hoa_arc_cases WHERE tenant_id=$1 AND case_id=$2',[tenant,submittedId]);expect(before.rowCount).toBe(0);
  await page.goto(app+workspace);const nav=page.getByRole('navigation',{name:'Property workspaces',exact:true});await expect(nav).toBeVisible();
  const more=nav.getByRole('button',{name:'More property tools',expanded:false});if(await more.isVisible())await more.click();
  await page.getByRole('button',{name:'Architectural review',exact:true}).click();
  const staff=page.getByRole('region',{name:'Resident architectural intake queue'});
  await expect(staff.getByLabel('Review resident architectural request').locator('option',{hasText:title})).toHaveCount(1);
  await staff.getByLabel('Review resident architectural request').selectOption(submittedId);
  const selected=staff.getByRole('region',{name:'Reviewed resident architectural submission'});await expect(selected.getByText(summary,{exact:true})).toBeVisible();
  const exact=await api(page,tenant,base+'/'+submittedId);expect(exact.body.canForward).toBe(true);
  expect((await api(page,tenant,base+'/'+submittedId+'/forward','PUT',{expectedVersion:1,digest:'0'.repeat(64),confirmed:true})).status).toBe(409);
  await selected.getByRole('checkbox').check();let forwards=0;
  managerTraffic.arm('PUT',app+base+'/'+submittedId+'/forward',async (rt,headers)=>{
   forwards++;const response=await rt.fetch({url:webUrl+base+'/'+submittedId+'/forward',maxRedirects:0,headers:{...headers,
    host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':addresses[0]}});
   expect(response.status()).toBe(200);await rt.abort('failed');
  });
  await selected.getByRole('button',{name:'Forward as internal draft'}).click();
  await expect(staff.getByText(/Exact request forwarded as an unassigned internal draft/)).toBeVisible();expect(forwards).toBe(1);
  const native=await api(page,tenant,arc+'/'+submittedId);
  expect(native).toMatchObject({status:200,body:{current:{id:submittedId,title,summary,unitId:first.id,revision:1,status:'unassigned',reviewerId:null,outcome:null}}});
  const rows=await pg.query('SELECT c.author_id,c.unit_id,c.title,p.revision,p.summary,p.reviewer_id,p.outcome,p.decided_at FROM hoa_arc_cases c JOIN hoa_arc_packets p USING(tenant_id,case_id) WHERE c.tenant_id=$1 AND c.case_id=$2',[tenant,submittedId]);
  expect(rows.rows).toEqual([{author_id:manager.id,unit_id:first.id,title,revision:1,summary,reviewer_id:null,outcome:null,decided_at:null}]);
  const receipts=await pg.query("SELECT id,version,status FROM module_workflow_items WHERE tenant_id=$1 AND item_type='private_hoa_arc_resident_intake_v1'",[tenant]);
  expect(receipts.rows).toEqual([{id:submittedId,version:2,status:'forwarded'}]);
  expect((await api(rpage,tenant,arc+'/'+submittedId)).status).toBe(403);
  await desk.getByRole('button',{name:'Refresh architectural intake'}).click();
  await expect(desk.getByText(/Forwarded for internal committee review/)).toBeVisible();
  let latestExpectedSummary=summary;
  if(process.env.OPERATOROS_HOA_ARC_RESIDENT_DISPOSITION_ENABLED==='1'){
   const disposition=base+'/'+submittedId+'/disposition';
   const reviewerPage=await reviewerContext.newPage();await signInToExactAppRoot(reviewerPage,rootUrl,emails[3],password);
   await reviewerPage.goto(app+workspace);
   async function decide(revision:number,choice:'not_recommended'|'more_information',privateReason:string){
    const assigned=await api(page,tenant,arc+'/'+submittedId+'/revisions/'+revision+'/assign','PUT',{reviewerId:reviewer.id});
    expect(assigned.status,JSON.stringify(assigned.body)).toBe(200);
    const reviewed=await api(reviewerPage,tenant,arc+'/'+submittedId);
    expect(reviewed.status).toBe(200);expect(reviewed.body.current.revision).toBe(revision);
    const decision=await api(reviewerPage,tenant,arc+'/'+submittedId+'/revisions/'+revision+'/decide','PUT',{
     digest:reviewed.body.current.digest,internalOnlyConfirmed:true,outcome:choice,reason:privateReason});
    expect(decision.status,JSON.stringify(decision.body)).toBe(200);return decision.body.decisionHash as string;
   }
   const privateReason='Synthetic PRIVATE COMMITTEE NOTES never shared to resident.';
   const decisionHash=await decide(1,'not_recommended',privateReason);
   expect(decisionHash).toMatch(/^[a-f0-9]{64}$/);
   const hidden=await api(rpage,tenant,disposition);
   expect(hidden).toMatchObject({status:200,cache:'private, no-store',body:{requestId:submittedId,manager:false,release:null,canCorrect:false,corrections:[]}});
   expect(JSON.stringify(hidden.body)).not.toMatch(/not_recommended|PRIVATE COMMITTEE|reviewerId|decision_hash|decisionHash/);
   expect((await api(npage,tenant,disposition)).status).toBe(404);
   expect((await api(reviewerPage,tenant,disposition)).status).toBe(404);
   expect((await api(rpage,tenant,disposition+'/release','PUT',{revision:1,decisionHash,confirmed:true})).status).toBe(403);
   const management=selected.getByRole('region',{name:'Resident disposition management'});
   await management.getByRole('button',{name:'Check current internal review'}).click();
   await expect(management.getByText(/Current internal decision: Not recommended internally/)).toBeVisible();
   expect((await api(page,tenant,disposition+'/release','PUT',{revision:1,decisionHash:'0'.repeat(64),confirmed:true})).status).toBe(409);
   await management.getByRole('checkbox',{name:'Release only this exact status to the verified resident.'}).check();
   let releaseWrites=0;
   managerTraffic.arm('PUT',app+disposition+'/release',async (rt,headers)=>{
    releaseWrites++;const r=await rt.fetch({url:webUrl+disposition+'/release',maxRedirects:0,headers:{...headers,
     host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':addresses[0]}});
    expect(r.status()).toBe(200);await rt.abort('failed');
   });
   await management.getByRole('button',{name:'Release internal disposition'}).click();
   await expect(management.getByText(/Exact internal disposition released/)).toBeVisible();expect(releaseWrites).toBe(1);
   const published=await api(rpage,tenant,disposition);expect(published.status).toBe(200);
   expect(published.body.release).toEqual({id:expect.stringMatching(/^[a-f0-9-]{36}$/),revision:1,version:1,outcome:'not_recommended'});
   expect(JSON.stringify(published.body)).not.toMatch(/PRIVATE COMMITTEE|reviewerId|decisionHash|decisionReason|releasedBy/);
   const review=desk.getByRole('region',{name:'Current internal architectural review'});
   await review.getByRole('button',{name:'Check current internal review'}).click();
   await expect(review.getByText(/Current released status: Not recommended internally/)).toBeVisible();
   await expect(review.getByText(privateReason)).toHaveCount(0);
   const corrected='Updated fictional porch proposal with a smaller footprint and revised placement.';
   const reason='Reduced footprint to address the internal review.';
   await review.getByLabel('Corrected proposed change').fill(corrected);await review.getByLabel('What changed and why').fill(reason);
   await review.getByRole('checkbox',{name:'I deliberately request a fresh internal review of these corrected facts.'}).check();
   let correctionWrites=0;
   residentTraffic.arm('PUT',app+disposition+'/correct',async (rt,headers)=>{
    correctionWrites++;const r=await rt.fetch({url:webUrl+disposition+'/correct',maxRedirects:0,headers:{...headers,
     host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':addresses[1]}});
    expect(r.status()).toBe(200);await rt.abort('failed');
   });
   await review.getByRole('button',{name:'Submit corrected architectural request'}).click();
   await expect(review.getByText(/Exact corrected request received/)).toBeVisible();expect(correctionWrites).toBe(1);
   const unchanged=await api(page,tenant,arc+'/'+submittedId);expect(unchanged.body.current).toMatchObject({revision:1,summary,decisionHash,outcome:'not_recommended'});
   const managerPreview=await api(page,tenant,disposition);
   const correction=managerPreview.body.corrections[0];
   expect(correction).toMatchObject({version:1,status:'received',summary:corrected,reason,canForward:true});
   expect((await api(rpage,tenant,disposition+'/correct','PUT',{releaseId:published.body.release.id,revision:1,summary:'Changed duplicate proposal must be refused.',reason,confirmed:true})).status).toBe(409);
   expect((await api(rpage,tenant,disposition+'/forward-correction','PUT',{releaseId:correction.releaseId,correctionId:correction.id,expectedVersion:1,digest:correction.digest,confirmed:true})).status).toBe(403);
   await management.getByRole('button',{name:'Check current internal review'}).click();
   await management.getByRole('button',{name:'Review exact correction'}).click();
   const correctedReview=management.getByRole('region',{name:'Review exact corrected submission'});
   await correctedReview.getByRole('checkbox').check();let revisedWrites=0;
   managerTraffic.arm('PUT',app+disposition+'/forward-correction',async (rt,headers)=>{
    revisedWrites++;const r=await rt.fetch({url:webUrl+disposition+'/forward-correction',maxRedirects:0,headers:{...headers,
     host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':addresses[0]}});
    expect(r.status()).toBe(200);await rt.abort('failed');
   });
   await correctedReview.getByRole('button',{name:'Forward correction for fresh review'}).click();
   await expect(management.getByText(/Exact correction forwarded to a new unassigned internal revision/)).toBeVisible();expect(revisedWrites).toBe(1);
   const successor=await api(page,tenant,arc+'/'+submittedId);
   expect(successor.body.current).toMatchObject({revision:2,summary:corrected,amendmentReason:reason,status:'unassigned',reviewerId:null,outcome:null});
   expect(successor.body.history).toContainEqual(expect.objectContaining({revision:1,outcome:'not_recommended',decisionHash}));
   latestExpectedSummary=corrected;
   const superseded=await api(rpage,tenant,disposition);
   expect(superseded.body).toMatchObject({release:null,canCorrect:false,corrections:[{id:correction.id,version:2,status:'forwarded',summary:corrected,reason}]});
   expect(JSON.stringify(superseded.body)).not.toMatch(/PRIVATE COMMITTEE|not_recommended|decisionHash/);
   expect((await api(page,tenant,disposition+'/forward-correction','PUT',{releaseId:correction.releaseId,correctionId:correction.id,expectedVersion:1,digest:correction.digest,confirmed:true})).status).toBe(200);
   expect((await pg.query('SELECT revision,draft_id,summary,outcome,decision_hash FROM hoa_arc_packets WHERE tenant_id=$1 AND case_id=$2 ORDER BY revision',[tenant,submittedId])).rows)
    .toEqual([{revision:1,draft_id:submittedId,summary,outcome:'not_recommended',decision_hash:decisionHash},
     {revision:2,draft_id:correction.id,summary:corrected,outcome:null,decision_hash:null}]);
   await review.getByRole('button',{name:'Check current internal review'}).click();
   await expect(review.getByText('No current review disposition has been released to you.')).toBeVisible();
   await expect(review.getByText(/Forwarded to a new unassigned internal revision/)).toBeVisible();
   // A second real decision, then an explicitly withdrawn status, withholds
   // the still-pending resident correction and never creates a third packet.
   const secondHash=await decide(2,'more_information','Synthetic separate PRIVATE committee request.');
   expect((await api(page,tenant,disposition+'/release','PUT',{revision:2,decisionHash:secondHash,confirmed:true})).status).toBe(200);
   const second=(await api(rpage,tenant,disposition)).body.release;
   expect(second.outcome).toBe('more_information');
   const secondSummary='Another distinct proposal with further details for the unit.';
   expect((await api(rpage,tenant,disposition+'/correct','PUT',{releaseId:second.id,revision:2,summary:secondSummary,reason:'Additional detail requested internally.',confirmed:true})).status).toBe(200);
   const pending=(await api(page,tenant,disposition)).body.corrections.find((x:{previousRevision:number})=>x.previousRevision===2);
   expect(pending).toMatchObject({version:1,status:'received',canForward:true});
   await management.getByRole('button',{name:'Check current internal review'}).click();
   await management.getByRole('checkbox',{name:'Withdraw this exact status release.'}).check();
   await management.getByRole('button',{name:'Withdraw disposition release'}).click();
   await expect(management.getByText(/Exact release withdrawn/)).toBeVisible();
   const revoked=(await api(rpage,tenant,disposition)).body;
   expect(revoked.release).toBeNull();expect(revoked.canCorrect).toBe(false);
   expect(revoked.corrections.find((x:{id:string})=>x.id===pending.id)).toMatchObject({status:'withheld',version:1});
   expect((await api(page,tenant,disposition+'/release','PUT',{revision:2,decisionHash:secondHash,confirmed:true})).status).toBe(409);
   expect((await api(page,tenant,disposition+'/forward-correction','PUT',{releaseId:pending.releaseId,correctionId:pending.id,expectedVersion:1,digest:pending.digest,confirmed:true})).status).toBe(409);
   expect((await pg.query('SELECT count(*)::int AS n FROM hoa_arc_packets WHERE tenant_id=$1 AND case_id=$2',[tenant,submittedId])).rows[0].n).toBe(2);
   expect(JSON.stringify((await api(page,tenant,ops)).body)).not.toMatch(/private_hoa_arc_resident_disposition|private_hoa_arc_resident_correction|Another distinct proposal/);
   expect(await rpage.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  }
  // The resident can withdraw a separate exact intake before it reaches native review.
  const withdrawId=randomUUID(),withdrawTitle='Synthetic withdrawn patio proposal';
  const withdrawBody={unitId:first.id,unitVersion:first.version,title:withdrawTitle,summary:'A fictional project no longer intended to proceed.',confirmed:true};
  expect((await api(rpage,tenant,base+'/'+withdrawId,'PUT',withdrawBody)).status).toBe(201);
  const managerBasis=await api(page,tenant,base+'/'+withdrawId);expect(managerBasis.body.canForward).toBe(true);
  const withdrawPath=base+'/'+withdrawId+'/withdraw',withdrawCommand={expectedVersion:1,confirmed:true};
  expect((await api(npage,tenant,withdrawPath,'PUT',withdrawCommand)).status).toBe(404);
  expect((await api(page,tenant,withdrawPath,'PUT',withdrawCommand)).status).toBe(404);
  expect((await api(rpage,tenant,base+'/'+submittedId+'/withdraw','PUT',withdrawCommand)).status).toBe(409);
  await rpage.reload();
  const withdrawArticle=desk.getByRole('article').filter({hasText:withdrawTitle});
  await expect(withdrawArticle).toBeVisible();
  await withdrawArticle.getByRole('button',{name:'Withdraw this request'}).click();
  let withdrawalWrites=0;
  residentTraffic.arm('PUT',app+withdrawPath,async (rt,headers)=>{
   withdrawalWrites++;const response=await rt.fetch({url:webUrl+withdrawPath,maxRedirects:0,headers:{...headers,
    host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':addresses[1]}});
   expect(response.status()).toBe(200);await rt.abort('failed');
  });
  await withdrawArticle.getByRole('button',{name:'Confirm withdrawal'}).click();
  await expect(desk.getByText(/Exact architectural request withdrawn before forwarding/)).toBeVisible();expect(withdrawalWrites).toBe(1);
  await expect(withdrawArticle.getByText(/Withdrawn before forwarding/)).toBeVisible();
  await expect(withdrawArticle.getByRole('button',{name:'Withdraw this request'})).toHaveCount(0);
  const withdrawn=await api(rpage,tenant,base+'/'+withdrawId);
  expect(withdrawn).toMatchObject({status:200,body:{id:withdrawId,status:'withdrawn',version:2,title:withdrawTitle,summary:withdrawBody.summary}});
  expect(JSON.stringify(withdrawn.body)).not.toMatch(/withdrawalDigest|withdrawnAt|convertedBy/);
  expect((await api(rpage,tenant,withdrawPath,'PUT',withdrawCommand)).body).toEqual(withdrawn.body);
  expect((await api(rpage,tenant,base+'/'+withdrawId,'PUT',withdrawBody)).status).toBe(409);
  expect((await api(page,tenant,base+'/'+withdrawId+'/forward','PUT',{expectedVersion:1,digest:managerBasis.body.digest,confirmed:true})).status).toBe(409);
  expect((await api(page,tenant,base+'/'+withdrawId)).body).toMatchObject({status:'withdrawn',canForward:false});
  expect((await pg.query('SELECT case_id FROM hoa_arc_cases WHERE tenant_id=$1 AND case_id=$2',[tenant,withdrawId])).rowCount).toBe(0);
  // A revised proposal is a separate, deterministically linked intake. The withdrawal stays intact.
  const revisedIntakeTitle='Synthetic revised patio proposal';
  const revisedIntakeSummary='A smaller fictional patio with revised placement.';
  const resubmitPath=base+'/'+withdrawId+'/resubmit',replacementPath=base+'/'+withdrawId+'/replacement';
  const resubmitBody={expectedVersion:2,title:revisedIntakeTitle,summary:revisedIntakeSummary,confirmed:true};
  const originalWithdrawal=(await pg.query('SELECT status,version,data FROM module_workflow_items WHERE tenant_id=$1 AND id=$2',[tenant,withdrawId])).rows[0];
  expect((await api(npage,tenant,resubmitPath,'PUT',resubmitBody)).status).toBe(404);
  expect((await api(rpage,tenant,resubmitPath,'PUT',{...resubmitBody,title:withdrawTitle,summary:withdrawBody.summary})).status).toBe(409);
  await withdrawArticle.getByRole('button',{name:'Revise and resubmit'}).click();
  await withdrawArticle.getByLabel('Revised proposed change title').fill(revisedIntakeTitle);
  await withdrawArticle.getByLabel('Revised proposed change details').fill(revisedIntakeSummary);
  await withdrawArticle.getByRole('checkbox',{name:'I confirm the revised facts and want a new internal request.'}).check();
  let resubmitWrites=0;
  residentTraffic.arm('PUT',app+resubmitPath,async (rt,headers)=>{
   resubmitWrites++;const response=await rt.fetch({url:webUrl+resubmitPath,maxRedirects:0,headers:{...headers,
    host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':addresses[1]}});
   expect(response.status()).toBe(201);await rt.abort('failed');
  });
  await withdrawArticle.getByRole('button',{name:'Submit revised request'}).click();
  await expect(desk.getByText(/Exact revised architectural request received/)).toBeVisible();expect(resubmitWrites).toBe(1);
  const replacement=await api(rpage,tenant,replacementPath);
  expect(replacement.body).toMatchObject({status:'received',version:1,replacesRequestId:withdrawId,title:revisedIntakeTitle,summary:revisedIntakeSummary});
  expect(replacement.body.id).not.toBe(withdrawId);
  expect(JSON.stringify(replacement.body)).not.toMatch(/priorWithdrawalDigest|convertedBy|grantEpoch/);
  expect((await api(rpage,tenant,resubmitPath,'PUT',resubmitBody)).body).toEqual(replacement.body);
  expect((await api(rpage,tenant,resubmitPath,'PUT',{...resubmitBody,summary:'Another changed successor must not overwrite.'})).status).toBe(409);
  expect((await api(npage,tenant,replacementPath)).status).toBe(404);
  expect((await api(page,tenant,base+'/'+replacement.body.id)).body).toMatchObject({status:'received',canForward:true,replacesRequestId:withdrawId});
  expect((await pg.query('SELECT status,version,data FROM module_workflow_items WHERE tenant_id=$1 AND id=$2',[tenant,withdrawId])).rows[0]).toEqual(originalWithdrawal);
  expect((await pg.query('SELECT case_id FROM hoa_arc_cases WHERE tenant_id=$1 AND case_id=ANY($2::uuid[])',[tenant,[withdrawId,replacement.body.id]])).rowCount).toBe(0);
  await expect(withdrawArticle.getByRole('button',{name:'Revise and resubmit'})).toHaveCount(0);
  expect(await rpage.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  expect((await grant(first.id,resident.id,false)).status).toBe(200);
  expect((await api(rpage,tenant,base+'/'+submittedId)).status).toBe(404);
  expect((await api(rpage,tenant,base+'/'+withdrawId)).status).toBe(404);
  expect((await api(rpage,tenant,replacementPath)).status).toBe(404);
  await desk.getByRole('button',{name:'Refresh architectural intake'}).click();
  await expect(desk.getByText(title,{exact:true})).toHaveCount(0);
  expect((await grant(first.id,resident.id,true)).status).toBe(200);
  expect((await api(rpage,tenant,base+'/'+submittedId)).status).toBe(404);
  expect((await api(page,tenant,base+'/'+submittedId+'/forward','PUT',{expectedVersion:1,digest:exact.body.digest,confirmed:true})).status).toBe(404);
  expect((await api(page,tenant,arc+'/'+submittedId)).body.current.summary).toBe(latestExpectedSummary);
  if(process.env.OPERATOROS_HOA_ARC_RESIDENT_DISPOSITION_ENABLED==='1')expect((await api(rpage,tenant,base+'/'+submittedId+'/disposition')).status).toBe(404);
  if(process.env.OPERATOROS_HOA_RESIDENT_VISIT_AVAILABILITY_ENABLED==='1'){
   // The earlier synthetic reviewer has finished its role-specific work. Deliberately
   // re-scope that account as an assigned vendor in this disposable fixture only.
   const vpage=reviewerContext.pages()[0];expect(vpage).toBeDefined();
   await pg.query("UPDATE tenant_users SET role='member' WHERE tenant_id=$1 AND user_id=$2",[tenant,reviewer.id]);
   expect((await api(page,tenant,privateCases+'/portal-only/'+reviewer.id,'PUT',{})).status).toBe(200);
   await pg.query("INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES($1,$2,$3,'user') ON CONFLICT DO NOTHING",[tenant,reviewer.id,mod.id]);
   const apiRoot='/api/modules/'+slug,job=randomUUID(),visit=apiRoot+'/vendor-visit-proposals/'+job,availability=apiRoot+'/resident-visit-availability';
   expect((await api(page,tenant,apiRoot+'/vendor-work/'+job,'PUT',{unitId:first.id,vendorId:reviewer.id,instructions:'PRIVATE latch instructions'})).status).toBe(201);
   expect((await api(page,tenant,apiRoot+'/managed-unit-time-zones/'+first.id+'/declarations/'+randomUUID(),'PUT',{zone:'America/New_York',expectedPreviousHash:null,locationZoneConfirmed:true})).status).toBe(201);
   const offerings=await api(vpage,tenant,apiRoot+'/vendor-offers/mine');expect(offerings.status,JSON.stringify(offerings.body)).toBe(200);
   const offered=offerings.body.offers.find((o:{id:string})=>o.id===job);expect(offered).toBeDefined();
   const ackOffer=await api(vpage,tenant,apiRoot+'/vendor-offers/'+job+'/responses/'+randomUUID(),'PUT',{revision:offered.revision,offerDigest:offered.digest,decision:'acknowledged',reason:null});expect(ackOffer.status).toBe(201);
   expect((await api(page,tenant,apiRoot+'/vendor-visit-handoff/'+job+'/hold','PUT',{offerHash:ackOffer.body.receiptHash,internalHoldConfirmed:true})).status).toBe(201);
   const proposedDay=new Date(Date.now()+6*86400000).toISOString().slice(0,10),localStart=proposedDay+'T09:00',localEnd=proposedDay+'T10:00';
   const pin=(await api(page,tenant,visit)).body;expect(pin.source).toBeTruthy();
   const propose=async(priorHash:string|null,start:string,end:string)=>api(page,tenant,visit+'/proposals/'+randomUUID(),'PUT',{offerHash:pin.source.offerHash,holdHash:pin.source.holdHash,zoneHash:pin.source.zoneHash,priorHash,localStart:start,localEnd:end,internalOnlyConfirmed:true});
   const plan=await propose(null,localStart,localEnd);expect(plan.status).toBe(201);
   const q=(who=resident.id)=>'?'+new URLSearchParams({jobId:job,recipientId:who});
   const aReview=()=>api(page,tenant,availability+'/admin'+q());
   expect((await aReview()).body.source).toBeNull(); // no vendor acknowledgment yet
   expect((await api(vpage,tenant,visit+'/vendor-window/'+randomUUID(),'PUT',{proposalHash:plan.body.proposalHash,internalOnlyConfirmed:true})).status).toBe(201);
   const before=await aReview();expect(before.status,JSON.stringify(before.body)).toBe(200);expect(before.body.source).toMatchObject({window:{revision:1,localStart,localEnd},unitId:first.id});expect(before.body.canRelease).toBe(true);
   expect((await api(page,tenant,availability+'/admin'+q(neighbor.id))).body.source).toBeNull();
   expect((await api(rpage,tenant,availability+'/mine')).body.requests).toEqual([]);
   expect((await api(npage,tenant,availability+'/mine')).body.requests).toEqual([]);
   const sourceRows=()=>pg.query('SELECT job_id,state,vendor_id,instructions,revoked_at FROM hoa_vendor_work WHERE tenant_id=$1 AND job_id=$2',[tenant,job]).then(r=>r.rows);
   const originalWork=await sourceRows();
   const release={action:'release',jobId:job,recipientId:resident.id,grantId:randomUUID(),sourceDigest:before.body.source.sourceDigest,priorId:null,confirmed:true};
   expect((await api(page,tenant,availability+'/admin','POST',{...release,sourceDigest:'0'.repeat(64)})).status).toBe(409);
   expect([403,404]).toContain((await api(rpage,tenant,availability+'/admin','POST',release)).status);
   expect([403,404]).toContain((await api(page,manager.home,availability+'/admin','POST',release)).status);
   await page.goto(app+workspace);const nav=page.getByRole('navigation',{name:'Property workspaces',exact:true});const more=nav.getByRole('button',{name:'More property tools',expanded:false});if(await more.isVisible())await more.click();
   await page.getByRole('button',{name:'Dispatch vendor work',exact:true}).click();await page.getByRole('button',{name:'Vendor assignment offers',exact:true}).click();
   await page.getByRole('combobox',{name:'Open offer routing record',exact:true}).selectOption(job);
   const releaseDesk=page.getByRole('region',{name:'Resident visit availability release'});
   await releaseDesk.getByLabel('Verified resident account ID').fill(resident.id);await releaseDesk.getByRole('button',{name:'Review exact resident and window'}).click();
   await expect(releaseDesk.getByText(/Verified resident:.*OWN-1/)).toBeVisible();await releaseDesk.getByRole('checkbox').check();
   await releaseDesk.getByRole('button',{name:'Release availability request'}).click();await expect(releaseDesk.getByRole('status')).toHaveText('Exact availability request released. Nothing was booked or sent.');
   await rpage.reload();const residentDesk=rpage.getByRole('region',{name:'My maintenance availability'});await expect(residentDesk.getByText(new RegExp(localStart))).toBeVisible();
   const mine=await api(rpage,tenant,availability+'/mine');expect(mine.cache).toBe('private, no-store');expect(mine.body.requests).toHaveLength(1);const requestRow=mine.body.requests[0];expect(requestRow.window).toMatchObject({localStart,localEnd,zone:'America/New_York'});
   for(const hidden of [job,first.id,reviewer.id,plan.body.proposalHash,'PRIVATE latch','offerHash','ackHash','sourceDigest','binding'])expect(JSON.stringify(mine.body)).not.toContain(hidden);
   expect((await api(npage,tenant,availability+'/mine')).body.requests).toEqual([]);
   const responseId=randomUUID();expect((await api(npage,tenant,availability+'/mine','POST',{grantId:requestRow.id,expectedVersion:1,responseId,choice:'available',confirmed:true})).status).toBe(404);
   const preferredWindow={localStart:proposedDay+'T13:00',localEnd:proposedDay+'T14:00'};
   const suggested={grantId:requestRow.id,expectedVersion:1,responseId:randomUUID(),choice:'different_window',confirmed:true,preferredWindow};
   expect((await api(npage,tenant,availability+'/mine','POST',suggested)).status).toBe(404);
   expect((await api(rpage,tenant,availability+'/mine','POST',{...suggested,choice:'available'})).status).toBe(409);
   expect((await api(rpage,tenant,availability+'/mine','POST',{...suggested,preferredWindow:{localStart,localEnd}})).status).toBe(409);
   expect((await api(rpage,tenant,availability+'/mine','POST',{...suggested,preferredWindow:{localStart:proposedDay+'T25:00',localEnd:proposedDay+'T26:00'}})).status).toBe(409);
   expect((await api(rpage,tenant,availability+'/mine')).body.requests[0].response).toBeNull();
   await residentDesk.getByLabel('Your availability').selectOption('different_window');
   await residentDesk.getByLabel('Preferred start').fill(preferredWindow.localStart);
   await residentDesk.getByLabel('Preferred end').fill(preferredWindow.localEnd);
   await residentDesk.getByRole('checkbox').check();
   let writes=0;let submitted:object|undefined;
   residentTraffic.arm('POST',app+availability+'/mine',async (rt,headers)=>{writes++;submitted=rt.request().postDataJSON();
    const up=await rt.fetch({url:webUrl+availability+'/mine',maxRedirects:0,headers:{...headers,host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':addresses[1]}});expect(up.status()).toBe(200);await rt.abort('failed');
   });
   await residentDesk.getByRole('button',{name:'Submit availability response'}).click();await expect(residentDesk.getByRole('status')).toHaveText('Exact availability response received. No visit was booked.');expect(writes).toBe(1);
   const saved=(await api(rpage,tenant,availability+'/mine')).body.requests[0];expect(saved.response.choice).toBe('different_window');
   expect(saved.response.preferredWindow).toEqual(preferredWindow);
   await expect(residentDesk.getByText(/Suggested alternative:/)).toContainText(preferredWindow.localStart);
   expect((await api(rpage,tenant,availability+'/mine','POST',submitted)).body.response).toEqual(saved.response);
   expect((await api(rpage,tenant,availability+'/mine','POST',{...submitted,choice:'available'})).status).toBe(409);
   expect((await api(rpage,tenant,availability+'/mine','POST',{...submitted,preferredWindow:{localStart:proposedDay+'T15:00',localEnd:proposedDay+'T16:00'}})).status).toBe(409);
   await releaseDesk.getByRole('button',{name:'Review exact resident and window'}).click();await expect(releaseDesk.getByText('Resident response: Need a different window')).toBeVisible();
   await expect(releaseDesk.getByText(/Suggested alternative:/)).toContainText(preferredWindow.localEnd);
   expect((await aReview()).body.grant.response.preferredWindow).toEqual(preferredWindow);
   await releaseDesk.getByLabel('Review disposition').selectOption('seek_new_window');await releaseDesk.getByRole('checkbox').check();
   await releaseDesk.getByRole('button',{name:'Record availability review'}).click();await expect(releaseDesk.getByRole('status')).toHaveText('Exact availability response reviewed. No visit was booked.');
   expect((await api(rpage,tenant,availability+'/mine')).body.requests[0].disposition).toBe('seek_new_window');
   expect(await rpage.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
   const reviewedPreference=(await aReview()).body;
   expect(reviewedPreference.canApplyPreference).toBe(true);
   const sampleApply={jobId:job,recipientId:resident.id,proposalId:randomUUID(),grantId:reviewedPreference.grant.id,
    expectedVersion:reviewedPreference.grant.version,responseId:reviewedPreference.grant.response.id,reviewId:reviewedPreference.grant.review.id,
    sourceDigest:reviewedPreference.source.sourceDigest,confirmed:true};
   expect((await api(page,tenant,availability+'/admin/apply-preference','POST',{...sampleApply,sourceDigest:'0'.repeat(64)})).status).toBe(409);
   expect([403,404]).toContain((await api(npage,tenant,availability+'/admin/apply-preference','POST',sampleApply)).status);
   await releaseDesk.getByRole('checkbox',{name:'I independently confirm the exact suggested time as a new internal proposal, not a booking.'}).check();
   let preferenceWrites=0,appliedCommand:any;
   managerTraffic.arm('POST',app+availability+'/admin/apply-preference',async (rt,headers)=>{
    preferenceWrites++;appliedCommand=rt.request().postDataJSON();
    const response=await rt.fetch({url:webUrl+availability+'/admin/apply-preference',maxRedirects:0,headers:{...headers,
      host:'app.operatoros.net','x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':addresses[0]}});
    expect(response.status()).toBe(201);await rt.abort('failed');
   });
   await releaseDesk.getByRole('button',{name:'Record resident preference as next proposal'}).click();
   await expect(releaseDesk.getByRole('status')).toContainText('Exact resident preference recorded as internal proposal version 2.');expect(preferenceWrites).toBe(1);
   const revisedDesk=await api(page,tenant,visit);expect(revisedDesk.status).toBe(200);
   expect(revisedDesk.body.current).toMatchObject({id:appliedCommand.proposalId,revision:2,...preferredWindow});
   expect(revisedDesk.body.acknowledgment).toBeNull();
   const revised={body:revisedDesk.body.current};
   const receiptQuery='?'+new URLSearchParams({jobId:job,recipientId:resident.id,proposalId:appliedCommand.proposalId});
   const preferenceReceipt=await api(page,tenant,availability+'/admin/preference-receipt'+receiptQuery);
   expect(preferenceReceipt.body).toMatchObject({proposalId:appliedCommand.proposalId,revision:2,...preferredWindow,internalProposalOnly:true});
   expect((await api(page,tenant,availability+'/admin/apply-preference','POST',appliedCommand)).body).toEqual(preferenceReceipt.body);
   expect((await api(page,tenant,availability+'/admin/apply-preference','POST',{...appliedCommand,reviewId:randomUUID()})).status).toBe(409);
   expect([403,404]).toContain((await api(npage,tenant,availability+'/admin/preference-receipt'+receiptQuery)).status);
   expect((await api(rpage,tenant,availability+'/mine')).body.requests).toEqual([]);
   expect((await api(vpage,tenant,visit+'/vendor-window/'+randomUUID(),'PUT',{proposalHash:revised.body.proposalHash,internalOnlyConfirmed:true})).status).toBe(201);
   const stale=(await aReview()).body;expect(stale.grant.state).toBe('stale');expect(stale.canRelease).toBe(false);
   expect((await api(page,tenant,availability+'/admin','POST',{action:'revoke',jobId:job,recipientId:resident.id,grantId:stale.grant.id,expectedVersion:stale.grant.version,confirmed:true})).status).toBe(200);
   const next=(await aReview()).body;expect(next.canRelease).toBe(true);const nextGrant=randomUUID();
   expect((await api(page,tenant,availability+'/admin','POST',{...release,grantId:nextGrant,sourceDigest:next.source.sourceDigest,priorId:next.priorId})).status).toBe(200);
   expect((await api(rpage,tenant,availability+'/mine')).body.requests[0]).toMatchObject({id:nextGrant,window:{revision:2},response:null});
   const stored=(await pg.query<{data:object}>('SELECT data FROM module_workflow_items WHERE id=$1 AND tenant_id=$2',[nextGrant,tenant])).rows[0].data;
   const past=Date.now()-8*86400000;await pg.query("UPDATE module_workflow_items SET data=data||jsonb_build_object('releasedAt',$1::text,'expiresAt',$2::text) WHERE id=$3 AND tenant_id=$4",[new Date(past).toISOString(),new Date(past+7*86400000).toISOString(),nextGrant,tenant]);
   expect((await api(rpage,tenant,availability+'/mine')).body.requests).toEqual([]);await pg.query('UPDATE module_workflow_items SET data=$1 WHERE id=$2 AND tenant_id=$3',[stored,nextGrant,tenant]);
   expect((await grant(first.id,resident.id,false)).status).toBe(200);expect((await api(rpage,tenant,availability+'/mine')).body.requests).toEqual([]);
   expect((await grant(first.id,resident.id,true)).status).toBe(200);expect((await api(rpage,tenant,availability+'/mine')).body.requests).toEqual([]);
   expect(await sourceRows()).toEqual(originalWork);
   expect(JSON.stringify((await api(page,tenant,ops)).body)).not.toMatch(/private_hoa_resident_visit_availability_v1|Private resident availability authorization/);
   expect((await pg.query('SELECT count(*)::int AS n FROM hoa_vendor_visit_proposals WHERE tenant_id=$1 AND job_id=$2',[tenant,job])).rows[0].n).toBe(2);
  }
 }finally{
  await Promise.allSettled([residentContext.close(),neighborContext.close(),reviewerContext.close(),(async()=>{
   if(connected){try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[promoted]);}finally{await pg.end();}}
  })()]);
 }
});
