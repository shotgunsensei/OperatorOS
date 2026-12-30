import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

for(const missed of [false,true])test('assigned Permit technician retries a blocked warranty handback without accepting a repair: '+(missed?'missed window':'parts needed'), async ({page})=>{
 await page.setViewportSize({width:390,height:844});
 const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {ConstructionWarrantyAssignedService} from './src/components/industry/ConstructionWarrantyAssignedService';localStorage.setItem('activeTenantId','lab-org');createRoot(document.querySelector('main')).render(<ConstructionWarrantyAssignedService tenantId="lab-org" projectId="job-a" claimId="claim-syn" canManage={false} canWrite/>);`,loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'permit-warranty-handback.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});

 const origin='http://127.0.0.1:42017',api='/api/modules/permit-warranty/projects/job-a/warranty/claim-syn/service-dispatch';let visit:{id:string;version:number;status:string;canHandBack:boolean;canReportMissedWindow:boolean;canSubmit:boolean;data:Record<string,string>}={id:'visit-syn',version:2,status:missed?'assigned':'arrived',canHandBack:true,canReportMissedWindow:missed,canSubmit:!missed,data:{projectId:'job-a',claimId:'claim-syn',assigneeId:'worker-a',startsAt:'2027-01-01T10:00:00Z',endsAt:'2027-01-01T11:00:00Z',...(missed?{}:{arrivedBy:'worker-a',arrivedAt:'2027-01-01T10:06:00Z'})}};
let submissions=0;
const detail=missed?'Synthetic scheduled visit did not happen.':'Synthetic bracket needed.';
await page.route('**/*',async r=>{const u=new URL(r.request().url());if(u.origin!==origin)return r.abort();if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<main></main>'});if(u.pathname===api)return r.fulfill({json:{visits:[visit]}});if(u.pathname===api+'/visit-syn'&&r.request().method()==='PATCH'){submissions++;expect(r.request().headers()['x-tenant-id']).toBe('lab-org');expect(r.request().postDataJSON()).toEqual({action:'hand_back',expectedVersion:2,reasonCode:missed?'scheduled_window_missed':'parts_required',detail});if(submissions===1)return r.fulfill({status:503,json:{error:'Temporary synthetic interruption. Try again.'}});visit={...visit,version:3,status:'handed_back',canHandBack:false,canSubmit:false,data:{...visit.data,handbackBy:'worker-a',handbackFromState:visit.status,handbackFromVersion:2,handbackAt:'2027-01-01T10:15:00Z',handbackReasonCode:missed?'scheduled_window_missed':'parts_required',handbackDetail:detail}};return r.fulfill({json:{visit}});}return r.abort();});
await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});await page.getByText('Hand back this visit',{exact:true}).click();await expect(page.locator('select[name=reasonCode] option[value=scheduled_window_missed]')).toHaveCount(missed?1:0);await page.getByLabel('Handback reason').selectOption(missed?'scheduled_window_missed':'parts_required');await page.getByLabel('Internal detail').fill(detail);await page.getByRole('button',{name:'Send to internal review'}).click();await expect(page.getByRole('alert')).toContainText('Temporary synthetic interruption');await page.getByRole('button',{name:'Send to internal review'}).click();await expect(page.getByRole('status')).toContainText('No repair was accepted');await expect(page.getByText(missed?'Handback: Scheduled visit window missed':'Handback: Parts needed',{exact:false})).toBeVisible();await expect(page.getByRole('button',{name:'Submit repair proof'})).toHaveCount(0);
expect(submissions).toBe(2);
});

test('390px warranty hold owner cannot release it; an independent manager can',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const origin='http://127.0.0.1:42017',api='/api/modules/permit-warranty/projects/job-a/warranty/claim-syn/service-dispatch';
 const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {ConstructionWarrantyAssignedService} from './src/components/industry/ConstructionWarrantyAssignedService';localStorage.setItem('activeTenantId','lab-org');createRoot(document.querySelector('main')).render(<ConstructionWarrantyAssignedService tenantId="lab-org" projectId="job-a" claimId="claim-syn" claimVersion={7} claimStatus="scheduled" canManage canWrite/>);`,loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'permit-independent-hold.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 let independent=false,released=false,writes=0;
 const hold={id:'held-01',action:'hold',reviewOn:'2027-01-01',reason:'Waiting for a verified component.',createdAt:'2027-01-01T10:15:00Z'};
 await page.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.origin!==origin)return route.abort();
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width, initial-scale=1"><main></main>'});
   const review={...hold,...(released?{id:'released-01',action:'release',reason:'Verified replacement is ready.'}:{})};
   if(url.pathname.endsWith('/inspection-corrections/team'))return route.fulfill({json:{team:[]}});
   if(url.pathname===api)return route.fulfill({json:{visits:[{id:'visit-syn',version:3,status:'handed_back',
    canReviewHold:true,canReleaseHold:independent&&!released,canAmendHold:!independent,holdReview:review,holdHistory:[hold],
    data:{startsAt:'2027-01-01T10:00:00Z',endsAt:'2027-01-01T11:00:00Z'}}]}});
   if(url.pathname===api+'/visit-syn/handback-review'&&req.method()==='POST'){
     expect(independent).toBe(true);writes++;
     expect(req.postDataJSON()).toMatchObject({action:'release',expectedClaimVersion:7,expectedVisitVersion:3,
       previousReviewId:'held-01',reason:'Verified replacement is ready.'});
     released=true;return route.fulfill({json:{review,replayed:false}});
   }
   return route.abort();
 });
 const open=async()=>{await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
   await page.getByText('Review handed-back visit',{exact:true}).click();};
 await open();
 await expect(page.getByText('A different current manager must release this hold.')).toBeVisible();
 await expect(page.getByRole('button',{name:'Release internal hold'})).toHaveCount(0);
 expect(writes).toBe(0);
 independent=true;await open();
 await expect(page.getByRole('button',{name:'Record internal hold'})).toHaveCount(0);
 await page.getByLabel('Release reason').fill('Verified replacement is ready.');
 await page.getByRole('button',{name:'Release internal hold'}).click();
 await expect(page.getByRole('status')).toContainText('Internal hold released.');
 expect(writes).toBe(1);
});

for(const arrives of [false,true])test('390px manager reviews exact unstarted warranty replacement: '+(arrives?'arrival wins':'replacement saved'),async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const origin='http://127.0.0.1:42017',api='/api/modules/permit-warranty/projects/job-a/warranty/claim-syn/service-dispatch';
 const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {ConstructionWarrantyAssignedService} from './src/components/industry/ConstructionWarrantyAssignedService';localStorage.setItem('activeTenantId','lab-org');createRoot(document.querySelector('main')).render(<ConstructionWarrantyAssignedService tenantId="lab-org" projectId="job-a" claimId="claim-syn" claimVersion={7} claimStatus="scheduled" canManage canWrite/>);`,loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'permit-replace-unstarted.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 const original={id:'visit-syn',version:2,status:'assigned',canReplaceUnstarted:true,data:{assigneeId:'former',startsAt:'2040-01-01T10:00:00Z',endsAt:'2040-01-01T11:00:00Z'}};
 let writes=0;
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width, initial-scale=1"><main></main>'});
  if(url.pathname.endsWith('/inspection-corrections/team'))return route.fulfill({json:{team:[
    {id:'former',name:'Former technician'},{id:'successor',name:'Replacement technician'}]}});
  if(url.pathname===api&&req.method()==='GET')return route.fulfill({json:{visits:!writes?[original]:arrives?[
   {...original,version:3,status:'arrived',canReplaceUnstarted:false,data:{...original.data,arrivedAt:'2040-01-01T09:55:00Z'}}]:[
   {id:'visit-next',version:1,status:'assigned',canReplaceUnstarted:false,data:{assigneeId:'successor',startsAt:'2040-01-02T12:00:00Z',endsAt:'2040-01-02T13:00:00Z'}},
   {...original,version:3,status:'reopened',canReplaceUnstarted:false,data:{...original.data,supersessionKind:'manager_replaced_unstarted',reopenReason:'Original technician unavailable.'}}]}});
  if(url.pathname===api+'/visit-syn/replace-unstarted'&&req.method()==='POST'){
   writes++;
   expect(req.headers()['x-tenant-id']).toBe('lab-org');
   const submitted=req.postDataJSON();
   expect(submitted).toMatchObject({expectedVersion:2,expectedClaimVersion:7,expectedAssigneeId:'former',
     assigneeId:'successor',reason:'Original technician unavailable.',workNote:''});
   expect(submitted.requestId).toMatch(/^[a-f0-9-]{36}$/);
   expect(Date.parse(submitted.endsAt)-Date.parse(submitted.startsAt)).toBe(3600_000);
   return route.fulfill(arrives?{status:409,json:{error:'The exact visit is no longer awaiting arrival.'}}:
     {status:201,json:{visit:{id:'visit-next'},replayed:false}});
  }
  return route.abort();
 });
 await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByText('Replace this unstarted visit',{exact:true}).click();
 await expect(page.getByLabel('Assigned service technician')).toHaveValue('');
 await expect(page.locator('select[name=technician] option[value=former]')).toHaveCount(0);
 await page.getByLabel('Assigned service technician').selectOption('successor');
 await page.getByLabel('Replacement local start').fill('2040-01-02T12:00');
 await page.getByLabel('Replacement local end').fill('2040-01-02T13:00');
 await page.getByLabel('Replacement reason').fill('Original technician unavailable.');
 await page.getByRole('button',{name:'Assign replacement visit'}).click();
 expect(writes).toBe(0);
 await page.getByRole('checkbox',{name:'I confirmed the original technician had not arrived.'}).check();
 await page.getByRole('button',{name:'Assign replacement visit'}).click();
 if(arrives){
  await expect(page.getByRole('alert')).toContainText('no longer awaiting arrival');
  await expect(page.getByRole('heading',{name:'Arrival recorded'})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Replaced before arrival'})).toHaveCount(0);
 }else{
  await expect(page.getByRole('status')).toContainText('The original visit remains in history');
  await expect(page.getByRole('heading',{name:'Replaced before arrival'})).toBeVisible();
  await expect(page.getByText('Replacement reason: Original technician unavailable.')).toBeVisible();
 }
 await expect(page.getByText('Replace this unstarted visit',{exact:true})).toHaveCount(0);
 expect(writes).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

for(const mode of ['connection loss','wrong success receipt'] as const)for(const variant of ['exact','wrong detail'] as const)test('390px warranty handback checks the original receipt after '+mode+': '+variant,async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const origin='http://127.0.0.1:42017',api='/api/modules/permit-warranty/projects/job-a/warranty/claim-syn/service-dispatch';
 const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {ConstructionWarrantyAssignedService} from './src/components/industry/ConstructionWarrantyAssignedService';localStorage.setItem('activeTenantId','lab-org');createRoot(document.querySelector('main')).render(<ConstructionWarrantyAssignedService tenantId="lab-org" projectId="job-a" claimId="claim-syn" canManage={false} canWrite/>);`,loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'permit-lost-handback.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 const detail='Synthetic visit ended without access.';
 const initial={id:'visit-syn',version:2,status:'assigned',canHandBack:true,canReportMissedWindow:true,
   data:{projectId:'job-a',claimId:'claim-syn',assigneeId:'worker-a',startsAt:'2027-01-01T10:00:00Z',endsAt:'2027-01-01T11:00:00Z'}};
 let reads=0,writes=0;
 await page.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<main></main>'});
  if(url.pathname===api&&request.method()==='GET'){
   reads++;expect(request.headers()['x-tenant-id']).toBe('lab-org');
   return route.fulfill({json:{visits:[writes?{...initial,version:3,status:'handed_back',canHandBack:false,
    data:{...initial.data,handbackBy:'worker-a',handbackFromState:'assigned',handbackFromVersion:2,
     handbackReasonCode:'scheduled_window_missed',handbackAt:'2027-01-01T12:00:00Z',
     handbackDetail:variant==='exact'?detail:'Different saved detail.'}}:initial]}});
  }
  if(url.pathname===api+'/visit-syn'&&request.method()==='PATCH'){
   writes++;expect(request.postDataJSON()).toEqual({action:'hand_back',expectedVersion:2,reasonCode:'scheduled_window_missed',detail});
   if(mode==='wrong success receipt')return route.fulfill({json:{visit:{
    ...initial,id:'different-visit',version:3,status:'handed_back',data:{...initial.data,handbackBy:'worker-a',
      handbackFromState:'assigned',handbackFromVersion:2,handbackReasonCode:'scheduled_window_missed',
      handbackAt:'2027-01-01T12:00:00Z',handbackDetail:detail},
   }}});
   return route.abort('connectionreset');
  }
  return route.abort();
 });
 await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByText('Hand back this visit',{exact:true}).click();
 await page.getByLabel('Handback reason').selectOption('scheduled_window_missed');
 await page.getByLabel('Internal detail').fill(detail);
 await page.getByRole('button',{name:'Send to internal review'}).click();
 if(variant==='exact'){
  await expect(page.getByRole('status')).toContainText('Verified your original handback was saved',{timeout:3500});
  await expect(page.getByRole('alert')).toHaveCount(0);
 }else{
  await expect(page.getByRole('alert')).toContainText('Could not verify this exact handback',{timeout:3500});
  await expect(page.getByRole('status')).toHaveCount(0);
 }
 await expect(page.getByRole('heading',{name:'Handed back for manager review'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Send to internal review'})).toHaveCount(0);
 expect(reads).toBe(2);expect(writes).toBe(1);
});


for(const verification of ['direct','readback','mismatch'] as const)test('390px repair proof confirms exact receipt: '+verification,async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {ConstructionWarrantyAssignedService} from './src/components/industry/ConstructionWarrantyAssignedService';localStorage.setItem('activeTenantId','lab-org');createRoot(document.querySelector('main')).render(<ConstructionWarrantyAssignedService tenantId="lab-org" projectId="job-a" claimId="claim-syn" canManage={false} canWrite/>);`,loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'permit-repair-receipt.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 const origin='http://127.0.0.1:42017',api='/api/modules/permit-warranty/projects/job-a/warranty/claim-syn/service-dispatch';
 const repairSummary='Replaced the synthetic bracket.',proofReference='SYN-PROOF';
 const original={id:'visit-syn',version:2,status:'arrived',canSubmit:true,data:{
  projectId:'job-a',claimId:'claim-syn',assigneeId:'worker-a',arrivedBy:'worker-a',
  startsAt:'2027-01-01T10:00:00Z',endsAt:'2027-01-01T11:00:00Z',arrivedAt:'2027-01-01T10:05:00Z'}};
 const saved={...original,version:3,status:'proof_submitted',canSubmit:false,data:{...original.data,
  proofSubmittedBy:'worker-a',proofSubmittedAt:'2027-01-01T10:25:00Z',repairSummary,proofReference}};
 let reads=0,writes=0;
 await page.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<main></main>'});
  expect(req.headers()['x-tenant-id']).toBe('lab-org');
  if(url.pathname===api&&req.method()==='GET'){
   reads++;
   return route.fulfill({json:{visits:[!writes?original:verification==='mismatch'?
    {...saved,data:{...saved.data,proofReference:'SYN-OTHER'}}:saved]}});
  }
  if(url.pathname===api+'/visit-syn'&&req.method()==='PATCH'){
   writes++;
   expect(req.postDataJSON()).toEqual({action:'submit_proof',expectedVersion:2,repairSummary,proofReference});
   return route.fulfill({json:{visit:verification==='direct'?saved:{...saved,data:{...saved.data,claimId:'different-claim'}}}});
  }
  return route.abort();
 });
 await page.goto(origin);
 await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByLabel('Repair work completed').fill(repairSummary);
 await page.getByLabel('Repair proof reference').fill(proofReference);
 await page.getByRole('button',{name:'Submit repair proof'}).click();
 if(verification==='mismatch'){
  await expect(page.getByRole('alert')).toContainText('Could not verify this exact repair proof',{timeout:3500});
  await expect(page.getByRole('status')).toHaveCount(0);
 }else{
  await expect(page.getByRole('status')).toHaveText(verification==='direct'?'Repair proof reference submitted for independent review.':
   'Verified your original repair proof was saved. No second submission was sent.',{timeout:3500});
 }
 expect([reads,writes]).toEqual([2,1]);
});

test('390px warranty arrival will not confirm a different technician and can verify the original without another write',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const origin='http://127.0.0.1:42017',api='/api/modules/permit-warranty/projects/job-a/warranty/claim-syn/service-dispatch';
 const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {ConstructionWarrantyAssignedService} from './src/components/industry/ConstructionWarrantyAssignedService';localStorage.setItem('activeTenantId','lab-org');createRoot(document.querySelector('main')).render(<ConstructionWarrantyAssignedService tenantId="lab-org" projectId="job-a" claimId="claim-syn" canManage={false} canWrite/>);`,loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'permit-verify-arrival.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 const initial={id:'visit-syn',version:2,status:'assigned',canArrive:true,data:{projectId:'job-a',claimId:'claim-syn',
   assigneeId:'worker-a',startsAt:'2027-01-01T10:00:00.000Z',endsAt:'2027-01-01T11:00:00.000Z'}};
 const row=(by:string)=>({...initial,version:3,status:'arrived',canArrive:false,canSubmit:true,data:{...initial.data,
   arrivedBy:by,arrivedAt:'2027-01-01T10:02:00.000Z'}});
 let reads=0,writes=0;
 await page.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.origin!==origin)return route.abort();
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<main></main>'});
   expect(request.headers()['x-tenant-id']).toBe('lab-org');
   if(url.pathname===api&&request.method()==='GET'){
     reads++;
     return route.fulfill({json:{visits:[reads===1?initial:row(reads===2?'worker-b':'worker-a')]}});
   }
   if(url.pathname===api+'/visit-syn'&&request.method()==='PATCH'){
     writes++;expect(request.postDataJSON()).toEqual({action:'arrive',expectedVersion:2});
     return route.fulfill({json:{visit:row('worker-b')}});
   }
   return route.abort();
 });
 await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByRole('button',{name:'Record my arrival now',exact:true}).click();
 await expect(page.getByRole('alert')).toContainText('Could not verify this exact arrival.');
 await expect(page.getByRole('heading',{name:'Arrival recorded',exact:true})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Submit repair proof',exact:true})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Record my arrival now',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'Check original arrival',exact:true}).click();
 await expect(page.getByRole('status')).toContainText('Verified your original arrival was saved. No second submission was sent.');
 await expect(page.getByRole('button',{name:'Submit repair proof',exact:true})).toBeVisible();
 expect(reads).toBe(3);expect(writes).toBe(1);
});

test('390px warranty dispatch keeps the chosen worker after a crew overlap and records only a corrected window',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const origin='http://127.0.0.1:42017',api='/api/modules/permit-warranty/projects/job-a/warranty/claim-syn/service-dispatch';
 const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {ConstructionWarrantyAssignedService} from './src/components/industry/ConstructionWarrantyAssignedService';localStorage.setItem('activeTenantId','lab-org');createRoot(document.querySelector('main')).render(<ConstructionWarrantyAssignedService tenantId="lab-org" projectId="job-a" claimId="claim-syn" claimVersion={1} claimStatus="reported" canManage canWrite/>);`,loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'permit-cross-calendar-conflict.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 const writes:{requestId:string;assigneeId:string;startsAt:string;endsAt:string;workNote:string}[]=[];
 let saved:object|null=null;
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width, initial-scale=1"><main></main>'});
  if(url.pathname.endsWith('/inspection-corrections/team'))return route.fulfill({json:{team:[{id:'tech-a',name:'Synthetic technician'}]}});
  if(url.pathname===api&&req.method()==='GET')return route.fulfill({json:{visits:saved?[saved]:[]}});
  if(url.pathname===api&&req.method()==='POST'){
   expect(req.headers()['x-tenant-id']).toBe('lab-org');
   const body=req.postDataJSON();writes.push(body);
   if(writes.length===1)return route.fulfill({status:409,json:{error:'The technician already has a scheduled crew assignment during that time.'}});
   expect(body.assigneeId).toBe('tech-a');expect(body.workNote).toBe('Check synthetic callback.');
   expect(body.requestId).not.toBe(writes[0].requestId);
   expect(Date.parse(body.startsAt)-Date.parse(writes[0].startsAt)).toBe(3600_000);
   saved={id:'visit-exact',version:1,status:'assigned',data:{projectId:'job-a',claimId:'claim-syn',assigneeId:body.assigneeId,
     startsAt:body.startsAt,endsAt:body.endsAt,workNote:body.workNote},canReopen:false};
   return route.fulfill({status:201,json:{visit:saved,replayed:false}});
  }
  return route.abort();
 });
 await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByText('Dispatch a service visit',{exact:true}).click();
 await page.getByLabel('Assigned service technician').selectOption('tech-a');
 await page.getByLabel('Service local start').fill('2040-01-01T10:00');
 await page.getByLabel('Service local end').fill('2040-01-01T11:00');
 await page.getByLabel('Service work note').fill('Check synthetic callback.');
 await page.getByRole('button',{name:'Assign service visit'}).click();
 await expect(page.getByRole('alert')).toContainText('scheduled crew assignment');
 await expect(page.getByText('No assigned service visits for this claim yet.')).toBeVisible();
 await expect(page.getByRole('status')).toHaveCount(0);
 await expect(page.getByLabel('Assigned service technician')).toHaveValue('tech-a');
 await expect(page.getByLabel('Service work note')).toHaveValue('Check synthetic callback.');
 await page.getByLabel('Service local start').fill('2040-01-01T11:00');
 await page.getByLabel('Service local end').fill('2040-01-01T12:00');
 await page.getByRole('button',{name:'Assign service visit'}).click();
 await expect(page.getByRole('status')).toHaveText('Service visit assigned. No message was sent.');
 await expect(page.getByRole('heading',{name:'Assigned',exact:true})).toBeVisible();
 await expect(page.getByRole('alert')).toHaveCount(0);
 expect(writes).toHaveLength(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px manager records actual warranty recurrence and recovers one ambiguous dispatch',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const origin='http://127.0.0.1:42017',api='/api/modules/permit-warranty/projects/job-a/warranty/claim-syn/service-dispatch';
 const bundle=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {ConstructionWarrantyAssignedService} from './src/components/industry/ConstructionWarrantyAssignedService';localStorage.setItem('activeTenantId','lab-org');createRoot(document.querySelector('main')).render(<ConstructionWarrantyAssignedService tenantId="lab-org" projectId="job-a" claimId="claim-syn" claimVersion={7} claimStatus="resolved" canManage canWrite/>);`,loader:'tsx',resolveDir:web},bundle:true,write:false,outfile:'permit-recur.js',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},format:'iife',platform:'browser',jsx:'automatic',alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
 const today=new Date().toISOString().slice(0,10);
 const original={id:'visit-syn',version:4,status:'accepted',canReopen:true,reviewActorId:'manager',data:{projectId:'job-a',claimId:'claim-syn',assigneeId:'worker',startsAt:'2020-01-01T10:00:00Z',endsAt:'2020-01-01T11:00:00Z',proofReference:'OLD-PROOF',ackReference:'OLD-ACK',ackDate:today}};
 let writes=0,next:Record<string,unknown>|undefined;
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width, initial-scale=1"><main></main>'});
  if(url.pathname.endsWith('/inspection-corrections/team'))return route.fulfill({json:{team:[{id:'worker',name:'Original technician'}]}});
  if(url.pathname===api)return route.fulfill({json:{visits:next?[next,{...original,status:'reopened',version:5,data:{...original.data,successorId:'visit-new',reopenReason:'Leak returned'}}]:[original]}});
  if(url.pathname===api+'/visit-syn/recur'&&req.method()==='POST'){
    writes++;const b=req.postDataJSON();expect(b).toMatchObject({expectedVersion:4,expectedClaimVersion:7,reason:'Leak returned',reportReference:'CALL-2',reportDate:today,assigneeId:'worker'});
    next={id:'visit-new',version:1,status:'assigned',data:{projectId:'job-a',claimId:'claim-syn',reopensVisitId:'visit-syn',assigneeId:'worker',startsAt:b.startsAt,endsAt:b.endsAt,workNote:b.workNote,dispatchBy:'manager',recurrenceReference:b.reportReference,recurrenceDate:b.reportDate,recurrenceFromClaimVersion:7,recurrenceClaimVersion:8,priorResolutionReceiptId:'closure-original'}};
    return route.fulfill({status:503,json:{error:'Synthetic response lost'}});
  }return route.abort();
 });
 await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});await page.getByText('Record recurring repair concern',{exact:true}).click();
 await page.locator('[name=start]').fill('2040-01-01T10:00');await page.locator('[name=end]').fill('2040-01-01T11:00');
 await page.getByLabel('Reason for reopening').fill('Leak returned');await page.getByLabel('Recurrence report reference').fill('CALL-2');await page.getByLabel('Actual recurrence report date').fill(today);
 await page.getByLabel('I verified the recurrence was actually reported.').check();await page.getByRole('button',{name:'Reopen recurring callback and assign'}).click();
 await expect(page.getByRole('status')).toContainText('Verified the original recurrence and successor visit');await expect(page.getByText('Recurring report: CALL-2',{exact:false})).toBeVisible();expect(writes).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
