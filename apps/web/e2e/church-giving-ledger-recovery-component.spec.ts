import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';
test('390px giving pilot reopens an exact original batch after lost response without repeating a write',async({page})=>{
 const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41998';
 const tenant='synthetic-giving',base='/api/modules/church-ops/giving-ledger';
 const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
  import React from 'react';import {createRoot} from 'react-dom/client';
  import Ledger from './src/components/industry/ChurchGivingLedger';
  localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
  createRoot(document.getElementById('root')!).render(<Ledger tenantId={${JSON.stringify(tenant)}}/>);
 `},bundle:true,write:false,outfile:'church-giving-ledger-pilot.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src')}});
 type FixtureCommand={batchId:string;draft:{date:string;source:string;allocations:{fundCode:string;cashCents:number;checkCents:number}[]}};
 const writes:{id:string;body:FixtureCommand}[]=[];
 let committed:{id:string;body:FixtureCommand}|null=null;
 await page.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
  if(!url.pathname.startsWith(base))return route.abort();
  expect(req.headers()['x-tenant-id']).toBe(tenant);
  const path=url.pathname.slice(base.length),method=req.method();
  if(path==='/access'&&method==='GET')return route.fulfill({json:{admin:false,role:'prepare',fundCodes:['GENERAL','MISSIONS']}});
  if(path==='/batches'&&method==='GET')return route.fulfill({json:{batches:committed?[{batchId:committed.body.batchId,
    date:'2026-12-20',version:1,totalCents:3000,state:'awaiting-independent-count'}]:[],nextBefore:null}});
  if(path.startsWith('/commands/')&&method==='PUT'){
   const id=path.split('/').at(-1)!,body=req.postDataJSON() as FixtureCommand;writes.push({id,body});committed={id,body};return route.abort();
  }
  if(committed&&path==='/commands/'+committed.id&&method==='GET')return route.fulfill({json:{
   commandId:committed.id,kind:'create',batchId:committed.body.batchId,version:1,replayed:true}});
  if(committed&&path==='/batches/'+committed.body.batchId&&method==='GET')return route.fulfill({json:{
   batchId:committed.body.batchId,revisions:[{eventId:committed.id,version:1,preparedByYou:true,at:'2026-12-23T12:00:00Z',
    draft:committed.body.draft,totals:{cashCents:1000,checkCents:2000,totalCents:3000}}]}});
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 const form=page.getByRole('form',{name:'Prepare aggregate giving batch'});
 await form.getByLabel('Giving date').fill('2026-12-20');
 await form.getByText('Import aggregate CSV (integer cents only)').click();
 await form.getByLabel('Aggregate CSV').fill('fund_code,cash_cents,check_cents\nGENERAL,1000,2000');
 await form.getByRole('button',{name:'Review imported aggregate rows'}).click();
 await expect(form.getByLabel('Fund code')).toHaveValue('GENERAL');
 await form.getByRole('button',{name:'Save aggregate batch'}).click();
 await expect(page.getByRole('region',{name:'Unconfirmed giving command'})).toBeVisible();
 await expect.poll(()=>writes.length).toBe(1);
 expect(writes[0].body.draft).toEqual({date:'2026-12-20',source:'aggregate-csv',allocations:[{fundCode:'GENERAL',cashCents:1000,checkCents:2000}]});
 const marker=await page.evaluate(key=>sessionStorage.getItem(key),'operatoros:church-giving-pending:'+tenant);
 expect(marker).not.toBeNull();
 expect(JSON.parse(marker!)).toEqual({id:writes[0].id,kind:'create',batchId:writes[0].body.batchId,version:1});
 await page.reload();await page.addScriptTag({content:built.outputFiles[0].text});
 await expect(page.getByRole('region',{name:'Unconfirmed giving command'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Save aggregate batch'})).toBeDisabled();
 await page.getByRole('button',{name:'Check original saved command'}).click();
 await expect(page.getByRole('region',{name:'Current giving batch'})).toContainText('Source total: $30.00');
 await expect(page.getByRole('region',{name:'Unconfirmed giving command'})).toHaveCount(0);
 expect(writes).toHaveLength(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
