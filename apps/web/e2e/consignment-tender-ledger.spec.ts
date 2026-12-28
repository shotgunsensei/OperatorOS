import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
import {readFileSync} from 'node:fs';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px reconciles native tender allocations and refuses a stale source-digest CSV',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentTenderLedger';localStorage.setItem('activeTenantId','fixture-shop');createRoot(document.getElementById('root')).render(<C tenantId='fixture-shop'/>);`},write:false,bundle:true,outfile:'tender-ledger.js',platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const day=new Date().toISOString().slice(0,10),digest='a'.repeat(64),party='00000000-0000-4000-8000-000000000001';
 const totals={sales:1,returns:1,listedCents:2000,discountCents:500,saleBasisCents:1500,externalTaxCents:100,drawerLinkedCashCents:0,unlinkedCashCents:0,externalCardCents:1600,refundCents:400,refundCashCents:0,refundCardCents:0,refundCreditCents:0,refundUnknownCents:400,consignorSalesCents:900,shopSalesCents:600,consignorReversalCents:240,shopReversalCents:160,netConsignorMovementCents:660,netShopMovementCents:440};
 const proof={from:day,through:day,digest,totals,consignors:[{consignorId:party,saleCents:1500,refundCents:400,shareSalesCents:900,shareReversalCents:240,netShareMovementCents:660}]};
 let stale=false,invalid=true;
 await page.route('**/*',route=>{const u=new URL(route.request().url());if(u.origin!=='https://desk.invalid')return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
 if(u.pathname.endsWith('/tender-ledger.csv')){expect(u.searchParams.get('digest')).toBe(digest);if(stale)return route.fulfill({status:409,json:{error:'Changed'}});
 return route.fulfill({contentType:'text/csv',headers:{'x-consignment-ledger-digest':digest},body:['kind,from_utc,through_utc,ledger_sha256,source_id',['window',day,day,digest].join(','),'sale_allocation,,,,source'].join('\r\n')});}
 if(u.pathname.endsWith('/tender-ledger'))return route.fulfill({json:invalid?{...proof,totals:{...totals,consignorSalesCents:901}}:proof});return route.abort();});
 await page.goto('https://desk.invalid');await page.addScriptTag({content:built.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByRole('button',{name:'Review exact tender ledger'}).click();await expect(page.getByRole('alert')).toContainText('do not reconcile');invalid=false;
 await page.getByRole('button',{name:'Review exact tender ledger'}).click();await expect(page.getByText('Verified native movement totals')).toBeVisible();await expect(page.getByText('$6.60',{exact:true})).toBeVisible();
 await page.getByText('Per-consignor share movements (1)').click();await expect(page.getByText('net movement $6.60',{exact:false})).toBeVisible();
 const pending=page.waitForEvent('download');await page.getByRole('button',{name:'Download verified tender ledger CSV'}).click();const file=await pending;expect(readFileSync((await file.path())!,'utf8')).toContain(digest);
 stale=true;await page.getByRole('button',{name:'Download verified tender ledger CSV'}).click();await expect(page.getByRole('alert')).toContainText('No partial export');await expect(page.getByRole('button',{name:'Download verified tender ledger CSV'})).toHaveCount(0);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
