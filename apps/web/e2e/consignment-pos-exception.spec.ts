import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('manager persists excluded row disposition on phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/PosExceptionDisposition';",
  "localStorage.setItem('activeTenantId','shop-fixture');createRoot(document.getElementById('root')).render(<C tenantId='shop-fixture' sourceId='fixture-source' row={3} canEdit={true}/>);",
 ].join('\n')},write:false,bundle:true,outfile:'pos-exception.js',platform:'browser',format:'iife',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const js=built.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
 const css=built.outputFiles.find(f=>f.path.endsWith('.css'))?.text;
 let saved=false;
 const ref='00000000-0000-4000-8000-000000000001';
 await page.route('**/*',async route=>{
   const url=new URL(route.request().url());if(url.origin!=='https://desk.invalid')return route.abort();
   if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
   if(!url.pathname.endsWith('/pos-exceptions/fixture-source/3'))return route.abort();
   expect(route.request().headers()['x-tenant-id']).toBe('shop-fixture');
   if(route.request().method()==='POST'){
     expect(route.request().postDataJSON()).toMatchObject({reference:ref,sourceReason:'changed',sourceSha256:'a'.repeat(64),
        expectedVersion:1,disposition:'source_reexport_required',reviewed:true});saved=true;
   }
   return route.fulfill({json:{sourceVersion:1,sourceReason:'changed',sourceSha256:'a'.repeat(64),
     options:['confirmed_nonposting','source_reexport_required'],receipt:saved?{id:'case-1',reference:ref,disposition:'source_reexport_required',reviewedAt:'2026-11-26T00:00:00Z'}:null}});
 });
 async function open(){
   await page.goto('https://desk.invalid/fixture');if(css)await page.addStyleTag({content:css});await page.addScriptTag({content:js});
   await page.getByText('Review excluded source row',{exact:true}).click();await page.getByRole('button',{name:'Load row disposition'}).click();
 }
 await open();
 await page.getByLabel('Review outcome').selectOption('source_reexport_required');
 await page.getByLabel('Opaque evidence UUID').fill(ref);
 await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Record row disposition'}).click();
 await expect(page.getByRole('status')).toContainText('corrected source export');
 await open();await expect(page.getByRole('status')).toContainText(ref);
 await expect(page.getByText('The original row stays excluded.',{exact:false})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
