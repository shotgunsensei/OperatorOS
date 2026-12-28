import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
import {readFile} from 'node:fs/promises';

const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
const tenant='synthetic-shop',id='10000000-0000-4000-8000-000000000001',quote='20000000-0000-4000-8000-000000000002';
const source={witnessedAcceptanceAvailable:true,inquiry:{id,reference:'SYN-FT17',headcount:16,createdAt:'2026-12-01T10:00:00.000Z',serviceAt:'2026-12-22T18:00:00.000Z'},
  quote:{requestId:quote,managerApproved:true,approvedAt:'2026-12-01T11:00:00.000Z',prepDueAt:'2026-12-22T16:00:00.000Z',subtotalCents:16500,lines:[
    {item:'Soup & bread',lane:'hot',quantity:12,unitCents:1250},{item:'<script>Tea</script>',lane:'cold',quantity:4,unitCents:375},{item:'Labels',lane:'pack',quantity:1,unitCents:0}]},prepBrief:null};
const draft={tenantId:tenant,inquiryId:id,quoteId:quote,inquiryReference:source.inquiry.reference,serviceAt:source.inquiry.serviceAt,approvedAt:source.quote.approvedAt,
 headcount:16,subtotalCents:16500,lines:source.quote.lines.map(({item,quantity,unitCents})=>({item,quantity,unitCents,lineCents:quantity*unitCents})),
 acceptance:{receiptId:'30000000-0000-4000-8000-000000000003',reference:'SYN-WITNESS',method:'phone',recordedAt:'2026-12-01T12:00:00.000Z'},
 depositState:'planning_only',deposit:{revision:1,targetCents:5000,dueAt:'2026-12-20T10:00:00.000Z',reference:'SYN-TARGET',recordedAt:'2026-12-01T12:30:00.000Z'},
 taxCents:null,feeCents:null,recordedReceivedCents:null,actualOutstandingCents:null,finalInvoiceCents:null,disposition:'internal_finance_draft_not_issued',reviewDigest:'a'.repeat(64),sourceRechecked:false};
let js:string;
test.beforeAll(async()=>{
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/FoodTruckCateringInvoiceDraft';",
  "localStorage.setItem('activeTenantId','synthetic-shop');createRoot(document.getElementById('root')).render(<C tenant='synthetic-shop' source={"+JSON.stringify(source)+"} disabled={false}/>);",
 ].join('\n')},write:false,bundle:true,outfile:'invoice-draft.js',platform:'browser',format:'iife',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 js=built.outputFiles.find(file=>file.path.endsWith('.js'))!.text;
});
for(const kind of ['exact','stale-target','false-balance','missing-witness'])test('390px FT17 finance handoff '+kind,async({page})=>{
 await page.setViewportSize({width:390,height:844});let reads=0,downloads=0;page.on('download',()=>downloads++);
 await page.route('**/*',async route=>{
  const u=new URL(route.request().url());if(u.origin!=='https://desk.invalid')return route.abort();
  if(u.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(route.request().method()).toBe('GET');expect(route.request().headers()['x-tenant-id']).toBe(tenant);
  expect(u.pathname).toBe('/api/modules/food-truck-ops/register/catering/'+id+'/quotes/'+quote+'/invoice-draft');reads++;
  expect(u.search).toBe(reads===1?'':'?reviewDigest='+draft.reviewDigest);
  if(kind==='missing-witness')return route.fulfill({status:409,json:{error:'A retained manager-witnessed acceptance is required'}});
  if(kind==='stale-target'&&reads===2)return route.fulfill({status:409,json:{error:'The reviewed evidence changed'}});
  return route.fulfill({json:{...draft,sourceRechecked:reads===2,actualOutstandingCents:kind==='false-balance'&&reads===2?11500:null}});
 });
 await page.goto('https://desk.invalid/fixture');await page.addScriptTag({content:js});
 await page.getByRole('button',{name:'Load finance draft for review'}).click();
 if(kind==='missing-witness'){await expect(page.getByRole('alert')).toContainText('witnessed acceptance');expect(downloads).toBe(0);return;}
 await expect(page.getByText(/Witnessed quote SYN-FT17/)).toBeVisible();await expect(page.getByText(/Target only; not deducted/)).toBeVisible();
 const action=page.getByRole('button',{name:'Recheck and download non-issued draft'});await expect(action).toBeDisabled();
 await page.getByRole('checkbox').check();
 if(kind==='exact'){
   const [download]=await Promise.all([page.waitForEvent('download'),action.click()]);expect(download.suggestedFilename()).toBe('internal-finance-draft-SYN-FT17.html');
   const html=await readFile((await download.path())!,'utf8');expect(html).toContain('NOT ISSUED');expect(html).toContain('$165.00');expect(html).toContain('$50.00');
   expect(html).toContain('has not been deducted');expect(html).toContain('Final invoice total and actual balance: unverified');expect(html).not.toContain('$115.00');
   expect(html).toContain('&lt;script&gt;Tea&lt;/script&gt;');expect(html).not.toContain('<script>');expect(html).not.toContain(tenant);
 }else{await action.click();await expect(page.getByRole('alert')).toContainText('No file downloaded');expect(downloads).toBe(0);}
 expect(reads).toBe(2);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
