import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
const scope={handoffId:'10000000-0000-4000-8000-000000000001',caseId:'20000000-0000-4000-8000-000000000002',sourceVersion:3,snapshotDigest:'e'.repeat(64)};
const review={state:'ready',...scope,reviewDigest:'a'.repeat(64),preview:'Initial status\nManagement reviewed the internal maintenance evidence. Your report remains under review.'};
const receipt={state:'published',handoffId:scope.handoffId,caseId:scope.caseId,sourceVersion:3,publishedVersion:4,reviewDigest:review.reviewDigest,current:true};
let js:string;
test.beforeAll(async()=>{
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/PropertyResidentRepairUpdate';",
  "localStorage.setItem('activeTenantId','tenant-fixture');createRoot(document.getElementById('root')).render(<C tenantId='tenant-fixture' source={"+JSON.stringify(scope)+"} disabled={false}/>);",
 ].join('\n')},write:false,bundle:true,outfile:'resident-update.js',platform:'browser',format:'iife',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 js=built.outputFiles.find(file=>file.path.endsWith('.js'))!.text;
});
for(const kind of ['exact','lost-response','revoked','changed-preview'])test('390px HOA explicit resident repair publication '+kind,async({page})=>{
 await page.setViewportSize({width:390,height:844});let reads=0,writes=0;
 await page.route('**/*',async route=>{
  const u=new URL(route.request().url());if(u.origin!=='https://desk.invalid')return route.abort();
  if(u.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(u.pathname).toBe('/api/modules/hoa-property-management/maintenance-handoffs/'+scope.handoffId+'/resident-update');
  expect(route.request().headers()['x-tenant-id']).toBe('tenant-fixture');
  if(route.request().method()==='GET'){
   reads++;
   if(kind==='changed-preview')return route.fulfill({json:{...review,caseId:'foreign'}});
   return route.fulfill({json:writes?receipt:review});
  }
  expect(route.request().method()).toBe('PUT');writes++;
  expect(route.request().postDataJSON()).toEqual({sourceVersion:3,snapshotDigest:scope.snapshotDigest,reviewDigest:review.reviewDigest,residentVisibleConfirmed:true});
  if(kind==='revoked')return route.fulfill({status:404,json:{error:'No longer available'}});
  if(kind==='lost-response')return route.abort();
  return route.fulfill({status:201,json:receipt});
 });
 await page.goto('https://desk.invalid/fixture');await page.addScriptTag({content:js});
 await page.getByRole('button',{name:'Preview resident-visible update'}).click();
 if(kind==='changed-preview'){await expect(page.getByRole('alert')).toBeVisible();expect(writes).toBe(0);return;}
 await expect(page.getByText('Exact text the resident will see')).toBeVisible();await expect(page.getByText(/Management reviewed the internal maintenance evidence/)).toBeVisible();
 const publish=page.getByRole('button',{name:'Publish resident-visible status'});await expect(publish).toBeDisabled();expect(writes).toBe(0);
 await page.getByRole('checkbox').check();await publish.click();
 if(kind==='revoked'){await expect(page.getByRole('alert')).toBeVisible();await expect(page.getByRole('status')).toHaveCount(0);expect(writes).toBe(1);return;}
 if(kind==='lost-response'){
  await expect(page.getByRole('alert')).toBeVisible();await expect(page.getByRole('button',{name:'Retry the exact reviewed update'})).toBeDisabled();
  await page.getByRole('button',{name:'Check saved resident update'}).click();
 }
 await expect(page.getByRole('status')).toContainText('Exact resident-visible status recorded');expect(writes).toBe(1);
 expect(reads).toBe(kind==='lost-response'?2:1);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
