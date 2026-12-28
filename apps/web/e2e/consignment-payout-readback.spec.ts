import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
const lines=JSON.stringify([{id:'stock-one',title:'Blue jacket',sku:'TAG-1',version:3,consignorCents:1200}]);
const stem={tenantId:'shop-fixture',version:1,title:'Synthetic',updatedAt:'2026-12-03T00:00:00Z'};
const archive={...stem,id:'archive-fixture',kind:'period_statement',status:'closed',data:{consignorId:'party-fixture',month:'2026-11',periodThrough:'2026-11-30',closingCents:1200}};
const draft={...stem,id:'draft-fixture',kind:'payout_worksheet',status:'draft',data:{consignorId:'party-fixture',statementId:archive.id,month:'2026-11',periodThrough:'2026-11-30',totalCents:1200,itemCount:1,worksheetLines:lines}};
const input={worksheetId:draft.id,recordedPayoutCents:1200,externalPaidOn:'2026-12-02',externalPayoutRef:'SYN-REC-12',externalMethod:'external_check'};
const receipt={...stem,id:'receipt-fixture',kind:'recorded_batch_payout',status:'recorded',data:{...input,statementId:archive.id,consignorId:'party-fixture',itemCount:1,worksheetLines:lines}};
let js:string;
test.beforeAll(async()=>{
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentPayoutReadback';",
  "localStorage.setItem('activeTenantId','shop-fixture');function Fixture(){const [found,setFound]=useState(null);return found?<p role='status'>Exact retained receipt confirmed</p>:<C tenantId='shop-fixture' draft={"+JSON.stringify(draft)+"} statement={"+JSON.stringify(archive)+"} expected={"+JSON.stringify(input)+"} disabled={false} onFound={setFound}/>;}createRoot(document.getElementById('root')).render(<Fixture/>);",
 ].join('\n')},write:false,bundle:true,outfile:'payout-readback.js',platform:'browser',format:'iife',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 js=built.outputFiles.find(file=>file.path.endsWith('.js'))!.text;
});
for(const kind of ['exact','changed-evidence','absent','other-tenant'])test('390px manager read-only payout recovery '+kind,async({page})=>{
 await page.setViewportSize({width:390,height:844});let reads=0;
 await page.route('**/*',async route=>{
  const url=new URL(route.request().url());
  if(url.origin!=='https://desk.invalid')return route.abort();
  if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(url.pathname).toBe('/api/modules/consignment/industry-operations/payout-readback/'+draft.id);
  expect(route.request().method()).toBe('GET');expect(url.search).toBe('');expect(route.request().headers()['x-tenant-id']).toBe('shop-fixture');reads++;
  if(kind==='absent')return route.fulfill({status:404,json:{error:'No exact receipt was confirmed'}});
  return route.fulfill({json:kind==='changed-evidence'?{...receipt,data:{...receipt.data,externalPayoutRef:'other-ref'}}:kind==='other-tenant'?{...receipt,tenantId:'foreign'}:receipt});
 });
 await page.goto('https://desk.invalid/fixture');await page.addScriptTag({content:js});
 await page.getByRole('button',{name:'Check original payout receipt'}).click();
 if(kind==='exact')await expect(page.getByRole('status')).toHaveText('Exact retained receipt confirmed');
 else{await expect(page.getByRole('alert')).toContainText('never pay again');await expect(page.getByRole('status')).toHaveCount(0);}
 expect(reads).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
