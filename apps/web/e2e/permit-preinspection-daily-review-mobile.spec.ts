import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px independent inspection desk reviews exact separate preparations and records mixed native decisions once',async({page})=>{
 const tenant='synthetic-tenant',origin='https://preinspection-daily.invalid',path='/api/modules/permit-warranty/preinspection-daily-review';
 const candidates=[0,1].map(i=>({projectId:'job-'+i,inspectionId:'visit-'+i,planId:'plan-'+i,planSha256:'a'.repeat(64),preparationId:'prep-'+i,preparationSha256:'b'.repeat(64),projectTitle:'Job '+i,head:{title:'Site visit '+i,scheduledDate:'2026-12-28',authority:'Synthetic authority',permitId:'permit-'+i},trade:'Electrical',templateTitle:'Readiness',preparationNote:'Reviewed native source',evidence:[{label:'Panel photo',category:'photo_reference',sourceId:'proof-'+i,sourceVersion:1,title:'Panel',reference:'PANEL-'+i,observed:'2026-12-28'}]}));
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {ConstructionPreinspectionDailyReview} from './src/components/industry/ConstructionPreinspectionDailyReview';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<ConstructionPreinspectionDailyReview tenantId="${tenant}" canWrite openJob={()=>{}}/>);`},write:false,bundle:true,outfile:'inspection-daily-fixture.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 let receipt:{id:string;requestId:string;decisions:unknown[]}|undefined,writes=0,reads=0;
 await page.route('**/*',async route=>{const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});expect(r.headers()['x-tenant-id']).toBe(tenant);
  if(u.pathname===path)return route.fulfill({json:{candidates:receipt?[]:candidates,truncated:false}});
  if(u.pathname===path+'/review'){const cmd=r.postDataJSON();expect(cmd.selections.map((s:{decision:string})=>s.decision)).toEqual(['accept','return']);return route.fulfill({json:{review:{tenantId:tenant,sha256:'c'.repeat(64),selected:cmd.selections.map((s:Record<string,string>,i:number)=>({...candidates[i],...s}))}}});}
  if(u.pathname===path+'/apply'){writes++;const cmd=r.postDataJSON();expect(cmd.confirmedInternalOnly).toBe(true);expect(cmd.expectedSha256).toBe('c'.repeat(64));receipt={id:'batch',requestId:cmd.requestId,decisions:cmd.selections.map((s:Record<string,string>,i:number)=>({...s,decisionId:'native-'+i,decisionSha256:'d'.repeat(64)}))};return route.fulfill({status:503,json:{error:'Response lost'}});}
  if(u.pathname===path+'/receipts/'+receipt?.requestId){reads++;return route.fulfill({json:{receipt}});}return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Load independent inspection review queue'}).click();await page.getByRole('checkbox',{name:'Select Site visit 0 for reviewed decision'}).check();await page.getByRole('checkbox',{name:'Select Site visit 1 for reviewed decision'}).check();
 await page.getByLabel('Review findings for Site visit 0').fill('Exact evidence independently verified');await page.getByLabel('Independent decision for Site visit 1').selectOption('return');await page.getByLabel('Review findings for Site visit 1').fill('Corrected photo required');
 await page.getByRole('button',{name:'Review selected independent decisions'}).click();await expect(page.getByRole('region',{name:'Exact readiness decisions review'})).toContainText('Return for corrected evidence');
 await expect(page.getByRole('button',{name:'Record all reviewed readiness decisions'})).toBeDisabled();await page.getByLabel(/I independently reviewed all exact evidence/).check();await page.getByRole('button',{name:'Record all reviewed readiness decisions'}).click();
 await expect(page.getByRole('status')).toContainText('2 exact native internal readiness decisions recorded');expect(writes).toBe(1);expect(reads).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('390px single native inspection review records exact decision when no second candidate exists',async({page})=>{
 const tenant='synthetic-tenant',origin='https://preinspection-single.invalid',base='/api/modules/permit-warranty';
 const candidate={projectId:'job-a',inspectionId:'visit-a',planId:'plan-a',planSha256:'a'.repeat(64),preparationId:'prep-a',preparationSha256:'b'.repeat(64),projectTitle:'Job A',head:{title:'Site visit A',scheduledDate:'2027-01-05',authority:'Synthetic authority',permitId:'permit-a'},trade:'Electrical',templateTitle:'Readiness',preparationNote:'Actual native preparation observations',evidence:[{label:'Panel photo',category:'photo_reference',sourceId:'proof-a',sourceVersion:1,title:'Panel',reference:'PANEL-A',observed:'2026-12-28'}]};
 const nativePath=base+'/projects/job-a/inspections/visit-a/preinspection-plan';
 let saved:Record<string,unknown>|undefined,writes=0;
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {ConstructionPreinspectionDailyReview} from './src/components/industry/ConstructionPreinspectionDailyReview';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<ConstructionPreinspectionDailyReview tenantId="${tenant}" canWrite openJob={()=>{}}/>);`},write:false,bundle:true,outfile:'inspection-single-fixture.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 await page.route('**/*',async route=>{
  const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();
  if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(r.headers()['x-tenant-id']).toBe(tenant);const headers={'cache-control':'private, no-store'};
  if(u.pathname===base+'/preinspection-daily-review')return route.fulfill({headers,json:{candidates:saved?[]:[candidate],truncated:false}});
  if(u.pathname===nativePath)return route.fulfill({headers,json:{head:{...candidate.head,projectId:candidate.projectId,inspectionId:candidate.inspectionId},current:{current:true,canReview:!saved,plan:{id:candidate.planId,sha256:candidate.planSha256,facts:{template:{title:candidate.templateTitle,trade:candidate.trade}}},preparation:{id:candidate.preparationId,sha256:candidate.preparationSha256,facts:{planId:candidate.planId,planSha256:candidate.planSha256,note:candidate.preparationNote,evidence:[{label:'Panel photo',category:'photo_reference',source:{id:'proof-a',version:1,title:'Panel',reference:'PANEL-A',observed:'2026-12-28'}}]}},decision:saved??null},decisions:saved?[saved]:[]}}});
  if(u.pathname===nativePath+'/decision'&&r.method()==='POST'){writes++;const cmd=r.postDataJSON();expect(cmd).toMatchObject({planId:'plan-a',preparationId:'prep-a',preparationSha256:'b'.repeat(64),decision:'return',note:'Actual panel reference needs correction'});saved={id:'single-decision',requestId:cmd.requestId,sha256:'c'.repeat(64),facts:{projectId:'job-a',inspectionId:'visit-a',planId:'plan-a',planSha256:'a'.repeat(64),preparationId:cmd.preparationId,preparationSha256:cmd.preparationSha256,decision:cmd.decision,note:cmd.note}};return route.abort('connectionreset');}
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Load independent inspection review queue'}).click();await page.getByRole('checkbox',{name:'Select Site visit A for reviewed decision'}).check();
 await page.getByLabel('Independent decision for Site visit A').selectOption('return');await page.getByLabel('Review findings for Site visit A').fill('Actual panel reference needs correction');
 await expect(page.getByRole('button',{name:'Review selected independent decisions'})).toBeDisabled();
 await page.getByRole('button',{name:'Review one exact preparation'}).click();
 const review=page.getByRole('region',{name:'Single independent readiness decision'});
 await review.getByRole('button',{name:'Load exact preparation for this decision'}).click();
 await expect(review).toContainText('Panel photo: PANEL-A / revision 1');
 await review.getByLabel('I independently reviewed this exact readiness evidence for an internal decision only.').check();
 await review.getByRole('button',{name:'Record single readiness decision'}).click();
 await expect(review.getByRole('status')).toContainText('Exact single native readiness decision recorded: single-decision.');
 expect(writes).toBe(1);await page.getByRole('button',{name:'Finish single review and refresh queue'}).click();
 await expect(page.getByText('No current independent preparation review is available.')).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
