import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('different manager seals received quarantine handoff on phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentReturnQuarantine';",
  "localStorage.setItem('activeTenantId','shop-fixture');createRoot(document.getElementById('root')).render(<C tenantId='shop-fixture' returnId='fixture-return' canEdit={true}/>);",
 ].join('\n')},write:false,bundle:true,outfile:'return-quarantine.js',platform:'browser',format:'iife',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const js=built.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
 const css=built.outputFiles.find(f=>f.path.endsWith('.css'))?.text;
 let saved=false, unavailable=false, sameManager=true, mode:'lost'|'other'='lost';
 let posts=0,reads=0;
 const ref='00000000-0000-4000-8000-000000000003',day=new Date().toISOString().slice(0,10);
 await page.route('**/*',async route=>{
  const url=new URL(route.request().url());if(url.origin!=='https://desk.invalid')return route.abort();
  if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  if(!url.pathname.endsWith('/return-quarantine/fixture-return'))return route.abort();
  expect(route.request().headers()['x-tenant-id']).toBe('shop-fixture');
  if(route.request().method()==='POST'){
    posts++;
    expect(route.request().postDataJSON()).toMatchObject({reference:ref,returnVersion:1,stockVersion:2,handoffOn:day,reviewed:true});saved=true;
    sameManager=mode==='lost';
    return route.abort();
  }
  reads++;
  if(unavailable)return route.fulfill({status:409,json:{error:'Return evidence changed. Review the current return before retrying.'}});
  return route.fulfill({json:{returnId:'fixture-return',returnVersion:1,stockVersion:2,returnedOn:day,canRecord:!saved,
   handoff:saved?{id:'witnessed-1',reference:ref,handoffOn:day,recordedByCurrentManager:sameManager}:null}});
 });
 async function open(){
  await page.goto('https://desk.invalid/fixture');if(css)await page.addStyleTag({content:css});await page.addScriptTag({content:js});
  await page.getByText('Complete quarantine custody record',{exact:true}).click();
  await page.getByRole('button',{name:'Load quarantine custody'}).click();
 }
 await open();await page.getByLabel('Actual handoff date (UTC)').fill(day);
 await page.getByLabel('Opaque custody evidence UUID').fill(ref);
 await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Seal verified handoff'}).click();
 await expect(page.getByRole('status')).toContainText('Physical handoff to original consignor recorded');
 await expect(page.getByText(/confirmed from the original saved receipt/)).toBeVisible();
 expect([posts,reads]).toEqual([1,2]);
 await open();await expect(page.getByRole('status')).toContainText(ref);
 unavailable=true;
 await page.getByRole('button',{name:'Load quarantine custody'}).click();
 await expect(page.getByRole('alert')).toContainText('Return evidence changed');
 await expect(page.getByText(/Physical handoff to original consignor recorded/)).toHaveCount(0);
 unavailable=false;
 await page.getByRole('button',{name:'Load quarantine custody'}).click();
 await expect(page.getByRole('status')).toContainText(ref);
 mode='other';saved=false;
 await open();await page.getByLabel('Actual handoff date (UTC)').fill(day);
 await page.getByLabel('Opaque custody evidence UUID').fill(ref);
 await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Seal verified handoff'}).click();
 await expect(page.getByRole('alert')).toContainText('Could not confirm this handoff attempt');
 await expect(page.getByText(/confirmed from the original saved receipt/)).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Seal verified handoff'})).toHaveCount(0);
 expect(posts).toBe(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
