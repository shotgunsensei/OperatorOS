import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('manager scans exact same-bin pickups, previews, confirms and recovers lost response without another write',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentPickupBatch';",
  "const id=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');const row=(n,binCode='BACK/A1',consignorId=id(90))=>({id:id(n),kind:'stock_item',tenantId:'synthetic-shop',title:'Item '+n,status:'withdrawn',version:3,data:{sku:'TAG-'+n,consignorId,binCode,custodyTermsId:id(91),binTransferId:id(100+n),noticeReference:'NOTICE',noticeSentOn:'2026-12-01',pickupDueOn:'2026-12-20'}});localStorage.setItem('activeTenantId','synthetic-shop');createRoot(document.getElementById('root')).render(<C tenantId='synthetic-shop' stock={[row(1),row(2),row(3,'BACK/A2'),row(4,'BACK/A1',id(92))]} disabled={false} onReload={()=>{}}/>);",
 ].join('\n')},write:false,bundle:true,outfile:'pickup-batch.js',platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const js=built.outputFiles.find(f=>f.path.endsWith('.js'))!.text,css=built.outputFiles.find(f=>f.path.endsWith('.css'))?.text;
 let preview:any,receipt:any,posts=0;
 await page.route('**/*',async route=>{const url=route.request().url();if(url==='https://desk.invalid/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  if(url.endsWith('/pickup-batch/preview')){const command=route.request().postDataJSON();preview={tenantId:'synthetic-shop',requestId:command.requestId,consignorId:command.consignorId,bin:command.bin,previewDigest:'a'.repeat(64),lines:command.selection.map((l:any)=>({...l,title:l.sku,noticeOn:'2026-12-01',due:'2026-12-20'}))};return route.fulfill({json:preview});}
  if(url.endsWith('/pickup-batch')&&route.request().method()==='POST'){posts++;const body=route.request().postDataJSON();expect(body.confirmed).toBe(true);expect(body.previewDigest).toBe(preview.previewDigest);receipt={...preview,receiptId:'10000000-0000-4000-8000-000000000999',handoffOn:body.command.handoffOn,lines:preview.lines.map((l:any)=>({...l,resultingVersion:l.version+1}))};return route.abort();}
  if(url.includes('/pickup-batch?requestId=')){expect(new URL(url).searchParams.get('requestId')).toBe(receipt.requestId);return route.fulfill({json:receipt});}return route.abort();});
 await page.goto('https://desk.invalid/fixture');if(css)await page.addStyleTag({content:css});await page.addScriptTag({content:js});await page.getByText('Record multiple pickups together (2–8)').click();
 const scan=async(tag:string)=>{await page.getByLabel('Scan another exact pickup tag').fill(tag);await page.getByRole('button',{name:'Add pickup tag'}).click();};
 await scan('TAG-1');await scan('TAG-3');await expect(page.getByText('Choose another outstanding item', {exact:false})).toBeVisible();await scan('TAG-4');await scan('TAG-2');
 await page.getByLabel('Actual handback reference').fill('SYN-REFERENCE');await page.getByLabel('Actual authorized recipient').fill('Synthetic recipient');await page.getByRole('button',{name:'Review exact pickup batch'}).click();
 await expect(page.getByText('Verified original pickup evidence')).toBeVisible();const record=page.getByRole('button',{name:'Record 2 pickups atomically'});await expect(record).toBeDisabled();await page.getByRole('checkbox').check();await record.click();await expect(page.getByText('Original receipt not confirmed',{exact:false})).toBeVisible();await expect(record).toBeDisabled();await page.getByRole('button',{name:'Check original pickup receipt'}).click();await expect(page.getByText('Recorded pickup receipt',{exact:false})).toBeVisible();expect(posts).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 await page.setViewportSize({width:1440,height:900});await expect(page.getByText('Historical handback:',{exact:false})).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
});
