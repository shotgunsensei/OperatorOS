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
