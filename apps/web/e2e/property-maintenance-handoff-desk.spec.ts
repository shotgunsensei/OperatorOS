import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47961';
const root='/api/modules/hoa-property-management/maintenance-handoffs';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyMaintenanceHandoffDesk from './PropertyMaintenanceHandoffDesk';
      createRoot(document.getElementById('root')!).render(<PropertyMaintenanceHandoffDesk tenantId={${JSON.stringify(tenantId)}}/>);`,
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
  page.on('response',response=>{if(response.url()===origin+root)access=true;});
  await page.goto(origin+'/portal');
  await expect.poll(()=>access||errors.length>0,{message:'Ownership fixture never fetched access or surfaced a runtime error'}).toBe(true);
  expect(errors,'Preventive fixture runtime errors').toEqual([]);
}

test('390px maintenance queue refuses to open a mismatched handoff receipt',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const wanted={id:randomUUID(),caseId:randomUUID(),unitId:randomUUID(),sourceVersion:3,title:'Requested synthetic handoff',dueOn:'2026-12-01',state:'routed'};
  const other={...wanted,unitId:randomUUID(),title:'Wrong synthetic handoff',snapshotDigest:'b'.repeat(64)};
  let writes=0;
  await installBundle(context,({path,method})=>{
    if(method==='PUT')writes++;
    if(method==='GET'&&path==='')return {status:200,body:{sources:[],queue:[wanted],officers:[]}};
    if(method==='GET'&&path==='/'+wanted.id)return {status:200,body:{handoff:other,sourceCurrent:true,
      canRecord:true,canAccept:true,canSupersede:true,canReplace:false}};
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('combobox',{name:'Open my handoff',exact:true}).selectOption(wanted.id);
  await expect(page.getByRole('alert')).toContainText('Reload before continuing.');
  await expect(page.getByRole('region',{name:'Handoff evidence timeline'})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Record immutable work evidence',exact:true})).toHaveCount(0);
  expect(writes).toBe(0);
});

test('390px maintenance handoff separates confirmed source, officer evidence and manager acceptance',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const source={id:randomUUID(),unitId:randomUUID(),unitName:'Synthetic Pines · A-4',status:'under_review',version:3,digest:'a'.repeat(64)};
  const officer={id:randomUUID(),name:'Synthetic Maintenance Officer'};
  let toOfficer=false;
  let row:Record<string,unknown>|null=null;
  let accepts=0,finishAttempts=0;
  const title='Synthetic latch handoff';
  await installBundle(context,({path,method,body})=>{
    if(path===''&&method==='GET')return {status:200,body:{sources:[source],queue:row?[{...row,timing:'overdue'}]:[],officers:[officer]}};
    if(method==='PUT'&&/^\/[^/]+$/.test(path)){
      expect(body).toEqual({caseId:source.id,sourceVersion:3,sourceDigest:source.digest,replacesId:null,title,
        scope:'Fictional public latch repair follow-through.',dueOn:'2026-12-01',assigneeId:officer.id,sourceConfirmed:true});
      row={...(body as Record<string,unknown>),id:path.slice(1),unitId:source.unitId,state:'routed',snapshotDigest:'b'.repeat(64)};
      return {status:201,body:row};
    }
    if(method==='PUT'&&path.endsWith('/evidence')&&row){
      expect(toOfficer).toBe(true);
      expect(body).toEqual({reference:'FIXTURE-REPAIR-LOG',note:'The fictional latch repair evidence was retained.'});
      row={...row,state:'evidence_recorded',evidenceRef:'FIXTURE-REPAIR-LOG',evidenceNote:'The fictional latch repair evidence was retained.',
        snapshotDigest:'c'.repeat(64)};
      return {status:200,body:row};
    }
    if(method==='PUT'&&path.endsWith('/finish')&&row){
      expect(toOfficer).toBe(false);
      expect(body).toEqual({snapshotDigest:'c'.repeat(64),outcome:'accepted',reason:'Verified the fictional service log.',internalOnlyConfirmed:true});
      finishAttempts++;
      if(row.state!=='accepted')accepts++;
      row={...row,state:'accepted',outcomeHash:'d'.repeat(64),outcomeNote:'Verified the fictional service log.'};
      return {status:200,body:finishAttempts===1?{...row,id:randomUUID()}:row};
    }
    if(method==='GET'&&row&&path==='/'+row.id)return {status:200,body:{handoff:row,sourceCurrent:true,
      canRecord:toOfficer&&row.state==='routed',canAccept:!toOfficer&&row.state==='evidence_recorded',
      canSupersede:!toOfficer&&row.state!=='accepted',canReplace:false}};
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('combobox',{name:'Reviewed concern receipt',exact:true}).selectOption(source.id);
  await page.getByLabel('Handoff title',{exact:true}).fill(title);
  await page.getByLabel('Sanitized operational scope',{exact:true}).fill('Fictional public latch repair follow-through.');
  await page.getByRole('combobox',{name:'Internal officer',exact:true}).selectOption(officer.id);
  await page.getByLabel('Follow-up due date',{exact:true}).fill('2026-12-01');
  await page.getByRole('checkbox',{name:/I verified the exact reviewed source/}).check();
  await page.getByRole('button',{name:'Record private handoff',exact:true}).click();
  await expect(page.getByText('Assigned internally · Due 2026-12-01',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Record immutable work evidence',exact:true})).toHaveCount(0);
  toOfficer=true;
  await page.reload();
  const select=page.getByRole('combobox',{name:'Open my handoff',exact:true});
  await select.selectOption({label:title+' · Overdue · 2026-12-01'});
  await page.getByLabel('Internal work evidence reference',{exact:true}).fill('FIXTURE-REPAIR-LOG');
  await page.getByLabel('Work evidence notes',{exact:true}).fill('The fictional latch repair evidence was retained.');
  await page.getByRole('button',{name:'Record immutable work evidence',exact:true}).click();
  await expect(page.getByText(/Retained evidence FIXTURE-REPAIR-LOG/)).toBeVisible();
  await expect(page.getByRole('button',{name:'Accept exact evidence',exact:true})).toHaveCount(0);
  toOfficer=false;
  await page.reload();
  await select.selectOption({label:title+' · Overdue · 2026-12-01'});
  await page.getByLabel('Accept exact evidence reason',{exact:true}).fill('Verified the fictional service log.');
  const acceptForm=page.locator('form').filter({has:page.getByRole('button',{name:'Accept exact evidence',exact:true})});
  await acceptForm.getByRole('checkbox',{name:/I verified this exact internal handoff/}).check();
  await acceptForm.getByRole('button',{name:'Accept exact evidence',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Could not confirm');
  await expect(page.getByText('Exact handoff outcome recorded.',{exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Retry the same handoff operation'}).click();
  await expect(page.getByText(/Outcome receipt: d{64}/)).toBeVisible();
  expect(finishAttempts).toBe(2);
  expect(accepts).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px manager returns exact private evidence, then only the same internal officer records fresh proof',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});
 const id=randomUUID(),next=randomUUID(),caseId=randomUUID(),unitId=randomUUID(),expected='a'.repeat(64),dueOn='2026-12-25';
 const old={id,caseId,unitId,title:'Synthetic latch handoff',sourceVersion:3,replacesId:null,state:'evidence_recorded',dueOn:'2026-12-01',
   scope:'Check the shared latch.',snapshotDigest:expected,evidenceRef:'PRIVATE-ORIGINAL-001',evidenceNote:'The old incomplete evidence remains.'};
 const scope='Measure whether the serviced latch engages from both sides.',reason='The original log did not record both latch directions.';
 const fresh={id:next,caseId,unitId,title:old.title,sourceVersion:3,replacesId:id,state:'routed',dueOn,scope,snapshotDigest:'c'.repeat(64)};
 let saved=false,officer=false,posted=false,attempts=0;
 await installBundle(context,({path,method,headers,body})=>{
  expect(headers['x-tenant-id']).toBe(tenantId);
  if(path==='')return {status:200,body:{sources:[],officers:[],queue:saved?[fresh,{...old,state:'superseded'}]:[old]}};
  if(path==='/'+id&&method==='GET')return {status:200,body:{
   handoff:saved?{...old,state:'superseded',outcomeNote:reason,outcomeHash:'b'.repeat(64)}:old,sourceCurrent:true,
   canRecord:false,canAccept:!officer&&!saved,canSupersede:!officer&&!saved,canReplace:false,canReturnForCorrection:!officer&&!saved,
   correctionEarliestDue:'2026-12-14',...(saved?{correctedSuccessor:{id:next,dueOn}}:{}),
  }};
  if(path==='/'+id+'/return-for-correction'&&method==='PUT'){
   attempts++;
   expect(officer).toBe(false);
   expect(body).toEqual({snapshotDigest:expected,scope,dueOn,reason,returnConfirmed:true});
   saved=true;
   return attempts===1?{status:201,abort:true}:{status:200,body:{handoff:fresh}};
  }
  if(path==='/'+next&&method==='GET')return {status:200,body:{
   handoff:posted?{...fresh,state:'evidence_recorded',evidenceRef:'PRIVATE-NEW-002',evidenceNote:'Both directions measured in a fresh check.'}:fresh,
   sourceCurrent:true,canRecord:officer&&!posted,canAccept:!officer&&posted,canSupersede:!officer,canReplace:false,
   canReturnForCorrection:!officer&&posted,returnedFrom:{id,reason},
  }};
  if(path==='/'+next+'/evidence'&&method==='PUT'){
   expect(officer).toBe(true);
   expect(body).toEqual({reference:'PRIVATE-NEW-002',note:'Both directions measured in a fresh check.'});
   posted=true;return {status:200,body:{...fresh,state:'evidence_recorded',evidenceRef:'PRIVATE-NEW-002',evidenceNote:'Both directions measured in a fresh check.'}};
  }
  return {status:404};
 });
 await openFixture(page);
 const selection=page.getByRole('combobox',{name:'Open my handoff'}),detail=page.getByRole('region',{name:'Handoff evidence timeline'});
 await selection.selectOption(id);
 const send=detail.getByRole('button',{name:'Return proof and assign the corrected work'});
 await expect(send).toBeDisabled();
 await detail.getByLabel('Why the evidence needs correction').fill(reason);
 await detail.getByLabel('Corrected sanitized scope').fill(scope);
 await detail.getByLabel('Corrected work due date').fill(dueOn);
 await detail.getByRole('checkbox',{name:'I am returning the exact evidence for a fresh internal check.'}).check();
 await send.click();
 await expect(page.getByRole('alert')).toContainText('Could not confirm');
 await expect(selection).toBeDisabled();
 await page.getByRole('button',{name:'Retry the same handoff operation'}).click();
 await expect(detail.getByText(scope,{exact:true})).toBeVisible();
 await expect(detail.getByRole('button',{name:'Accept exact evidence'})).toHaveCount(0);
 await expect(detail.getByRole('button',{name:'Record immutable work evidence'})).toHaveCount(0);
 await detail.getByRole('button',{name:'Open returned evidence history'}).click();
 await expect(detail.getByText(/Retained evidence PRIVATE-ORIGINAL-001/)).toBeVisible();
 await expect(detail.getByRole('button',{name:'Accept exact evidence'})).toHaveCount(0);
 officer=true;
 await page.reload();
 await selection.selectOption(next);
 await detail.getByLabel('Internal work evidence reference').fill('PRIVATE-NEW-002');
 await detail.getByLabel('Work evidence notes').fill('Both directions measured in a fresh check.');
 await detail.getByRole('button',{name:'Record immutable work evidence'}).click();
 await expect(detail.getByText(/Retained evidence PRIVATE-NEW-002/)).toBeVisible();
 expect(attempts).toBe(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px opens the exact earliest review without searching evidence notes or discarding a draft',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const unitId=randomUUID();
  const row=(dueOn:string,state:string,yourRole:string)=>({id:randomUUID(),caseId:randomUUID(),unitId,sourceVersion:3,
    replacesId:null,title:'Synthetic exterior latch',dueOn,state,yourRole,timing:'overdue'});
  const assigned=row('2026-12-01','evidence_recorded','assigned'),first=row('2026-12-02','evidence_recorded','author'),
    second=row('2026-12-04','evidence_recorded','author'),later=row('2026-12-06','routed','assigned');
  let mismatched=true,writes=0;
  const reads:string[]=[];
  await installBundle(context,({path,method})=>{
    if(method!=='GET'){writes++;return {status:400};}
    if(path==='')return {status:200,body:{sources:[],queue:[assigned,first,second,later],officers:[]}};
    reads.push(path);
    if(path==='/'+first.id)return {status:200,body:{handoff:{...first,unitId:mismatched?randomUUID():unitId,
      scope:'Check the fictional shared latch.',snapshotDigest:'a'.repeat(64)},sourceCurrent:true,canAccept:true,
      canRecord:false,canSupersede:true,canReplace:false}};
    return {status:404};
  });
  await openFixture(page);
  const pick=page.getByRole('combobox',{name:'Filter my maintenance handoffs',exact:true});
  const detail=page.getByRole('region',{name:'Handoff evidence timeline'});
  await pick.selectOption('review');
  const select=page.getByRole('combobox',{name:'Open my handoff',exact:true});
  await expect(select.getByRole('option')).toHaveCount(3);
  await expect(select.getByRole('option').nth(1)).toContainText(first.caseId.slice(-6));
  const next=page.getByRole('button',{name:'Open earliest evidence for my review',exact:true});
  await next.click();
  await expect(page.getByRole('alert')).toContainText('The exact review changed');
  await expect(detail).toHaveCount(0);
  expect(reads).toEqual(['/'+first.id]);
  mismatched=false;
  await next.click();
  await expect(detail.getByText('Check the fictional shared latch.',{exact:true})).toBeVisible();
  await expect(detail.getByRole('heading',{name:first.title})).toBeFocused();
  await detail.getByLabel('Accept exact evidence reason',{exact:true}).fill('Reviewed the fictional latch attachment.');
  await pick.selectOption('assigned');
  await expect(select.getByRole('option')).toHaveCount(4);
  await expect(detail.getByLabel('Accept exact evidence reason',{exact:true})).toHaveValue('Reviewed the fictional latch attachment.');
  expect(reads).toEqual(['/'+first.id,'/'+first.id]);
  expect(writes).toBe(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px private maintenance search finds an exact loaded receipt without closing the active evidence draft',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const current={id:randomUUID(),caseId:randomUUID(),unitId:randomUUID(),sourceVersion:3,title:'Synthetic repeated inspection',dueOn:'2027-01-14',state:'routed',yourRole:'assigned'};
  const other={...current,id:randomUUID(),caseId:randomUUID(),unitId:randomUUID(),dueOn:'2027-01-16'};
  const visited:string[]=[];
  await installBundle(context,({path,method})=>{
    visited.push(method+' '+path);
    if(path===''&&method==='GET')return {status:200,body:{sources:[],queue:[current,other],officers:[]}};
    if(path==='/'+current.id&&method==='GET')return {status:200,body:{handoff:current,sourceCurrent:true,canRecord:true,
      canAccept:false,canSupersede:false,canReplace:false}};
    return {status:404};
  });
  await openFixture(page);
  const picker=page.getByRole('combobox',{name:'Open my handoff',exact:true});
  await picker.selectOption(current.id);
  const editor=page.getByLabel('Internal work evidence reference',{exact:true});
  await editor.fill('UNSAVED-INSPECTION-42');
  const search=page.getByRole('searchbox',{name:'Find loaded handoffs',exact:true});
  await search.fill(other.caseId.toUpperCase());
  await expect(page.getByText('1 of 2 loaded handoffs · Current handoff stays open.',{exact:true})).toBeVisible();
  await expect(picker.locator('option[value="'+other.id+'"]')).toHaveCount(1);
  await expect(picker.locator('option[value="'+current.id+'"]')).toHaveText(/Currently open/);
  await expect(editor).toHaveValue('UNSAVED-INSPECTION-42');
  await search.fill(randomUUID());
  await expect(page.getByText('No loaded handoffs match this search.')).toBeVisible();
  await expect(picker.locator('option[value="'+other.id+'"]')).toHaveCount(0);
  await search.fill('repeated');
  await expect(page.getByText('2 of 2 loaded handoffs',{exact:true})).toBeVisible();
  await expect(editor).toHaveValue('UNSAVED-INSPECTION-42');
  expect(visited).toEqual(['GET ','GET /'+current.id]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});


test('390px manager reschedules unstarted private maintenance to an existing eligible officer',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});const oldOfficer=randomUUID(),newOfficer=randomUUID(),successor=randomUUID();
 const old={id:randomUUID(),caseId:randomUUID(),unitId:randomUUID(),sourceVersion:3,replacesId:null,title:'Unstarted fixture handoff',scope:'Inspect the exterior latch.',dueOn:'2027-01-04',state:'routed',snapshotDigest:'a'.repeat(64),assignedOfficerId:oldOfficer};
 const next={...old,id:successor,replacesId:old.id,dueOn:'2027-01-05',assignedOfficerId:newOfficer,snapshotDigest:'b'.repeat(64)};let writes=0;
 await installBundle(context,({path,method,body})=>{
  if(path==='')return {status:200,body:{sources:[],queue:[{...(writes?next:old),yourRole:'author'}],officers:[{id:oldOfficer,name:'Original officer'},{id:newOfficer,name:'Available officer'}]}};
  if(path==='/'+old.id&&method==='GET')return {status:200,body:{handoff:old,sourceCurrent:true,canRecord:false,canAccept:false,canSupersede:true,canReplace:false,canReschedule:true,rescheduleEarliestDue:'2027-01-01'}};
  if(path==='/'+old.id+'/reschedule'&&method==='PUT'){writes++;expect(body).toEqual({snapshotDigest:old.snapshotDigest,assigneeId:newOfficer,dueOn:next.dueOn,reason:'Original officer unavailable.',internalOnlyConfirmed:true});return {status:201,body:{handoff:next}};}
  if(path==='/'+next.id&&method==='GET')return {status:200,body:{handoff:next,sourceCurrent:true,canRecord:false,canAccept:false,canSupersede:true,canReplace:false,canReschedule:true,rescheduleEarliestDue:'2027-01-01'}};
  return {status:404};
 });await openFixture(page);await page.getByRole('combobox',{name:'Open my handoff',exact:true}).selectOption(old.id);
 const form=page.getByRole('form',{name:'Reschedule unstarted internal maintenance'});await form.getByLabel('Internal officer').selectOption(newOfficer);await form.getByLabel('New work due date').fill(next.dueOn);await form.getByLabel('Operational reschedule reason').fill('Original officer unavailable.');await form.getByRole('checkbox').check();await form.getByRole('button',{name:'Save replacement maintenance assignment'}).click();
 await expect(page.getByText('Internal work rescheduled. Prior assignment retained in history; no notice sent.')).toBeVisible();expect(writes).toBe(1);
});


test('390px original manager atomically replaces stale maintenance from exact current reviewed source',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});const officer=randomUUID(),successor=randomUUID(),sourceDigest='c'.repeat(64);
 const old={id:randomUUID(),caseId:randomUUID(),unitId:randomUUID(),sourceVersion:3,replacesId:null,title:'Changed fixture concern',scope:'Inspect exterior latch.',dueOn:'2027-01-04',state:'evidence_recorded',snapshotDigest:'a'.repeat(64),assignedOfficerId:officer,evidenceRef:'ORIGINAL-LOG'};
 const next={...old,id:successor,replacesId:old.id,sourceVersion:4,sourceDigest,scope:'Inspect both sides of exterior latch.',state:'routed',evidenceRef:null,snapshotDigest:'b'.repeat(64)};let writes=0;
 await installBundle(context,({path,method,body})=>{
  if(path==='')return {status:200,body:{sources:[],queue:[{...(writes?next:old),yourRole:'author'}],officers:[{id:officer,name:'Eligible officer'}]}};
  if(path==='/'+old.id&&method==='GET')return {status:200,body:{handoff:old,sourceCurrent:false,canRecord:false,canAccept:false,canSupersede:true,canReplace:false,rebaseSource:{version:4,digest:sourceDigest,earliestDue:'2027-01-01'}}};
  if(path==='/'+old.id+'/rebase-source'&&method==='PUT'){writes++;expect(body).toEqual({snapshotDigest:old.snapshotDigest,sourceVersion:4,sourceDigest,scope:next.scope,assigneeId:officer,dueOn:next.dueOn,reason:'Reviewed changed scope.',currentSourceConfirmed:true});return {status:201,body:{handoff:next}};}
  if(path==='/'+next.id&&method==='GET')return {status:200,body:{handoff:next,sourceCurrent:true,canRecord:false,canAccept:false,canSupersede:true,canReplace:false}};
  return {status:404};
 });await openFixture(page);await page.getByRole('combobox',{name:'Open my handoff',exact:true}).selectOption(old.id);
 const form=page.getByRole('form',{name:'Replace stale maintenance source'});await form.getByLabel('Replacement internal scope').fill(next.scope);await form.getByLabel('Reason for replacing stale source').fill('Reviewed changed scope.');await form.getByRole('checkbox').check();await form.getByRole('button',{name:'Replace from current reviewed concern'}).click();
 await expect(page.getByText('Replacement work assigned from the newly reviewed source. Original assignment and evidence retained; no notice sent.')).toBeVisible();expect(writes).toBe(1);
 await expect(form).toHaveCount(0);expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
