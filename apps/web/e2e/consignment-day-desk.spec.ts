import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px shop day desk resolves exact expired hold then stages same available item into native unpaid checkout',async({page})=>{
 await page.setViewportSize({width:390,height:844});const tenant='fixture-shop',id='00000000-0000-4000-8000-000000000001',dated=new Date().toISOString();
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentOperations';localStorage.setItem('activeTenantId','fixture-shop');createRoot(document.getElementById('root')).render(<C tenantId='fixture-shop' canWrite={true}/>);`},write:false,bundle:true,outfile:'day-desk.js',platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const base={sku:'TAG-01',askingPriceCents:1200,consignorShareBps:6000,consignorId:'fixture-consignor'};
 let record={id,tenantId:tenant,kind:'stock_item',status:'held',version:2,title:'Example jacket',createdAt:dated,updatedAt:dated,data:{...base,heldByMe:false,holdUntil:new Date(Date.now()-1000).toISOString() } as Record<string,unknown>};
 const requests:unknown[]=[];
 await page.route('**/*',async route=>{
  const u=new URL(route.request().url());if(u.origin!=='https://desk.invalid')return route.abort();
  if(u.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  if(u.pathname.endsWith('/industry-operations')&&route.request().method()==='GET')return route.fulfill({json:{records:[record],nextCursor:null,capabilities:{manager:true}}});
  if(u.pathname.endsWith('/industry-operations/'+id)&&route.request().method()==='PATCH'){
   expect(route.request().headers()['x-tenant-id']).toBe(tenant);const data=route.request().postDataJSON();requests.push(data);
   expect(data.expectedVersion).toBe(record.version);expect(data.status).toBe(record.status==='held'?'on_floor':'held');
   record={...record,status:data.status,version:record.version+1,data:data.status==='held'?{...base,heldByMe:true,holdUntil:new Date(Date.now()+900000).toISOString()}:base};
   return route.fulfill({json:record});
  }
  return route.fulfill({status:404,json:{error:'Unavailable fixture route'}});
 });
 await page.goto('https://desk.invalid/fixture');await page.addScriptTag({content:built.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByRole('button',{name:'Day desk',exact:true}).click();
 const expired=page.getByRole('region',{name:'Expired holds to clear'});await expired.getByRole('button',{name:'Release expired hold'}).click();
 expect(requests).toHaveLength(0);
 await expect(page.getByRole('button',{name:'Confirm release expired hold'})).toBeDisabled();
 await page.getByLabel('Physically returned expired tag').fill('TAG-01');
 await page.getByLabel('I checked this exact returned physical item', {exact:false}).check();
 await page.getByRole('button',{name:'Confirm release expired hold'}).click();
 await expect(expired.getByText('None currently recorded.')).toBeVisible();
 const floor=page.getByRole('region',{name:'Floor stock ready to sell'});await floor.getByRole('button',{name:'Stage unpaid checkout'}).click();
 await page.getByRole('button',{name:'Confirm stage unpaid checkout'}).click();
 await expect(page.getByRole('heading',{name:'Scan and stage a basket'})).toBeVisible();
 await expect(page.getByRole('region',{name:'Recorded tender checkout'}).getByText('Example jacket',{exact:true})).toBeVisible();
 expect(requests).toEqual([{status:'on_floor',expectedVersion:2},{status:'held',expectedVersion:3}]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
