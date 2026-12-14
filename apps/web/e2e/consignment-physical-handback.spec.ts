import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('different logged-in manager closes physical handback review on phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentPhysicalHandback';",
  "localStorage.setItem('activeTenantId','shop-fixture');createRoot(document.getElementById('root')).render(<C tenantId='shop-fixture' stockId='fixture-pickup' canEdit={true}/>);",
 ].join('\n')},write:false,bundle:true,outfile:'physical-handback.js',platform:'browser',format:'iife',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const js=built.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
 const css=built.outputFiles.find(f=>f.path.endsWith('.css'))?.text;
 let first=true,reported=false,closed=false;
 const day=new Date().toISOString().slice(0,10);
 const evidence='00000000-0000-4000-8000-000000000001',independent='00000000-0000-4000-8000-000000000002';
 await page.route('**/*',async route=>{
   const url=new URL(route.request().url());if(url.origin!=='https://desk.invalid')return route.abort();
   if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
   if(!url.pathname.endsWith('/physical-handbacks/fixture-pickup'))return route.abort();
   expect(route.request().headers()['x-tenant-id']).toBe('shop-fixture');
   if(route.request().method()==='POST'){
     const data=route.request().postDataJSON();
     if(first){expect(data).toMatchObject({action:'report',observedOn:day,reference:evidence,expectedVersion:2,reviewed:true});reported=true;}
     else{expect(data).toMatchObject({action:'confirm',reportId:'case-1',reference:independent,reason:'witnessed_physical_handback',expectedVersion:2,reviewed:true});closed=true;}
   }
   return route.fulfill({json:{version:2,originalOn:day,report:reported?{id:'case-1',observedOn:day,reference:evidence,canConfirm:!first&&!closed}:null,
     closure:closed?{id:'final',outcome:'witnessed_physical_handback',reference:independent,confirmedOn:day}:null}});
 });
 async function open(){
   await page.goto('https://desk.invalid/fixture');
   if(css)await page.addStyleTag({content:css});
   await page.addScriptTag({content:js});
   await page.getByText('Physical handback discrepancy',{exact:true}).click();
   await page.getByRole('button',{name:'Load physical handback review'}).click();
 }
 await open();
 await page.getByLabel('Physically returned on (UTC)').fill(day);
 await page.getByLabel('Opaque evidence UUID').fill(evidence);
 await page.getByRole('checkbox').check();
 await page.getByRole('button',{name:'Record physical handback report'}).click();
 await expect(page.getByText(/Awaiting independent review/)).toBeVisible();
 first=false;await open();
 await page.getByLabel('Independent outcome').selectOption('witnessed_physical_handback');
 await page.getByLabel('Opaque evidence UUID').fill(independent);
 await page.getByRole('checkbox').check();
 await page.getByRole('button',{name:'Close with independent evidence'}).click();
 await expect(page.getByRole('status')).toContainText('Independently witnessed handback');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
