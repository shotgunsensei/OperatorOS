import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
import {readFile} from 'node:fs/promises';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px cashier downloads original validated receipt copy with no provider or return action',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const id='00000000-0000-0000-0000-000000000001',receipt={id:'00000000-0000-0000-0000-000000000002',tenantId:'fixture',kind:'recorded_cart',version:1,status:'recorded',data:{itemRefs:JSON.stringify([{id,version:3,askingCents:1500}]),receiptLines:JSON.stringify([{id,title:'Coat',sku:'TAG-A',proceedsCents:1500}]),recordedOn:'2026-12-29',tenderReference:'REF-777',tenderMethod:'cash',itemCount:1,proceedsCents:1500,externalTaxCents:75,recordedTenderCents:1575}};
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentReceiptCopy';localStorage.setItem('activeTenantId','fixture');createRoot(document.getElementById('root')).render(<C tenantId='fixture' receipt={${JSON.stringify(receipt)}} ready={true}/>);`},write:false,bundle:true,outfile:'receipt.js',platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 await page.route('**/*',route=>new URL(route.request().url()).pathname==='/fixture'?route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'}):route.abort());
 await page.goto('https://desk.invalid/fixture');await page.addScriptTag({content:built.outputFiles.find(f=>f.path.endsWith('.js'))!.text});await page.getByLabel('Original receipt copy format').selectOption('standard');
 const received=page.waitForEvent('download');await page.getByRole('button',{name:'Download printable original receipt copy'}).click();const download=await received;expect(download.suggestedFilename()).toBe('original-checkout-copy-'+receipt.id+'.html');const body=await readFile((await download.path())!,'utf8');expect(body).toContain('REF-777');expect(body).toContain('$15.75');expect(body).toContain('Not a processor-issued receipt');
});
