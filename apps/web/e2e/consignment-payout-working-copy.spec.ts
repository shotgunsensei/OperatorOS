import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
let js:string;
test.beforeAll(async()=>{
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentPayoutSubset';",
  "localStorage.setItem('activeTenantId','shop-fixture');createRoot(document.getElementById('root')).render(<C tenantId='shop-fixture' statements={[{id:'close-fixture',version:1,tenantId:'shop-fixture',kind:'period_statement',status:'closed',data:{consignorId:'synthetic-consignor',month:'2026-11',periodThrough:'2026-11-30',closingCents:1500,consignorTitle:'PRIVATE consignor'}}]}/>);",
 ].join('\n')},write:false,bundle:true,outfile:'payout-subset.js',platform:'browser',format:'iife',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 js=built.outputFiles.find(file=>file.path.endsWith('.js'))!.text;
});
for(const result of ['exact','moved','unreconciled','other-workspace'])
test('390px payout working copy '+result, async({page})=>{
 await page.setViewportSize({width:390,height:844});
 let reads=0,downloads=0;
 page.on('download',()=>downloads++);
 await page.route('**/*',async route=>{
  const u=new URL(route.request().url());
  if(u.origin!=='https://desk.invalid')return route.abort();
  if(u.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(u.pathname).toBe('/api/modules/consignment/industry-operations/payout-subset-preview');
  expect(route.request().method()).toBe('POST');
  expect(route.request().headers()['x-tenant-id']).toBe('shop-fixture');
  reads++;
  expect(route.request().postDataJSON()).toEqual({statementId:'close-fixture',version:1,selection:reads===1?[]:[{id:'private-line',version:2}]});
  if(reads===3&&result==='other-workspace')await page.evaluate(()=>localStorage.setItem('activeTenantId','changed'));
  const moved=reads===3&&result==='moved',unreconciled=reads===3&&result==='unreconciled';
  return route.fulfill({json:{statementId:'close-fixture',version:1,periodThrough:'2026-11-30',selectedIds:reads===1?[]:['private-line'],
    lines:[{id:'private-line',version:moved?3:2,sku:'TAG-1',title:'Blue jacket',shareCents:1000}],
    totals:{closingCents:1500,openCents:1000,selectedCents:reads===1?0:1000,leftCents:reads===1?1000:0,
      recordedAfterCents:unreconciled?400:500,reversedAfterCents:0,unreconciledCents:unreconciled?100:0,unresolvedCount:unreconciled?1:0}}});
 });
 await page.goto('https://desk.invalid/fixture');await page.addScriptTag({content:js});
 await page.getByText('Review a subset of unpaid items',{exact:true}).click();
 await page.getByLabel('Statement for subset review').selectOption('close-fixture');
 await page.getByRole('button',{name:'Load current unpaid lines'}).click();
 await page.getByRole('checkbox',{name:/TAG-1/}).check();
 await page.getByRole('button',{name:/Verify selected unpaid shares/}).click();
 const action=page.getByRole('button',{name:'Download verified payout working copy'});
 await expect(action).toBeVisible({timeout:1500});
 if(result==='exact'){
  const [download]=await Promise.all([page.waitForEvent('download'),action.click()]);
  expect(download.suggestedFilename()).toBe('consignment-payout-working-copy.txt');
  const content=await readFile((await download.path())!,'utf8');
  expect(content).toContain('TAG-1 · Blue jacket · $10.00');
  expect(content).toContain('Not payout authorization');
  expect(content).not.toMatch(/PRIVATE|private-line|close-fixture/);
 }else{
  await action.click();
  await expect(page.getByRole('alert')).toContainText('No file downloaded');
  expect(downloads).toBe(0);
 }
 expect(reads).toBe(3);
});
