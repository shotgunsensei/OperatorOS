import {test,expect} from '@playwright/test';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px links selected original normalized POS sales only after exact file and manager review',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const csv='source_id,line_id,kind,date,sku,gross,tax,currency,original_id,original_line\nTX-1,L1,sale,2026-12-28,TAG-1,10.00,0,USD,,\nTX-1,L2,sale,2026-12-28,TAG-2,20.00,0,USD,,\n';
 const hash=createHash('sha256').update(csv).digest('hex');
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/PosSaleBatch';import {encodeConsignmentPosEvidence} from '@operatoros/sdk/consignment-pos-evidence';",
  `localStorage.setItem('activeTenantId','shop-fixture'); const source={id:'source',version:1,tenantId:'shop-fixture',data:{...encodeConsignmentPosEvidence([{line:2,reason:'matched',basis:1000},{line:3,reason:'matched',basis:2000}]),sourceSha256:'${hash}',totalRows:2,reviewed:2,duplicates:0,conflicts:0,invalid:0,unresolved:0,saleBasisCents:3000,refundBasisCents:0}};`,
  "const records=[1,2].map(i=>({id:'item-'+i,version:1,kind:'stock_item',status:'sold',data:{sku:'TAG-'+i,saleDate:'2026-12-28',saleCents:i*1000,checkoutReceiptId:'receipt',checkoutTenderRef:'TX-1'}}));createRoot(document.getElementById('root')).render(<C source={source} ops={{records,consignmentPosReconciliation:true,reload:()=>{}}} canEdit={true}/>);",
 ].join('\n')},write:false,bundle:true,outfile:'pos-sale-batch.js',platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 let posts=0;
 await page.route('**/*',async route=>{const url=new URL(route.request().url());if(url.origin!=='https://desk.invalid')return route.abort();if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});if(!url.pathname.endsWith('/pos-sale-batch'))return route.abort();posts++;
  expect(route.request().headers()['x-tenant-id']).toBe('shop-fixture');const data=route.request().postDataJSON();expect(data).toMatchObject({sourceId:'source',sourceVersion:1,sourceSha256:hash,reviewed:true,reason:'Reviewed exact register lines'});expect(data.selection).toHaveLength(2);
  return route.fulfill({json:{sourceId:'source',sourceSha256:hash,sourceVersion:1,links:[{id:'link-1',rowNumber:2,stockId:'item-1',basisCents:1000},{id:'link-2',rowNumber:3,stockId:'item-2',basisCents:2000}]}});
 });
 await page.goto('https://desk.invalid/fixture');await page.addScriptTag({content:built.outputFiles.find(f=>f.path.endsWith('.js'))!.text});await page.getByText('Match several existing sales at once').click();
 await page.getByLabel('Original normalized CSV').setInputFiles({name:'wrong.csv',mimeType:'text/csv',buffer:Buffer.from(csv+'\n')});await expect(page.getByRole('alert')).toContainText('does not match');
 await page.getByLabel('Original normalized CSV').setInputFiles({name:'register.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});await expect(page.getByRole('status')).toContainText('2 unlinked positive lines');
 await page.getByRole('button',{name:'Select first 20 exact matches'}).click();await page.getByLabel('Review reason').fill('Reviewed exact register lines');await expect(page.getByRole('button',{name:'Record selected original sale links'})).toBeDisabled();await page.getByLabel('I reviewed the original matching transaction references').check();await page.getByRole('button',{name:'Record selected original sale links'}).click();
 await expect(page.getByRole('status')).toContainText('Confirmed 2 original sale associations');expect(posts).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('390px links selected original normalized POS refunds with exact original sale references',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const csv='source_id,line_id,kind,date,sku,gross,tax,currency,original_id,original_line\nTX-1,L1,sale,2026-12-28,TAG-1,10.00,0,USD,,\nTX-1,L2,sale,2026-12-28,TAG-2,20.00,0,USD,,\nRF-1,R1,refund,2026-12-28,TAG-1,10.00,0,USD,TX-1,L1\nRF-2,R2,refund,2026-12-28,TAG-2,20.00,0,USD,TX-1,L2\n';
 const hash=createHash('sha256').update(csv).digest('hex');
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/PosSaleBatch';import {encodeConsignmentPosEvidence} from '@operatoros/sdk/consignment-pos-evidence';",
  `localStorage.setItem('activeTenantId','shop-fixture'); const source={id:'source',version:1,tenantId:'shop-fixture',data:{...encodeConsignmentPosEvidence([{line:2,reason:'matched',basis:1000},{line:3,reason:'matched',basis:2000},{line:4,reason:'matched',basis:-1000},{line:5,reason:'matched',basis:-2000}]),sourceSha256:'${hash}',totalRows:4,reviewed:4,duplicates:0,conflicts:0,invalid:0,unresolved:0,saleBasisCents:3000,refundBasisCents:3000}};`,
  "const records=[1,2].flatMap(i=>[{id:'item-'+i,version:2,kind:'stock_item',status:'sale_returned',data:{sku:'TAG-'+i}},{id:'return-'+i,tenantId:'shop-fixture',version:1,kind:'checkout_line_return',status:'recorded',data:{stockId:'item-'+i,sku:'TAG-'+i,returnDate:'2026-12-28',refundedItemCents:i*1000,refundReference:'RF-'+i,originalReference:'TX-1'}}]);createRoot(document.getElementById('root')).render(<C source={source} ops={{records,consignmentPosReconciliation:true,reload:()=>{}}} canEdit={true} refund/>);",
 ].join('\n')},write:false,bundle:true,outfile:'pos-sale-batch.js',platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 let posts=0;
 await page.route('**/*',async route=>{const url=new URL(route.request().url());if(url.origin!=='https://desk.invalid')return route.abort();if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});if(!url.pathname.endsWith('/pos-refund-batch'))return route.abort();posts++;
  expect(route.request().headers()['x-tenant-id']).toBe('shop-fixture');const data=route.request().postDataJSON();expect(data).toMatchObject({sourceId:'source',sourceVersion:1,sourceSha256:hash,reviewed:true,reason:'Reviewed exact register lines'});expect(data.selection).toHaveLength(2);expect(data.selection[0]).toMatchObject({returnId:"return-1",originalReference:"TX-1",refundReference:"RF-1"});
  return route.fulfill({json:{sourceId:'source',sourceSha256:hash,sourceVersion:1,links:[{id:'link-1',rowNumber:4,returnId:'return-1',stockId:'item-1',basisCents:-1000},{id:'link-2',rowNumber:5,returnId:'return-2',stockId:'item-2',basisCents:-2000}]}});
 });
 await page.goto('https://desk.invalid/fixture');await page.addScriptTag({content:built.outputFiles.find(f=>f.path.endsWith('.js'))!.text});await page.getByText('Match several existing refunds at once').click();
 await page.getByLabel('Original normalized refund CSV').setInputFiles({name:'wrong.csv',mimeType:'text/csv',buffer:Buffer.from(csv+'\n')});await expect(page.getByRole('alert')).toContainText('does not match');
 await page.getByLabel('Original normalized refund CSV').setInputFiles({name:'register.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});await expect(page.getByRole('status')).toContainText('2 unlinked refund lines');
 await page.getByRole('button',{name:'Select first 20 exact matches'}).click();await page.getByLabel('Review reason').fill('Reviewed exact register lines');await expect(page.getByRole('button',{name:'Record selected original refund links'})).toBeDisabled();await page.getByLabel('I reviewed the original matching transaction references').check();await page.getByRole('button',{name:'Record selected original refund links'}).click();
 await expect(page.getByRole('status')).toContainText('Confirmed 2 original refund associations');expect(posts).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
