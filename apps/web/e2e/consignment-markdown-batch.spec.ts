import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px manager reviews two exact on-floor tags and schedules one batch without changing today’s prices',async({page})=>{
 const origin='https://desk.invalid',tenant='consignment-markdown-fixture';
 const stock=['TAG-A','TAG-B'].map((sku,i)=>({id:'a1000000-0000-4000-8000-00000000000'+(i+1),version:i+2,
  tenantId:tenant,kind:'stock_item',title:'Floor item '+(i+1),status:'on_floor',data:{sku,askingPriceCents:i?2200:1475}}));
 const bundle=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
   import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentMarkdowns';
   const ops={records:${JSON.stringify(stock)},loading:false,working:false,refreshRequired:false,create:async payload=>{
     const r=await fetch('/fixture-markdown',{method:'POST',body:JSON.stringify(payload)});if(!r.ok)throw Error('Verification failed');return r.json();
   },reload(){}};
   createRoot(document.getElementById('root')!).render(<C ops={ops} canEdit appliedNotice="" onAppliedNotice={()=>{}}/>);
 `},bundle:true,write:false,outfile:'markdown-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const day=new Date(Date.now()+86400_000).toISOString().slice(0,10);
 let submitted=0;
 await page.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin!==origin)return route.abort();
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
   if(url.pathname!=='/fixture-markdown'||route.request().method()!=='POST')return route.abort();
   submitted++;
   const command=route.request().postDataJSON();
   expect(command).toMatchObject({kind:'markdown_batch_plan',data:{effectiveOn:day,reference:'WINTER-STAFF',reviewed:true}});
   expect(JSON.parse(command.data.lines)).toEqual(stock.map((row,i)=>({stockId:row.id,expectedVersion:row.version,oldCents:row.data.askingPriceCents,newCents:i?1625:1050})));
   return route.fulfill({json:{id:'batch-receipt-id',kind:'markdown_batch_plan'}});
 });
 await page.setViewportSize({width:390,height:844});
 await page.goto(origin);
 await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByText('Review multiple markdowns',{exact:true}).click();
 await page.getByLabel('Shop tag 1').fill('TAG-A');
 await page.getByLabel('Batch price 1 (USD)').fill('10.50');
 await page.getByLabel('Shop tag 2').fill('TAG-A');
 await page.getByLabel('Batch price 2 (USD)').fill('16.25');
 await page.getByLabel('Batch effective date (UTC)').fill(day);
 const reference=page.getByLabel('Batch reference');
 await reference.fill('WINTER/STAFF');
 expect(await reference.evaluate((input:HTMLInputElement)=>input.validity.patternMismatch)).toBe(true);
 await reference.fill('WINTER-STAFF');
 expect(await reference.evaluate((input:HTMLInputElement)=>input.checkValidity())).toBe(true);
 await page.getByLabel('Batch reason').fill('Reviewed seasonal floor items.');
 await page.getByRole('button',{name:'Review selected tags'}).click();
 await expect(page.getByRole('alert')).toContainText('distinct exact on-floor tags');
 expect(submitted).toBe(0);
 await page.getByLabel('Shop tag 2').fill('TAG-B');
 await page.getByRole('button',{name:'Review selected tags'}).click();
 await expect(page.getByRole('region',{name:'Review exact markdown batch'})).toContainText('TAG-A: $14.75 → $10.50');
 await expect(page.getByRole('region',{name:'Review exact markdown batch'})).toContainText('TAG-B: $22.00 → $16.25');
 expect(submitted).toBe(0);
 await page.getByLabel('I reviewed all selected tags and amounts.').check();
 await page.getByRole('button',{name:'Schedule all reviewed markdowns'}).click();
 await expect(page.getByRole('status')).toContainText('2 markdowns scheduled. No prices changed.');
 expect(submitted).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
