import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px cross-job punch desk submits own recorded proof and independently reviews another job',async({page})=>{
 const tenant='synthetic-tenant',origin='https://punch-agenda.invalid',base='/api/modules/permit-warranty';
 const initial=[{id:'one',projectId:'job-a',jobTitle:'First site',title:'Replace cover',version:2,status:'rework',location:'East stairs',trade:'Electrical',assigneeId:'me',instructions:'Secure cover',beforeReference:'BEFORE-A',reviewNote:'Return for correction',canSubmit:true,canReview:false},
 {id:'two',projectId:'job-b',jobTitle:'Second site',title:'Repair joint',version:4,status:'ready',location:'West hall',trade:'Trim',assigneeId:'other',instructions:'Repair joint',beforeReference:'BEFORE-B',afterReference:'AFTER-B',canSubmit:false,canReview:true}];
 let rows=[...initial],writes=0;
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
 import {createRoot} from 'react-dom/client';import {ConstructionPunchAgenda} from './src/components/industry/ConstructionPunchAgenda';localStorage.setItem('activeTenantId','${tenant}');
 createRoot(document.getElementById('root')!).render(<ConstructionPunchAgenda tenantId="${tenant}" canWrite openJob={()=>{}}/>);
 `},write:false,bundle:true,outfile:'agenda-fixture.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 await page.route('**/*',async route=>{
  const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();
  if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(r.headers()['x-tenant-id']).toBe(tenant);
  if(u.pathname===base+'/punch-agenda')return route.fulfill({json:{rows,truncated:false}});
  if(u.pathname===base+'/projects/job-a/punch-list/one/agenda-proof'){expect(u.searchParams.get('version')).toBe('2');return route.fulfill({json:{id:'one',version:2,proofs:[{id:'proof-a',title:'New proof',reference:'AFTER-A',observed:'2026-12-28'}]}});}
  if(u.pathname===base+'/projects/job-a/punch-list/one'){writes++;expect(r.postDataJSON()).toEqual({action:'submit',expectedVersion:2,afterEvidenceId:'proof-a'});rows=rows.map(x=>x.id==='one'?{...x,status:'ready',version:3,canSubmit:false}:x);return route.fulfill({json:{record:{id:'one',version:3,status:'ready',data:{projectId:'job-a',afterEvidenceId:'proof-a'}}}});}
  if(u.pathname===base+'/projects/job-b/punch-list/two'){writes++;expect(r.postDataJSON()).toEqual({action:'accept',expectedVersion:4,acceptance:'Independently reviewed exact proof'});rows=rows.filter(x=>x.id!=='two');return route.fulfill({json:{record:{id:'two',version:5,status:'accepted',data:{projectId:'job-b',acceptance:'Independently reviewed exact proof'}}}});}
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Submit after-work proof'}).click();await page.getByLabel('My current after-work reference').selectOption('proof-a');await page.getByRole('button',{name:'Save native punch action'}).click();await expect(page.getByRole('status')).toContainText('After-work reference submitted');
 await page.getByRole('button',{name:'Review completed work'}).click();await page.getByLabel('Independent decision').selectOption('accept');await page.getByLabel('Review findings').fill('Independently reviewed exact proof');await page.getByRole('button',{name:'Save native punch action'}).click();await expect(page.getByRole('status')).toContainText('independently accepted');expect(writes).toBe(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});


test('390px assigned worker captures actual after-work reference and recovers exact submission',async({page})=>{
 const tenant='synthetic-tenant',origin='https://punch-agenda.invalid',base='/api/modules/permit-warranty';
 const initial=[{id:'one',projectId:'job-a',jobTitle:'First site',title:'Replace cover',version:2,status:'rework',location:'East stairs',trade:'Electrical',assigneeId:'me',instructions:'Secure cover',beforeReference:'BEFORE-A',reviewNote:'Return for correction',canSubmit:true,canReview:false},
 {id:'two',projectId:'job-b',jobTitle:'Second site',title:'Repair joint',version:4,status:'ready',location:'West hall',trade:'Trim',assigneeId:'other',instructions:'Repair joint',beforeReference:'BEFORE-B',afterReference:'AFTER-B',canSubmit:false,canReview:true}];
 let rows=[...initial],writes=0;
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
 import {createRoot} from 'react-dom/client';import {ConstructionPunchAgenda} from './src/components/industry/ConstructionPunchAgenda';localStorage.setItem('activeTenantId','${tenant}');
 createRoot(document.getElementById('root')!).render(<ConstructionPunchAgenda tenantId="${tenant}" canWrite openJob={()=>{}}/>);
 `},write:false,bundle:true,outfile:'agenda-fixture.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 let receipt:Record<string,unknown>|undefined,reads=0;
 await page.route('**/*',async route=>{const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();
  if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  if(u.pathname===base+'/punch-agenda')return route.fulfill({json:{rows,truncated:false}});
  if(u.pathname===base+'/projects/job-a/punch-list/one/agenda-proof')return route.fulfill({json:{id:'one',version:2,proofs:[]}});
  if(u.pathname===base+'/projects/job-a/punch-list/one/capture-after-work'){writes++;const c=r.postDataJSON();expect(c).toMatchObject({expectedVersion:2,observed:'2026-12-28',category:'report_reference',reference:'AFTER-A',confirmedActualReference:true});receipt={id:'receipt',requestId:c.requestId,projectId:'job-a',punchId:'one',version:3,afterEvidenceId:'captured',reference:'AFTER-A',observed:c.observed,status:'ready'};rows=rows.map(x=>x.id==='one'?{...x,status:'ready',version:3,canSubmit:false}:x);return route.abort('connectionreset');}
  if(u.pathname===base+'/projects/job-a/punch-list/one/capture-receipts/'+receipt?.requestId){reads++;return route.fulfill({json:{receipt}});}return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Submit after-work proof'}).click();
 await page.getByRole('button',{name:'Record actual after-work evidence here'}).click();
 await page.getByLabel('Actual after-work title').fill('Repaired cover');
 await page.getByLabel('Actual observed date').fill('2026-12-28');
 await page.getByLabel('After-work evidence category').selectOption('report_reference');
 await page.getByRole('region',{name:'Capture actual after-work proof'}).getByLabel('Actual after-work reference',{exact:true}).fill('AFTER-A');await page.getByLabel('Actual after-work findings').fill('Actual repair confirmed');
 await page.getByLabel(/I recorded an actual later observation/).check();await page.getByRole('button',{name:'Record actual proof and submit for review'}).click();
 await expect(page.getByRole('status')).toContainText('Actual after-work reference recorded and submitted');expect(writes).toBe(1);expect(reads).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('390px independent manager resolves exact reported blocker without repeating uncertain response',async({page})=>{
 const tenant='synthetic-tenant',origin='https://punch-blocker.invalid',base='/api/modules/permit-warranty';
 const before={id:'one',projectId:'job-a',jobTitle:'First site',title:'Replace cover',version:2,status:'open',location:'East stairs',trade:'Electrical',assigneeId:'worker',instructions:'Secure cover',beforeReference:'BEFORE-A',canSubmit:false,canReview:false,canResolveBlocker:true,openBlockerId:'blocker-a',blockerReason:'Actual door access unavailable'};
 const other={...before,id:'two',title:'Other worker task',canResolveBlocker:false};
 let row={...before,openBlockerId:'blocker-a' as string|null};
 let record:Record<string,unknown>={id:'one',version:2,status:'open',canResolveBlocker:true,data:{projectId:'job-a',assigneeId:'worker',openBlockerId:'blocker-a',blockerReason:before.blockerReason}};
 let writes=0;
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
 import {createRoot} from 'react-dom/client';import {ConstructionPunchAgenda} from './src/components/industry/ConstructionPunchAgenda';localStorage.setItem('activeTenantId','${tenant}');
 createRoot(document.getElementById('root')!).render(<ConstructionPunchAgenda tenantId="${tenant}" canWrite canManage openJob={()=>{}}/>);
 `},write:false,bundle:true,outfile:'agenda-blocker.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 await page.route('**/*',async route=>{
  const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();
  if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(r.headers()['x-tenant-id']).toBe(tenant);const headers={'cache-control':'private, no-store'};
  if(u.pathname===base+'/punch-agenda')return route.fulfill({headers,json:{rows:[row,other],truncated:false}});
  if(u.pathname===base+'/projects/job-a/punch-list')return route.fulfill({headers,json:{records:[record]}});
  if(u.pathname===base+'/projects/job-a/punch-list/one'&&r.method()==='PATCH'){
   writes++;expect(r.postDataJSON()).toEqual({action:'resolve_blocker',expectedVersion:2,expectedBlockerId:'blocker-a',reason:'Actual access opened by site manager'});
   row={...row,version:3,canResolveBlocker:false,openBlockerId:null};
   record={id:'one',version:3,status:'open',canResolveBlocker:false,data:{projectId:'job-a',assigneeId:'worker',lastBlockerResolutionId:'resolution-a',blockerResolution:'Actual access opened by site manager'}};
   return route.abort('connectionreset');
  }
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Resolve exact reported blocker: Replace cover'}).click();
 expect(await page.getByRole('button',{name:'Resolve exact reported blocker: Other worker task'}).count()).toBe(0);
 const resolution=page.getByRole('region',{name:'Independent punch blocker resolution'});
 await resolution.getByRole('button',{name:'Load exact original blocker'}).click();
 await expect(resolution).toContainText('Original recorded blocker: Actual door access unavailable');
 await resolution.getByLabel('Actual blocker resolution').fill('Actual access opened by site manager');
 await expect(page.getByRole('button',{name:'Close blocker resolution'})).toBeDisabled();
 await resolution.getByLabel('I independently reviewed the actual blocker and recorded its resolution.').check();
 await resolution.getByRole('button',{name:'Record exact blocker resolution'}).click();
 await expect(resolution.getByRole('status')).toContainText('Current saved blocker resolution confirmed');
 await expect(resolution).toContainText('Recorded resolution reference: resolution-a. Completion is not accepted.');
 expect(writes).toBe(1);
 await page.getByRole('button',{name:'Refresh daily punch desk'}).click();
 await expect(page.getByRole('button',{name:'Resolve exact reported blocker: Replace cover'})).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
