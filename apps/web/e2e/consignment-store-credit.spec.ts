import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('manager records exact private credit and reopens persisted account on a phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentStoreCredit';",
  "localStorage.setItem('activeTenantId','shop-fixture');createRoot(document.getElementById('root')).render(<C tenantId='shop-fixture' canEdit={true}/>);",
 ].join('\n')},write:false,bundle:true,outfile:'store-credit.js',platform:'browser',format:'iife',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const js=built.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
 const css=built.outputFiles.find(f=>f.path.endsWith('.css'))?.text;
 let entries:Array<Record<string,unknown>>=[];
 let postCount=0,savedReads=0;
 const suffix='/store-credit/CR-0123456789ABCDEF';
 await page.route('**/*',async route=>{
   const url=new URL(route.request().url());if(url.origin!=='https://desk.invalid')return route.abort();
   if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
   if(url.pathname.endsWith('/store-credit/CR-1234567890ABCDEF')&&route.request().method()==='GET')
     return route.fulfill({json:{accountCode:'CR-1234567890ABCDEF',entries:[],revision:0,balance:0}});
   if(!url.pathname.endsWith(suffix))return route.abort();
   expect(route.request().headers()['x-tenant-id']).toBe('shop-fixture');
   if(route.request().method()==='POST'){
     postCount++;
     const data=route.request().postDataJSON();
     expect(data).toMatchObject({kind:'issue',cents:2501,reason:'approved_adjustment',revision:0,reviewed:true});
     entries=[{...data,id:'00000000-0000-4000-8000-000000000099',delta:2501,revision:1,recordedAt:'2026-12-13T00:00:00Z'}];
     return route.fulfill({json:{accountCode:'CR-0000000000000000',entry:entries[0],replay:false,entries,revision:1,balance:2501}});
   }
   if(entries.length)savedReads++;
   return route.fulfill({json:{accountCode:'CR-0123456789ABCDEF',entries,revision:entries.length,balance:entries.length?2501:0}});
 });
 async function open(){
   await page.goto('https://desk.invalid/fixture');
   if(css)await page.addStyleTag({content:css});
   await page.addScriptTag({content:js});
   await page.getByLabel('Customer credit account code').fill('CR-0123456789ABCDEF');
   await page.getByRole('button',{name:'Open credit history'}).click();
 }
 await open();
 await expect(page.getByLabel('Recorded credit balance')).toContainText('$0.00');
 await page.getByLabel('Amount in USD').fill('25.01');
 await page.getByLabel('External evidence UUID').fill('00000000-0000-4000-8000-000000000001');
 await expect(page.getByRole('button',{name:'Record credit entry'})).toBeDisabled();
 await page.getByRole('checkbox').check();
 await page.getByRole('button',{name:'Record credit entry'}).click();
 await expect(page.getByRole('alert')).toContainText('Could not verify the exact credit account or saved entry');
 await expect(page.getByRole('status')).toHaveCount(0);
 await expect(page.getByLabel('External evidence UUID')).toHaveValue('00000000-0000-4000-8000-000000000001');
 await expect(page.getByLabel('Customer credit account code')).toBeDisabled();
 await page.getByRole('button',{name:'Check saved credit entry'}).click();
 await expect(page.getByRole('status')).toHaveText('Existing entry recovered; no duplicate.');
 expect(postCount).toBe(1);
 expect(savedReads).toBe(1);
 await open();
 await expect(page.getByLabel('Recorded credit balance')).toContainText('$25.01');
 await expect(page.getByRole('listitem')).toContainText('approved adjustment');
 await page.getByLabel('Amount in USD').fill('15.01');
 await page.getByLabel('External evidence UUID').fill('00000000-0000-4000-8000-000000000005');
 await page.getByLabel('Customer credit account code').fill('CR-1234567890ABCDEF');
 await expect(page.getByLabel('Recorded credit balance')).toHaveCount(0);
 await page.getByRole('button',{name:'Open credit history'}).click();
 await expect(page.getByLabel('Recorded credit balance')).toContainText('$0.00');
 await expect(page.getByLabel('Amount in USD')).toHaveValue('');
 await expect(page.getByLabel('External evidence UUID')).toHaveValue('');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
