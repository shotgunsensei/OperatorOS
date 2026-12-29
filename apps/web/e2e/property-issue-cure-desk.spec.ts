import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47871';
const root='/api/modules/hoa-property-management/issue-cure';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyIssueCureDesk from './PropertyIssueCureDesk';
      createRoot(document.getElementById('root')!).render(<PropertyIssueCureDesk tenantId={${JSON.stringify(tenantId)}}/>);`,
    loader:'tsx',
  },tsconfig:resolve(import.meta.dirname,'../tsconfig.json'),define:{'process.env.NODE_ENV':'"production"','process.env':'{}'},
    bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',outdir:resolve(import.meta.dirname,'.virtual-hoa')});
  const javascript=app.outputFiles.find(file=>file.path.endsWith('.js'));
  const stylesheet=app.outputFiles.find(file=>file.path.endsWith('.css'));
  if(!javascript)throw new Error('Portal browser fixture bundle missing');
  await context.addInitScript(value=>{localStorage.setItem('activeTenantId',value);},tenantId);
  await context.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/portal')return route.fulfill({contentType:'text/html',body:
      '<!doctype html><html lang="en"><head><title>Private property portal</title><link rel="stylesheet" href="/portal.css"></head><body><div id="root"></div><script src="/portal.js"></script></body></html>'});
    if(url.pathname==='/portal.js')return route.fulfill({contentType:'application/javascript',body:javascript.text});
    if(url.pathname==='/portal.css')return route.fulfill({contentType:'text/css',body:stylesheet?.text??''});
    if(url.pathname!==root&&!url.pathname.startsWith(root+'/'))return route.fulfill({status:404});
    const body=req.postData()?req.postDataJSON():null;
    const result=fixture({path:url.pathname.slice(root.length),method:req.method(),headers:req.headers(),body});
    if(result.abort)return route.abort('failed');
    return route.fulfill({status:result.status,json:result.body??{},headers:{'cache-control':'no-store'}});
  });
}

async function openFixture(page:Page) {
  const errors:string[]=[];
  let access=false;
  page.on('pageerror',error=>errors.push(error.message));
  page.on('response',response=>{if(response.url()===origin+root+'/routing-options')access=true;});
  await page.goto(origin+'/portal');
  await expect.poll(()=>access||errors.length>0,{message:'Ownership fixture never fetched access or surfaced a runtime error'}).toBe(true);
  expect(errors,'Preventive fixture runtime errors').toEqual([]);
}

test('390px issue desk pins verified owner receipt, adds cure evidence and records independent resolution',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const unit={id:randomUUID(),name:'Synthetic Pines · B-17'};
  const investigator={id:randomUUID(),name:'Synthetic Investigator'},reviewer={id:randomUUID(),name:'Synthetic Reviewer'};
  const ownerReceiptId=randomUUID();
  let independent=false;
  let state:Record<string,unknown>|null=null;
  let resolutions=0;
  await installBundle(context,({path,method,body})=>{
    if(path==='/routing-options')return {status:200,body:{units:[unit],officers:[investigator,reviewer]}};
    if(path==='/designation/'+unit.id)return {status:200,body:{receiptId:ownerReceiptId,asOf:'2026-02-01'}};
    if(path==='')return {status:200,body:{issues:state?[state]:[]}};
    if(method==='PUT'&&/^\/[^/]+$/.test(path)){
      expect(body).toMatchObject({unitId:unit.id,title:'Synthetic guard rail observation',dueOn:'2026-12-31',
        representation:{asOf:'2026-02-01',receiptId:ownerReceiptId,confirmed:true}});
      state={id:path.slice(1),unitId:unit.id,title:'Synthetic guard rail observation',dueOn:'2026-12-31',revision:1,status:'unrouted',
        representedOn:'2026-02-01',ownerReceiptId,summary:'Private synthetic observation description.'};
      return {status:201,body:state};
    }
    if(method==='PUT'&&path.endsWith('/route')&&state){
      expect(body).toEqual({revision:1,investigatorId:investigator.id,reviewerId:reviewer.id});
      state={...state,revision:2,status:'routed'};
      return {status:200,body:state};
    }
    if(method==='PUT'&&path.includes('/evidence/')&&state){
      expect(body).toEqual({revision:2,kind:'cure_check',sourceRef:'SYNTHETIC-CHECK-1',notes:'Fictional observation after the recheck.'});
      const evidence={id:path.split('/').at(-1),order:1,kind:'cure_check',sourceRef:'SYNTHETIC-CHECK-1',notes:'Fictional observation after the recheck.'};
      state={...state,revision:3,evidence:[evidence],digest:'a'.repeat(64)};
      return {status:201,body:{issue:state,evidence}};
    }
    if(method==='PUT'&&path.endsWith('/resolve')&&state){
      expect(independent).toBe(true);
      expect(body).toEqual({revision:3,digest:'a'.repeat(64),outcome:'cure_recorded',reason:'The recorded recheck supports an internal cure.',
        internalOnlyConfirmed:true});
      resolutions++;
      state={...state,status:'reviewed',resolutionHash:'b'.repeat(64),resolutionReason:'The recorded recheck supports an internal cure.'};
      return {status:200,body:state};
    }
    if(method==='GET'&&state&&path==='/'+state.id)return {status:200,body:{current:state,canRoute:!independent&&state.status==='unrouted',
      canAdd:!independent&&state.status!=='reviewed',canResolve:independent&&state.status==='routed'}};
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('button',{name:'Open internal issue',exact:true}).click();
  await page.getByRole('combobox',{name:'Exact property unit',exact:true}).selectOption(unit.id);
  await page.getByLabel('Issue title',{exact:true}).fill('Synthetic guard rail observation');
  await page.getByLabel('Internal observation',{exact:true}).fill('Private synthetic observation description.');
  await page.getByLabel('Internal follow-up date',{exact:true}).fill('2026-12-31');
  await page.getByRole('checkbox',{name:'Attach a verified primary designation',exact:true}).check();
  await page.getByLabel('Designation effective as of',{exact:true}).fill('2026-02-01');
  await page.getByRole('button',{name:'Look up the designation receipt',exact:true}).click();
  await page.getByRole('checkbox',{name:/I verified the recorded designation/}).check();
  await page.getByRole('button',{name:'Save internal issue',exact:true}).click();
  await expect(page.getByText(new RegExp('Verified owner designation as of 2026-02-01: '+ownerReceiptId))).toBeVisible();
  await page.getByRole('combobox',{name:'Investigator',exact:true}).selectOption(investigator.id);
  await page.getByRole('combobox',{name:'Independent reviewer',exact:true}).selectOption(reviewer.id);
  await page.getByRole('button',{name:'Assign both officers',exact:true}).click();
  await page.getByRole('combobox',{name:'Evidence type',exact:true}).selectOption('cure_check');
  await page.getByLabel('Evidence reference',{exact:true}).fill('SYNTHETIC-CHECK-1');
  await page.getByLabel('Evidence notes',{exact:true}).fill('Fictional observation after the recheck.');
  await page.getByRole('button',{name:'Record evidence reference',exact:true}).click();
  await expect(page.getByText('Fictional observation after the recheck.',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Record internal resolution',exact:true})).toHaveCount(0);
  independent=true;
  await page.reload();
  await page.getByRole('combobox',{name:'Open existing issue',exact:true}).selectOption({label:'Synthetic guard rail observation · Assigned for review'});
  await page.getByRole('combobox',{name:'Internal resolution',exact:true}).selectOption('cure_recorded');
  await page.getByLabel('Resolution reason',{exact:true}).fill('The recorded recheck supports an internal cure.');
  await page.getByRole('checkbox',{name:/I independently reviewed/}).check();
  await page.getByRole('button',{name:'Record internal resolution',exact:true}).click();
  await expect(page.getByText(/Resolution receipt: b{64}/)).toBeVisible();
  expect(resolutions).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px author starts one exact reinspection after insufficient evidence and retries the same plan after response loss',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const id=randomUUID(),next=randomUUID(),unitId=randomUUID(),digest='a'.repeat(64),resolutionHash='b'.repeat(64);
 const dueOn='2026-12-31',plan='Inspect the anchor again and record a new measurement in the internal log.';
 const original={id,unitId,title:'Synthetic fixture issue',dueOn,revision:4,status:'reviewed',
  digest,resolutionHash,resolutionReason:'No measured post-work result was recorded.',outcome:'insufficient_evidence'};
 const fresh={id:next,unitId,title:'Synthetic fixture issue',dueOn,revision:1,status:'unrouted',summary:plan,evidence:[]};
 let writes=0,hasSuccessor=false;
 await installBundle(context,({path,method,headers,body})=>{
  expect(headers['x-tenant-id']).toBe(tenantId);
  if(path==='/routing-options')return {status:200,body:{units:[{id:unitId,name:'Synthetic · B-17'}],officers:[]}};
  if(path==='')return {status:200,body:{issues:hasSuccessor?[original,fresh]:[original]}};
  if(path==='/'+id&&method==='GET')return {status:200,body:{current:original,canRoute:false,canAdd:false,canResolve:false,
   reinspection:{canOpen:!hasSuccessor,earliestDue:'2026-12-14',successor:hasSuccessor?{id:next,dueOn}:null}}};
  if(path==='/'+next&&method==='GET')return {status:200,body:{current:fresh,canRoute:true,canAdd:true,canResolve:false,
   predecessor:{id,resolutionHash}}};
  if(path==='/'+id+'/reinspection'&&method==='PUT'){
   writes++;hasSuccessor=true;expect(body).toEqual({revision:4,digest,resolutionHash,dueOn,plan,confirmed:true});
   return writes===1?{status:201,abort:true}:{status:200,body:{issue:fresh}};
  }
  return {status:404};
 });
 await openFixture(page);
 const choice=page.getByRole('combobox',{name:'Open existing issue'});
 await choice.selectOption(id);
 const timeline=page.getByRole('region',{name:'Selected issue timeline'});
 const start=timeline.getByRole('button',{name:'Open exact internal reinspection'});
 await expect(start).toBeDisabled();
 await timeline.getByLabel('New internal check due date').fill(dueOn);
 await timeline.getByLabel('New reinspection plan').fill(plan);
 expect(writes).toBe(0);
 await timeline.getByRole('checkbox',{name:'I am opening a new check, not recording a cure.'}).check();
 await start.click();
 await expect(page.getByRole('alert')).toContainText('Could not confirm');
 await expect(choice).toBeDisabled();
 await page.getByRole('button',{name:'Retry the same reinspection'}).click();
 await expect(timeline.getByText(plan,{exact:true})).toBeVisible();
 await expect(timeline.getByRole('button',{name:'Assign both officers'})).toBeVisible();
 await expect(timeline.getByRole('button',{name:'Record internal resolution'})).toHaveCount(0);
 await timeline.getByRole('button',{name:'Open the prior insufficient-evidence review'}).click();
 await expect(timeline.getByText(/Resolution receipt: b{64}/)).toBeVisible();
 await expect(timeline.getByRole('button',{name:'Open the linked internal reinspection'})).toBeVisible();
 await expect(start).toHaveCount(0);
 expect(writes).toBe(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px issue evidence refuses stale input and reloads the same active timeline without resubmitting',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const issueId=randomUUID(),unitId=randomUUID();
 const issue={id:issueId,unitId,title:'Synthetic inspection observation',dueOn:'2026-12-31',revision:2,status:'routed'};
 const concurrent={id:randomUUID(),order:1,kind:'observation',sourceRef:'SYNTHETIC-OTHER',notes:'Separately recorded observation.'};
 const staged={kind:'cure_check',sourceRef:'SYNTHETIC-OLD',notes:'Entered while the issue was at version two.'};
 let writes=0,reads=0,fresh=false,archived=false;
 await installBundle(context,({path,method,body,headers})=>{
  expect(headers['x-tenant-id']).toBe(tenantId);
  if(path==='/routing-options')return {status:200,body:{units:[],officers:[]}};
  if(path==='')return {status:200,body:{issues:[issue]}};
  if(method==='GET'&&path==='/'+issueId){
   reads++;
   return {status:200,body:{current:{...issue,revision:fresh?3:2,evidence:fresh?[concurrent]:[]},
    canRoute:false,canAdd:!archived,canResolve:false}};
  }
  if(method==='PUT'&&path.startsWith('/'+issueId+'/evidence/')){
   writes++;
   expect(body).toEqual({revision:2,...staged});
   fresh=true;return {status:409};
  }
  return {status:404};
 });
 await openFixture(page);
 await page.getByRole('combobox',{name:'Open existing issue'}).selectOption(issueId);
 const timeline=page.getByRole('region',{name:'Selected issue timeline'});
 await timeline.getByLabel('Evidence type').selectOption(staged.kind);
 await timeline.getByLabel('Evidence reference').fill(staged.sourceRef);
 await timeline.getByLabel('Evidence notes').fill(staged.notes);
 await timeline.getByRole('button',{name:'Record evidence reference'}).click();
 await expect(page.getByRole('alert')).toContainText('No new evidence was recorded.');
 await expect(timeline).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Retry the same evidence'})).toHaveCount(0);
 await page.getByRole('button',{name:'Reload issue before adding evidence'}).click();
 await expect(timeline).toContainText('Version 3');
 await expect(timeline).toContainText(concurrent.sourceRef);
 await expect(timeline.getByLabel('Evidence reference')).toHaveValue('');
 expect(reads).toBe(2);
 expect(writes).toBe(1);
 archived=true;
 await timeline.getByRole('button',{name:'Reload selected issue'}).click();
 await expect(timeline).toContainText(concurrent.sourceRef);
 await expect(timeline.getByRole('button',{name:'Record evidence reference'})).toHaveCount(0);
 expect(writes).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px manager filters duplicate issue names by exact unit and stage without losing open evidence',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const units=[{id:randomUUID(),name:'Synthetic Pines · A-11'},{id:randomUUID(),name:'Synthetic Pines · B-17'}];
 const first={id:randomUUID(),unitId:units[0].id,title:'Patio rail',dueOn:'2027-01-09',revision:2,status:'routed'};
 const next={...first,id:randomUUID(),unitId:units[1].id};
 const archived={...next,id:randomUUID(),status:'reviewed'};
 const other={...next,id:randomUUID(),title:'Check exterior lighting'};
 const records=[first,next,archived,other],opened:string[]=[];
 let requests=0,mismatch:'unit'|'version'|null='unit';
 await installBundle(context,({path,method,headers})=>{
  requests++;
  expect(headers['x-tenant-id']).toBe(tenantId);
  expect(method).toBe('GET');
  if(path==='/routing-options')return {status:200,body:{units,officers:[]}};
  if(path==='')return {status:200,body:{issues:records}};
  opened.push(path);
  const current=records.find(row=>path==='/'+row.id);
  const received=current?.id===next.id&&mismatch?
    {...current,...(mismatch==='unit'?{unitId:first.unitId}:{revision:1}),summary:'Unrelated private observation'}:current;
  return received?{status:200,body:{current:received,canRoute:false,canAdd:true,canResolve:false}}:{status:404};
 });
 await openFixture(page);
 const select=page.getByRole('combobox',{name:'Open existing issue',exact:true});
 await expect(select.locator('option[value="'+first.id+'"]')).toContainText('A-11');
 await expect(select.locator('option[value="'+next.id+'"]')).toContainText('B-17');
 await select.selectOption(first.id);
 await page.getByLabel('Evidence notes').fill('Keep this unsaved observation.');
 await page.getByLabel('Find issues by title').fill('PATIO');
 await page.getByLabel('Filter issues by unit').selectOption(units[1].id);
 await page.getByLabel('Filter issues by stage').selectOption('routed');
 await expect(page.getByText('The open issue is outside these filters.')).toBeVisible({timeout:3500});
 await expect(select).toHaveValue(first.id);
 await expect(page.getByLabel('Evidence notes')).toHaveValue('Keep this unsaved observation.');
 await expect(select.locator('option[value="'+next.id+'"]')).toHaveCount(1);
 await expect(select.locator('option[value="'+archived.id+'"]')).toHaveCount(0);
 await expect(select.locator('option[value="'+other.id+'"]')).toHaveCount(0);
 expect(requests).toBe(3);
 expect(opened).toEqual(['/'+first.id]);
 await page.getByLabel('Find issues by title').fill('missing');
 await expect(page.getByText('No loaded issues match these filters.')).toBeVisible();
 await page.getByLabel('Find issues by title').fill('patio');
 await select.selectOption(next.id);
 await expect(page.getByRole('alert')).toContainText('The issue timeline did not match the selected unit or version.');
 await expect(page.getByRole('region',{name:'Selected issue timeline'})).toHaveCount(0);
 await expect(page.getByText('Unrelated private observation')).toHaveCount(0);
 mismatch='version';
 await select.selectOption(next.id);
 await expect(page.getByRole('alert')).toContainText('The issue timeline did not match the selected unit or version.');
 await expect(page.getByRole('region',{name:'Selected issue timeline'})).toHaveCount(0);
 mismatch=null;
 await select.selectOption(next.id);
 await expect(page.getByRole('region',{name:'Selected issue timeline'})).toBeVisible();
 expect(opened).toEqual(['/'+first.id,'/'+next.id,'/'+next.id,'/'+next.id]);
 expect(requests).toBe(6);
});

test('390px issue desk verifies the saved exact evidence without another submission',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const id=randomUUID(),unitId=randomUUID(),otherUnit=randomUUID();
 const issue={id,unitId,title:'Synthetic walk-through',dueOn:'2026-12-31',revision:2,status:'routed'};
 const draft={kind:'cure_check',sourceRef:'PHOTO-LOG-1',notes:'Measured after repair.'};
 let writes=0,reads=0,savedId='';
 const row=()=>({id:savedId,order:1,...draft});
 await installBundle(context,({path,method,body,headers})=>{
  expect(headers['x-tenant-id']).toBe(tenantId);
  if(path==='/routing-options')return {status:200,body:{units:[{id:unitId,name:'A-17'}],officers:[]}};
  if(path==='')return {status:200,body:{issues:[issue]}};
  if(method==='PUT'&&path.startsWith('/'+id+'/evidence/')){
   writes++;savedId=path.split('/').at(-1)!;expect(body).toEqual({revision:2,...draft});
   return {status:201,body:{issue:{...issue,revision:3},evidence:{...row(),id:randomUUID()}}};
  }
  if(method==='GET'&&path==='/'+id){
   reads++;
   return {status:200,body:{current:{...issue,unitId:reads===2?otherUnit:unitId,revision:reads>1?3:2,evidence:savedId?[row()]:[]},
    canRoute:false,canAdd:true,canResolve:false}};
  }
  return {status:404};
 });
 await openFixture(page);
 await page.getByLabel('Open existing issue').selectOption(id);
 const timeline=page.getByRole('region',{name:'Selected issue timeline'});
 await timeline.getByLabel('Evidence type').selectOption(draft.kind);
 await timeline.getByLabel('Evidence reference').fill(draft.sourceRef);
 await timeline.getByLabel('Evidence notes').fill(draft.notes);
 await timeline.getByRole('button',{name:'Record evidence reference'}).click();
 const verify=page.getByRole('button',{name:'Check whether the exact evidence was saved'});
 await expect(verify).toBeVisible({timeout:3000});
 await expect(page.getByText('Immutable evidence reference recorded.')).toHaveCount(0);
 await verify.click();
 await expect(page.getByRole('alert')).toContainText('Exact evidence is not confirmed');
 await expect(timeline.getByLabel('Evidence reference')).toHaveValue(draft.sourceRef);
 expect(writes).toBe(1);
 await verify.click();
 await expect(timeline.getByText(draft.notes,{exact:true})).toBeVisible();
 await expect(page.getByText('Immutable evidence reference recorded.')).toBeVisible();
 await expect(verify).toHaveCount(0);
 expect([writes,reads]).toEqual([1,3]);
});


test('390px reviewer relinquishes exact issue assignment and private evidence disappears after receipt recovery',async({page,context})=>{
  const id=randomUUID(),unit={id:randomUUID(),name:'Synthetic unit'},reason='Potential operational conflict requires independent replacement.';
  const original={id,unitId:unit.id,title:'Private issue review',dueOn:'2027-01-15',revision:3,status:'routed'};
  const privateDetail={...original,summary:'Private issue observation never visible after recusal',evidence:[{id:randomUUID(),order:1,kind:'observation',sourceRef:'REFERENCE-1',notes:'Private evidence'}],digest:'a'.repeat(64)};
  let writes=0;
  await page.setViewportSize({width:390,height:844});
  await installBundle(context,({path,method,body})=>{
    if(path==='/routing-options')return {status:200,body:{units:[unit],officers:[]}};
    if(path==='')return {status:200,body:{issues:[original]}};
    if(path==='/'+id&&method==='GET')return {status:200,body:writes?{current:{...original,status:'unrouted',revision:4},canRoute:false,canAdd:false,canResolve:false}:
     {current:privateDetail,canRoute:false,canAdd:false,canResolve:true,canRecuse:true}};
    if(path==='/'+id+'/recuse-reviewer'&&method==='PUT'){
      writes++;expect(body).toEqual({revision:3,reason,confirmed:true});
      return writes===1?{status:200,abort:true}:{status:200,body:{id,unitId:unit.id,revision:4,reviewerRecused:true}};
    }
    return {status:404};
  });
  await openFixture(page);
  await page.getByLabel('Open existing issue').selectOption(id);
  await expect(page.getByText(privateDetail.summary)).toBeVisible();
  await page.getByLabel('Internal recusal reason').fill(reason);
  await page.getByLabel('I relinquish this exact reviewer assignment without deciding the issue.').check();
  await page.getByRole('button',{name:'Recuse from this review'}).click();
  await expect(page.getByText(privateDetail.summary)).toHaveCount(0);
  await page.getByRole('button',{name:'Retry the same recuse'}).click();
  await expect(page.getByText(/Exact reviewer assignment released/)).toBeVisible();
  await expect(page.getByText(privateDetail.summary)).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Record internal resolution'})).toHaveCount(0);
  expect(writes).toBe(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});


test('390px author replaces unavailable investigator while preserving exact private evidence and independent reviewer',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const unit={id:randomUUID(),name:'Fixture unit'},old={id:randomUUID(),name:'Prior investigator'},reviewer={id:randomUUID(),name:'Independent reviewer'},replacement={id:randomUUID(),name:'Available investigator'};
 const id=randomUUID(),row={id,unitId:unit.id,title:'Correction visit',dueOn:'2027-01-01',revision:3,status:'routed',summary:'Actual issue requiring a visit',investigatorId:old.id,reviewerId:reviewer.id,digest:'a'.repeat(64),evidence:[{id:randomUUID(),order:1,kind:'observation',sourceRef:'ORIGINAL-1',notes:'Original immutable evidence'}]};
 let history:unknown[]=[],writes=0;const reason='Prior investigator unavailable for scheduled correction.';
 await installBundle(context,({path,method,body})=>{
  if(path==='/routing-options')return {status:200,body:{units:[unit],officers:[old,reviewer,replacement]}};
  if(path==='')return {status:200,body:{issues:[row]}};
  if(path==='/'+id&&method==='GET')return {status:200,body:{current:row,canRoute:false,canAdd:true,canResolve:false,canReplaceInvestigator:true,investigatorReplacements:history}};
  if(path==='/'+id+'/replace-investigator'&&method==='PUT'){writes++;expect(body).toEqual({revision:3,digest:'a'.repeat(64),oldInvestigatorId:old.id,newInvestigatorId:replacement.id,reason,confirmed:true});const receipt={issueId:id,unitId:unit.id,oldInvestigatorId:old.id,newInvestigatorId:replacement.id,reviewerId:reviewer.id,fromRevision:3,revision:4,sourceDigest:'a'.repeat(64),reason};history=[receipt];row.revision=4;row.investigatorId=replacement.id;return {status:200,body:{issue:row,investigatorReplacement:receipt}};}
  return {status:404};
 });
 await openFixture(page);await page.getByRole('combobox',{name:'Open existing issue'}).selectOption(id);
 await page.getByLabel('Replacement investigator').selectOption(replacement.id);await page.getByLabel('Reason for investigator replacement').fill(reason);await page.getByLabel('Replace this exact investigator without changing the evidence or independent reviewer.').check();await page.getByRole('button',{name:'Assign replacement investigator'}).click();
 await expect(page.getByText(/Replacement investigator assigned/)).toBeVisible();await expect(page.getByText('Original immutable evidence')).toBeVisible();await expect(page.getByText('Prior investigator replacement at revision 4: '+reason)).toBeVisible();expect(writes).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});


test('390px author creates exact new cure reinspection with explicitly selected independent officers in one action',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});const id=randomUUID(),next=randomUUID(),unitId=randomUUID(),investigatorId=randomUUID(),reviewerId=randomUUID(),digest='a'.repeat(64),resolutionHash='b'.repeat(64),dueOn='2027-01-04',plan='Inspect the anchor and retain a fresh measurement.';
 const original={id,unitId,title:'Current issue',dueOn,revision:4,status:'reviewed',digest,resolutionHash,resolutionReason:'No measured result.',outcome:'insufficient_evidence'};
 const fresh={id:next,unitId,title:original.title,dueOn,revision:2,status:'routed',summary:plan,evidence:[],investigatorId,reviewerId};let writes=0;
 await installBundle(context,({path,method,body})=>{
  if(path==='/routing-options')return {status:200,body:{units:[{id:unitId,name:'Synthetic unit'}],officers:[{id:investigatorId,name:'Investigator'},{id:reviewerId,name:'Independent reviewer'}]}};
  if(path==='')return {status:200,body:{issues:[original]}};
  if(path==='/'+id&&method==='GET')return {status:200,body:{current:original,canRoute:false,canAdd:false,canResolve:false,reinspection:{canOpen:true,earliestDue:'2027-01-01',successor:null}}};
  if(path==='/'+id+'/reinspection'&&method==='PUT'){writes++;expect(body).toEqual({revision:4,digest,resolutionHash,dueOn,plan,routing:{investigatorId,reviewerId},confirmed:true});return {status:201,body:{issue:fresh}};}
  if(path==='/'+next&&method==='GET')return {status:200,body:{current:fresh,canRoute:false,canAdd:true,canResolve:false,predecessor:{id,resolutionHash}}};return {status:404};
 });await openFixture(page);await page.getByRole('combobox',{name:'Open existing issue'}).selectOption(id);
 const form=page.getByRole('form',{name:'Start linked internal reinspection'});await form.getByLabel('New internal check due date').fill(dueOn);await form.getByLabel('New reinspection plan').fill(plan);await form.getByLabel('Assign fresh independent officers now').check();await form.getByLabel('New investigator').selectOption(investigatorId);await form.getByLabel('New independent reviewer').selectOption(reviewerId);await form.getByLabel('I am opening a new check, not recording a cure.').check();await form.getByRole('button',{name:'Open exact internal reinspection'}).click();
 await expect(page.getByText('New internal reinspection assigned. Prior review remains unchanged; no notice sent.')).toBeVisible();expect(writes).toBe(1);
});

test('390px assigned investigator records distinct field observations and checks saved round without replay',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const unit={id:randomUUID(),name:'Synthetic courtyard'},investigator={id:randomUUID(),name:'Assigned investigator'},reviewer={id:randomUUID(),name:'Independent reviewer'};
 const rows=[1,2].map(i=>({id:randomUUID(),unitId:unit.id,title:'Physical issue '+i,dueOn:'2026-12-31',revision:2,status:'routed',
   summary:'Separate private issue '+i,investigatorId:investigator.id,reviewerId:reviewer.id,evidence:[],digest:String(i).repeat(64)}));
 let writes=0,reads=0,command:any,receipts:any;
 await installBundle(context,({path,method,body})=>{
  if(path==='/routing-options')return {status:200,body:{units:[unit],officers:[investigator,reviewer]}};
  if(path==='')return {status:200,body:{issues:writes?rows.map(r=>({...r,revision:3})):rows}};
  const row=rows.find(r=>path==='/'+r.id);
  if(row&&method==='GET')return {status:200,body:{current:row,canAdd:true,canRoute:false,canResolve:false,canFieldRound:true}};
  if(path==='/field-observation-round'&&method==='PUT'){writes++;command=body;expect(command.eachObservedConfirmed).toBe(true);
   expect(command.entries.map((e:any)=>[e.issueId,e.notes,e.sourceRef])).toEqual(rows.map((r,i)=>[r.id,'Personally observed '+i,'ROUND-00'+i]));
   receipts=command.entries.map((e:any)=>({...e,revision:3,order:1}));return {status:201,abort:true};}
  if(path==='/field-observation-round/recover'&&method==='POST'){reads++;expect(body).toEqual(command);return {status:200,body:{receipts}};}
  return {status:404};
 });
 await openFixture(page);
 for(const row of rows){await page.getByLabel('Open existing issue').selectOption(row.id);await page.getByRole('button',{name:'Add exact issue to field round'}).click();}
 const form=page.getByRole('form',{name:'Separate assigned field observations'});
 for(let i=0;i<rows.length;i++){const group=form.getByRole('group',{name:rows[i].title});await group.getByLabel('Separate physical evidence reference').fill('ROUND-00'+i);await group.getByLabel('Separate observed findings').fill('Personally observed '+i);await group.getByLabel('I personally observed this exact issue and reference.').check();}
 await form.getByLabel('Each separate observation is confirmed.').check();await form.getByRole('button',{name:'Record separate field observations'}).click();await page.getByRole('button',{name:'Check saved field observation round'}).click();
 await expect(page.getByText('Separate field observations recorded for independent review. No case outcome or notice was created.')).toBeVisible();expect(writes).toBe(1);expect(reads).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('390px independent reviewer records separate internal issue outcomes and recovers exact receipts',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const unit={id:randomUUID(),name:'Synthetic property'},investigator={id:randomUUID(),name:'Assigned investigator'},reviewer={id:randomUUID(),name:'Independent reviewer'};
 const rows=[1,2].map(i=>({id:randomUUID(),unitId:unit.id,title:'Review issue '+i,dueOn:'2026-12-31',revision:3,status:'routed',summary:'Separate private review '+i,investigatorId:investigator.id,reviewerId:reviewer.id,digest:String(i).repeat(64),
  evidence:[{id:randomUUID(),order:1,kind:i===1?'observation':'cure_check',sourceRef:'FIELD-0'+i,notes:'Actual observed finding '+i}]}));
 let writes=0,reads=0,command:any,receipts:any;
 await installBundle(context,({path,method,body})=>{
  if(path==='/routing-options')return {status:200,body:{units:[unit],officers:[investigator,reviewer]}};
  if(path==='')return {status:200,body:{issues:writes?rows.map(r=>({...r,status:'reviewed'})):rows}};
  const row=rows.find(r=>path==='/'+r.id);
  if(row&&method==='GET')return {status:200,body:{current:row,canAdd:false,canRoute:false,canResolve:true}};
  if(path==='/independent-review-round'&&method==='PUT'){writes++;command=body;expect(command.eachIndependentlyReviewed).toBe(true);
   expect(command.entries.map((e:any)=>[e.issueId,e.outcome,e.reason])).toEqual(rows.map((r,i)=>[r.id,i===0?'insufficient_evidence':'cure_recorded','Separate review '+i]));
   receipts=command.entries.map((e:any)=>({issueId:e.issueId,unitId:e.unitId,revision:e.revision,outcome:e.outcome,resolutionHash:createHash('sha256').update(JSON.stringify([e.digest,e.outcome,e.reason])).digest('hex'),resolvedAt:'2026-12-29T12:00:00Z'}));return {status:201,abort:true};}
  if(path==='/independent-review-round/recover'&&method==='POST'){reads++;expect(body).toEqual(command);return {status:200,body:{receipts}};}
  return {status:404};
 });
 await openFixture(page);
 for(const row of rows){await page.getByLabel('Open existing issue').selectOption(row.id);await page.getByRole('button',{name:'Add exact issue to independent review round'}).click();}
 const form=page.getByRole('form',{name:'Separate independent internal issue reviews'});
 for(let i=0;i<rows.length;i++){const group=form.getByRole('group',{name:rows[i].title});await group.getByLabel('Separate internal outcome').selectOption(i===0?'insufficient_evidence':'cure_recorded');await group.getByLabel('Separate review reason').fill('Separate review '+i);await group.getByLabel('I independently reviewed all evidence for this exact issue.').check();}
 await form.getByLabel('Each separate internal review is verified.').check();await form.getByRole('button',{name:'Record separate independent reviews'}).click();await page.getByRole('button',{name:'Check saved independent review round'}).click();
 await expect(page.getByText('Separate internal review outcomes recorded. No notice, enforcement or financial action was created.')).toBeVisible();expect(writes).toBe(1);expect(reads).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
test('390px original issue author revises native internal follow-up date and recovers exact lost reply without another write',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const unit={id:randomUUID(),name:'Synthetic follow-up unit'},id=randomUUID();
 let state:any={id,unitId:unit.id,title:'Routine internal review',dueOn:'2027-01-02',revision:3,status:'routed',digest:'a'.repeat(64),investigatorId:randomUUID(),reviewerId:randomUUID(),evidence:[]};
 let writes=0,reads=0,receipt:any=null;
 await installBundle(context,({path,method,body})=>{
  if(path==='/routing-options')return {status:200,body:{units:[unit],officers:[]}};
  if(path==='')return {status:200,body:{issues:[state]}};
  if(path==='/'+id&&method==='GET'){reads++;return {status:200,body:{current:state,canRoute:false,canAdd:false,canResolve:false,canRescheduleFollowUp:true,followUpHistory:receipt?[receipt]:[]}};}
  if(path==='/'+id+'/internal-follow-up'&&method==='PUT'){
   writes++;expect(body).toEqual({revision:3,digest:'a'.repeat(64),oldDueOn:'2027-01-02',newDueOn:'2027-01-09',reason:'Internal team availability changed.',internalOnlyConfirmed:true});
   receipt={issueId:id,unitId:unit.id,fromRevision:3,revision:4,oldDueOn:'2027-01-02',newDueOn:'2027-01-09',sourceDigest:'a'.repeat(64),reason:'Internal team availability changed.'};
   state={...state,revision:4,dueOn:receipt.newDueOn,digest:'b'.repeat(64)};return {status:200,abort:true};
  }
  if(path==='/'+id+'/internal-follow-up/recover'&&method==='POST'){expect(body).toMatchObject({revision:3,newDueOn:'2027-01-09'});return {status:200,body:{issue:state,followUp:receipt}};}
  return {status:404};
 });
 await openFixture(page);await page.getByLabel('Open existing issue').selectOption(id);
 const form=page.getByRole('form',{name:'Revise internal follow-up date'});
 await form.getByLabel('New internal follow-up date').fill('2027-01-09');
 await form.getByLabel('Internal scheduling reason').fill('Internal team availability changed.');
 await form.getByRole('checkbox').check();await form.getByRole('button',{name:'Save internal follow-up revision'}).click();
 await page.getByRole('button',{name:'Check saved internal follow-up revision'}).click();
 await expect(page.getByText('Internal follow-up date revised; original evidence and independent reviewer retained. No notice sent.')).toBeVisible();
 await expect(page.getByText('Prior internal follow-up revision 4: 2027-01-02 to 2027-01-09. Internal team availability changed.')).toBeVisible();
 expect(writes).toBe(1);expect(reads).toBe(2);
});
