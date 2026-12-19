import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

test('390px Consignment stock report separates unknown intake dates from unresolved cohort records',async({page})=>{
 const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41767',tenant='synthetic-cohort';
 const path='/api/modules/consignment/industry-operations/stock-report';
 const range={start:'2026-11-01',end:'2026-11-30'};
 const item=(id:string,title:string,intake:string|null,inCohort:boolean,outcome:string)=>({
   id,title,intake,inCohort,outcome,version:1,sku:id.toUpperCase(),stage:'sold',bin:null,ageDays:null,ageBucket:null,
   evidence:null,saleOn:null,saleCents:null,checkoutReceiptId:null,tenderReference:null,refundReference:null,
 });
 const report={asOf:'2026-12-02T10:00:00.000Z',range,agingCounts:{},sellThrough:null,
  counts:{cohortIntake:2,verifiedSold:1,reversed:0,unsoldActive:0,unsoldExited:0,unresolved:1,unknownCohort:1},
  lines:[item('no-date','Unassigned intake',null,false,'Unresolved'),
    item('needs-proof','Sales proof missing','2026-11-03',true,'Unresolved'),
    {...item('sold','Confirmed sale','2026-11-03',true,'Verified sold'),saleOn:'2026-11-10',saleCents:900},
    item('other-date','Outside period','2026-10-19',false,'Outside cohort')]};
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
   import {createRoot} from 'react-dom/client';
   import Report from './src/components/industry/ConsignmentStockReport';
   localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
   createRoot(document.getElementById('root')!).render(<Report tenantId=${JSON.stringify(tenant)} consignors={[]}/>);
 `},bundle:true,write:false,outfile:'consignment-cohort.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
   define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')}});
 let reads=0;
 await page.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==origin)return route.abort();
  expect(req.method()).toBe('GET');
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width"><div id="root"></div>'});
  if(url.pathname!==path)return route.abort();
  reads++;
  expect(req.headers()['x-tenant-id']).toBe(tenant);
  expect(Object.fromEntries(url.searchParams)).toEqual({from:range.start,through:range.end});
  return route.fulfill({json:report});
 });
 await page.setViewportSize({width:390,height:844});
 await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 const desk=page.getByRole('region',{name:'Stock aging and sell-through'});
 await desk.getByLabel('Intake cohort starts (UTC)').fill(range.start);
 await desk.getByLabel('Intake cohort through (UTC)').fill(range.end);
 await desk.getByRole('button',{name:'Run stock report'}).click();
 const totals=desk.getByRole('region',{name:'Sell-through totals'}),sources=desk.getByRole('region',{name:'Report stock sources'});
 const heading=sources.getByRole('heading',{name:'Stock source records'});
 const unknown=totals.getByRole('button',{name:/Review unknown cohort membership/});
 await unknown.click();
 await expect(heading).toBeFocused();
 await expect(unknown).toHaveAttribute('aria-pressed','true');
 await expect(sources.locator('summary')).toHaveText(['NO-DATE · Unassigned intake · Unresolved']);
 const unresolved=totals.getByRole('button',{name:/Review unresolved cohort records/});
 await unresolved.click();
 await expect(unknown).toHaveAttribute('aria-pressed','false');
 await expect(sources.locator('summary')).toHaveText(['NEEDS-PROOF · Sales proof missing · Unresolved']);
 await totals.getByRole('button',{name:/Review verified sold/}).click();
 await expect(sources.locator('summary')).toHaveText(['SOLD · Confirmed sale · Verified sold']);
 await expect(totals.getByText('Sell-through unavailable until unresolved evidence is reviewed.')).toBeVisible();
 await sources.getByRole('button',{name:'Clear cohort outcome filter'}).click();
 await expect(heading).toBeFocused();
 await expect(sources.locator('summary')).toHaveCount(4);
 expect(reads).toBe(1);
});
