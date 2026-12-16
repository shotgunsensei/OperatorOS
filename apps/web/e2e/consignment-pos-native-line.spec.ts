import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('manager opens exact linked original POS line without seeing raw evidence on phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/PosSaleAssociation';",
  "localStorage.setItem('activeTenantId','shop-fixture');const source={id:'fixture-source',version:1,tenantId:'shop-fixture',data:{sourceSha256:'a'.repeat(64)}}; const link={id:'fixture-link',version:1,tenantId:'shop-fixture',kind:'pos_sale_association',data:{sourceId:source.id,rowNumber:3,basisCents:2003,externalReference:'NO-REF',reason:'NO-NOTES'}}; createRoot(document.getElementById('root')).render(<C ops={{records:[link]}} source={source} row={3} basis={2003} canEdit={true}/>);",
 ].join('\n')},write:false,bundle:true,outfile:'pos-native-line.js',platform:'browser',format:'iife',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const js=built.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
 const css=built.outputFiles.find(f=>f.path.endsWith('.css'))?.text;
 await page.route('**/*',async route=>{
   const url=new URL(route.request().url());if(url.origin!=='https://desk.invalid')return route.abort();
   if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
   if(!url.pathname.endsWith('/pos-native-line/fixture-link'))return route.abort();
   expect(route.request().headers()['x-tenant-id']).toBe('shop-fixture');
   expect(route.request().method()).toBe('GET');
   expect(Object.fromEntries(url.searchParams)).toMatchObject({sourceId:'fixture-source',row:'3',sourceVersion:'1',
     associationVersion:'1',sourceSha256:'a'.repeat(64)});
   return route.fulfill({json:{sourceLine:3,recordedOn:'2026-11-26',originalItemCents:2003,originalReceiptId:'native-receipt',
    stage:'sale_returned',sku:'TAG-ABC'}});
 });
 await page.goto('https://desk.invalid/fixture');if(css)await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await page.getByText(/Recorded sale associated/).click();
 await expect(page.getByText(/NO-REF|NO-NOTES/)).toHaveCount(0);
 await page.getByRole('button',{name:'Open original checkout line'}).click();
 const detail=page.getByRole('region',{name:'Verified original checkout line'});
 await expect(detail).toContainText('TAG-ABC · $20.03 before tax');
 await expect(detail).toContainText('Returned after sale');
 await expect(detail).toContainText('Native receipt native-receipt');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
