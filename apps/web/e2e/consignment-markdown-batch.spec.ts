import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
for(const receipt of ['exact','wrong-price','duplicate-plan','policy'] as const)test('390px manager reviews two exact on-floor tags; batch receipt '+receipt,async({page})=>{
 const origin='https://desk.invalid',tenant='consignment-markdown-fixture';
 const stock=['TAG-A','TAG-B'].map((sku,i)=>({id:'a1000000-0000-4000-8000-00000000000'+(i+1),version:i+2,
  tenantId:tenant,kind:'stock_item',title:'Floor item '+(i+1),status:'on_floor',data:{sku,askingPriceCents:i?2200:1475}}));
 const bundle=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`
   import {useState} from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentMarkdowns';
   function Harness(){
     const [busy,setBusy]=useState(false),[refresh,setRefresh]=useState(false),[notice,setNotice]=useState('');
     const ops={records:${JSON.stringify(stock)},loading:false,working:busy,refreshRequired:refresh,create:async (payload,verify)=>{
       setBusy(true);
       try{
         const r=await fetch('/fixture-markdown',{method:'POST',body:JSON.stringify(payload)});
         if(!r.ok)throw Error('Verification failed');
         const saved=await r.json();
         if(verify&&!verify(saved)){setRefresh(true);throw Error('The exact saved record could not be verified.');}
         return saved;
       }finally{setBusy(false);}
     },reload(){}};
     return <C ops={ops} canEdit={!busy&&!refresh} canReviewBatch appliedNotice={notice} onAppliedNotice={setNotice}/>;
   }
   createRoot(document.getElementById('root')!).render(<Harness/>);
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
   expect(JSON.parse(command.data.lines)).toEqual(stock.map((row,i)=>({stockId:row.id,expectedVersion:row.version,oldCents:row.data.askingPriceCents,newCents:receipt==='policy'?(i?1650:1106):i?(receipt==='exact'?1626:1625):1050})));
   const data=command.data;
   if(receipt==='policy')expect(JSON.parse(data.policy)).toEqual({reference:'WINTER-POLICY',version:2,percent:25,minimumCents:1000});
   const ids=['a2000000-0000-4000-8000-000000000001','a2000000-0000-4000-8000-000000000002'];
   const lines=JSON.parse(data.lines);
   if(receipt==='wrong-price')lines[1].newCents=1700;
   if(receipt==='duplicate-plan')ids[1]=ids[0];
   return route.fulfill({json:{id:'a3000000-0000-4000-8000-000000000001',tenantId:tenant,version:1,status:'scheduled',
     kind:'markdown_batch_plan',data:{effectiveOn:data.effectiveOn,reference:data.reference,reason:data.reason,
       lines:JSON.stringify(lines),planIds:JSON.stringify(ids),...(data.policy?{policy:data.policy,policyReference:'WINTER-POLICY',policyVersion:2}:{})}}});
 });
 await page.setViewportSize({width:390,height:844});
 await page.goto(origin);
 await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByText('Review multiple markdowns',{exact:true}).click();
 await page.getByLabel('Shop tag 1').fill('TAG-A');
 await page.getByLabel('Shop tag 2').fill('TAG-A');
 await page.getByLabel('Batch price 2 (USD)').fill('16.25');
 if(receipt==='exact'){
   await page.getByLabel('Discount for blank prices (%)').fill('25',{timeout:3000});
   const fillPrices=page.getByRole('button',{name:'Fill blank markdown prices',exact:true});
   await fillPrices.click();
   await expect(page.getByLabel('Batch price 1 (USD)')).toHaveValue('');
   await expect(page.getByRole('status')).toContainText('No blank prices were filled.');
   await page.getByLabel('Shop tag 2').fill('TAG-B');
   await fillPrices.click();
   await expect(page.getByLabel('Batch price 1 (USD)')).toHaveValue('11.06');
   await expect(page.getByLabel('Batch price 2 (USD)')).toHaveValue('16.25');
   await page.getByLabel('Shop tag 1').fill('TAG-B');
   await expect(page.getByLabel('Batch price 1 (USD)')).toHaveValue('');
   await page.getByLabel('Shop tag 1').fill('TAG-A');
   expect(submitted).toBe(0);
   await page.getByLabel('Shop tag 2').fill('TAG-A');
 }
 if(receipt==='policy'){
   await page.getByLabel('Apply a reviewed shop markdown policy').check();
   await page.getByLabel('Policy reference').fill('WINTER-POLICY');
   await page.getByLabel('Policy revision').fill('2');
   await page.getByLabel('Policy discount (%)').fill('25');
   await page.getByLabel('Policy minimum price (USD)').fill('12.00');
 }else await page.getByLabel('Batch price 1 (USD)').fill('10.50');
 await page.getByLabel('Batch effective date (UTC)').fill(day);
 const reference=page.getByLabel('Batch reference');
 await reference.fill('WINTER/STAFF');
 expect(await reference.evaluate((input:HTMLInputElement)=>input.validity.patternMismatch)).toBe(true);
 await reference.fill('WINTER-STAFF');
 expect(await reference.evaluate((input:HTMLInputElement)=>input.checkValidity())).toBe(true);
 await page.getByLabel('Batch reason').fill('Reviewed seasonal floor items.');
 await page.getByRole('button',{name:'Review selected tags'}).click();
 await expect(page.getByRole('alert')).toContainText(receipt==='policy'?'falls below the policy minimum':'distinct exact on-floor tags');
 expect(submitted).toBe(0);
 await page.getByLabel('Shop tag 2').fill('TAG-B');
 await page.getByRole('button',{name:'Review selected tags'}).click();
 if(receipt==='policy'){
   await expect(page.getByRole('alert')).toContainText('falls below the policy minimum');
   await page.getByLabel('Policy minimum price (USD)').fill('10.00');
   await page.getByRole('button',{name:'Review selected tags'}).click();
   await expect(page.getByRole('region',{name:'Review exact markdown batch'})).toContainText('Policy WINTER-POLICY revision 2: 25% discount, minimum $10.00');
   await expect(page.getByRole('region',{name:'Review exact markdown batch'})).toContainText('$11.06');
 }else{
 await expect(page.getByRole('region',{name:'Review exact markdown batch'})).toContainText('TAG-A: $14.75 → $10.50');
 await expect(page.getByRole('region',{name:'Review exact markdown batch'})).toContainText('TAG-B: $22.00 → $16.25');
 }
 expect(submitted).toBe(0);
 if(receipt==='exact'){
   await page.getByLabel('I reviewed all selected tags and amounts.').check();
   await page.getByRole('button',{name:'Edit reviewed markdowns'}).click({timeout:2000});
   await expect(page.getByLabel('Shop tag 1')).toBeFocused();
   await expect(page.getByLabel('Shop tag 2')).toHaveValue('TAG-B');
   await expect(page.getByLabel('Batch price 2 (USD)')).toHaveValue('16.25');
   await expect(reference).toHaveValue('WINTER-STAFF');
   await expect(page.getByLabel('Batch effective date (UTC)')).toHaveValue(day);
   await expect(page.getByLabel('Batch reason')).toHaveValue('Reviewed seasonal floor items.');
   await page.getByLabel('Batch price 2 (USD)').fill('16.26');
   await page.getByRole('button',{name:'Review selected tags'}).click();
   await expect(page.getByRole('region',{name:'Review exact markdown batch'})).toContainText('TAG-B: $22.00 → $16.26');
   await expect(page.getByLabel('I reviewed all selected tags and amounts.')).not.toBeChecked();
   expect(submitted).toBe(0);
 }
 await page.getByLabel('I reviewed all selected tags and amounts.').check();
 await page.getByRole('button',{name:'Schedule all reviewed markdowns'}).click();
 if(receipt==='exact'||receipt==='policy'){
   await expect(page.getByRole('status')).toContainText('2 markdowns scheduled. No prices changed.');
 }else{
   await expect(page.getByRole('alert')).toContainText('Reload and verify this batch reference',{timeout:3000});
   await expect(page.getByRole('status')).toHaveCount(0);
   await expect(page.getByRole('region',{name:'Review exact markdown batch'})).toContainText('WINTER-STAFF');
   await expect(page.getByRole('button',{name:'Schedule all reviewed markdowns'})).toBeDisabled();
   await expect(page.getByRole('button',{name:'Reload current inventory and plans'})).toBeEnabled();
 }
 expect(submitted).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
