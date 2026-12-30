import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'), req=createRequire(resolve(web,'package.json'));
let js='',css='';
test.beforeAll(async()=>{
 const r=await(req('esbuild') as typeof import('esbuild')).build({
  stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentOperations';",
  "localStorage.setItem('activeTenantId','tenant-fixture');const App=C;createRoot(document.getElementById('root')).render(<App tenantId='tenant-fixture' canWrite={true}/>);"].join('\n')},
  write:false,bundle:true,outfile:'daily.js',platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
  nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}
 });js=r.outputFiles.find(f=>f.path.endsWith('.js'))!.text;css=r.outputFiles.find(f=>f.path.endsWith('.css'))!.text;
});
test('390px Consignment blocks conflicting stock pages and recovers on one clean reload',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const original={id:'stock-conflict',kind:'stock_item',tenantId:'tenant-fixture',
   title:'Original mug',status:'on_floor',version:1,updatedAt:'2026-12-06T08:00:00Z',
   data:{sku:'MUG-1',askingPriceCents:1000}};
 const replacement={...original,title:'Current mug',version:2,data:{sku:'MUG-2',askingPriceCents:1000}};
 const reads:string[]=[],writes:string[]=[];
 let phase:'cycle'|'conflict'|'current'='cycle';
 await page.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.hostname!=='desk.invalid')return route.abort();
   if(url.pathname==='/stock-pages')return route.fulfill({contentType:'text/html',
     body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
   if(request.method()!=='GET'){writes.push(request.method()+' '+url.pathname);return route.abort();}
   if(url.pathname.endsWith('/industry-operations/cash-shift'))return route.fulfill({json:{active:null,lastClose:null}});
   if(!url.pathname.endsWith('/modules/consignment/industry-operations'))return route.abort();
   expect(request.headers()['x-tenant-id']).toBe('tenant-fixture');
   const after=url.searchParams.get('after')??'first';
   reads.push(after);
   const result={capabilities:{manager:true}};
   if(phase==='current')return route.fulfill({json:{...result,records:[replacement],nextCursor:null}});
   if(phase==='cycle'){
     if(reads.length>3)return route.abort();
     const nextCursor=after==='page-two'?'page-three':'page-two';
     return route.fulfill({json:{...result,records:after==='first'?[original]:[],nextCursor}});
   }
   if(after==='first')return route.fulfill({json:{...result,records:[original],nextCursor:'page-two'}});
   expect(after).toBe('page-two');
   return route.fulfill({json:{...result,records:[replacement],nextCursor:null}});
 });
 await page.goto('https://desk.invalid/stock-pages');
 await page.addStyleTag({content:css});
 await page.addScriptTag({content:js});
 await expect(page.getByRole('alert')).toHaveText('Could not finish loading all records. Refresh to try again.');
 await expect(page.getByRole('region',{name:'Checkout tag scanner'})).toHaveCount(0);
 expect(reads).toEqual(['first','page-two','page-three']);
 expect(writes).toEqual([]);
 phase='conflict';
 await page.getByRole('button',{name:'Retry loading stock'}).click();
 await expect(page.getByRole('alert')).toHaveText('Stock records changed while loading. Refresh before using this workspace.');
 await expect(page.getByRole('region',{name:'Checkout tag scanner'})).toHaveCount(0);
 expect(reads).toEqual(['first','page-two','page-three','first','page-two']);
 phase='current';
 await page.getByRole('button',{name:'Retry loading stock'}).click();
 await page.getByRole('button',{name:'Checkout',exact:true}).click();
 const scanner=page.getByRole('region',{name:'Checkout tag scanner'});
 const tag=scanner.getByRole('textbox',{name:'Scan or enter checkout tag'});
 await tag.fill('MUG-1');await tag.press('Enter');
 await expect(scanner.getByText('No exact tag match.')).toBeVisible();
 await tag.fill('MUG-2');await tag.press('Enter');
 await expect(scanner.getByText('Current mug',{exact:true})).toBeVisible();
 await expect(scanner.getByRole('button',{name:'Hold and add scanned item'})).toBeEnabled();
 expect(reads).toEqual(['first','page-two','page-three','first','page-two','first']);
 expect(writes).toEqual([]);
 // A switch through Inventory must unmount checkout UI once; conditional siblings cannot reuse the same tenant-only key.
 for(let i=0;i<3;i++){
  await page.getByRole('button',{name:'Inventory',exact:true}).click();
  await expect(scanner).toHaveCount(0);
  await page.getByRole('button',{name:'Checkout',exact:true}).click();
  await expect(scanner).toHaveCount(1);await expect(tag).toHaveCount(1);
 }
 expect(writes).toEqual([]);
});
