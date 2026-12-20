import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
for(const donation of [false,true])for(const mode of ['direct','readback','different'] as const)test('different logged-in manager closes '+(donation?'completed donation documentation':'physical handback')+' review on phone ('+mode+')',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentPhysicalHandback';",
  `localStorage.setItem('activeTenantId','shop-fixture');createRoot(document.getElementById('root')).render(<C tenantId='shop-fixture' stockId='fixture-pickup' version={2} canEdit={true} donation={${donation}}/>);`,
 ].join('\n')},write:false,bundle:true,outfile:'physical-handback.js',platform:'browser',format:'iife',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const js=built.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
 const css=built.outputFiles.find(f=>f.path.endsWith('.css'))?.text;
 let first=true,reported=false,closed=false,wrongScope=true,wrongStage=false,conflict=false,dropPost=false,allowExactRead=false,wrongVersion=false,readbacks=0,posts=0;
 const result=donation?'verified_donation_documentation':'witnessed_physical_handback';
 const day=new Date().toISOString().slice(0,10);
 const evidence='00000000-0000-4000-8000-000000000001',independent='00000000-0000-4000-8000-000000000002';
 await page.route('**/*',async route=>{
   const url=new URL(route.request().url());if(url.origin!=='https://desk.invalid')return route.abort();
   if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
   if(!url.pathname.endsWith('/physical-handbacks/fixture-pickup'))return route.abort();
   expect(route.request().headers()['x-tenant-id']).toBe('shop-fixture');
   const posting=route.request().method()==='POST';
   if(posting){
     posts++;

     const data=route.request().postDataJSON();
     if(first){expect(data).toMatchObject({action:'report',observedOn:day,reference:evidence,expectedVersion:2,reviewed:true,reason:donation?'reported_donation_documentation_gap':'reported_physical_return'});reported=true;}
     else{expect(data).toMatchObject({action:'confirm',reportId:'case-1',reference:independent,reason:result,expectedVersion:2,reviewed:true});closed=true;}
   }
   if(closed&&posting&&mode==='readback')return route.abort('connectionreset');
   if(closed&&posting&&mode==='different')dropPost=true;
   if(closed&&!posting){readbacks++;conflict=mode==='different'&&!allowExactRead;}
   return route.fulfill({json:{stockId:wrongScope?'other-fixture':'fixture-pickup',stage:donation!==wrongStage?'donated':'picked_up',version:wrongVersion?3:2,originalOn:day,report:reported?{id:'case-1',observedOn:day,reference:evidence,reason:donation?'reported_donation_documentation_gap':'reported_physical_return',canConfirm:!first&&!closed}:null,
     closure:closed?{id:'final',outcome:result,reference:(dropPost&&posting)||conflict?evidence:independent,confirmedOn:day}:null}});
 });
 async function open(){
   await page.goto('https://desk.invalid/fixture');
   if(css)await page.addStyleTag({content:css});
   await page.addScriptTag({content:js});
   await page.getByText(donation?'Completed donation documentation review':'Physical handback discrepancy',{exact:true}).click();
   await page.getByRole('button',{name:donation?'Load completed donation evidence':'Load physical handback review'}).click();
 }
 await open();
 const loadButton=page.getByRole('button',{name:donation?'Load completed donation evidence':'Load physical handback review'});
 const recordButton=page.getByRole('button',{name:donation?'Record donation documentation gap':'Record physical handback report'});
 const mismatch=donation?'The result did not match this completed donation.':'The result did not match this recorded pickup.';
 await expect(page.getByRole('alert')).toContainText(mismatch);
 await expect(recordButton).toHaveCount(0);
 wrongScope=false;
 await loadButton.click();
 await expect(recordButton).toBeVisible();
 wrongStage=true;
 await loadButton.click();
 await expect(page.getByRole('alert')).toContainText(mismatch);
 await expect(recordButton).toHaveCount(0);
 wrongStage=false;wrongVersion=true;
 await loadButton.click();
 await expect(page.getByRole('alert')).toContainText(mismatch);
 await expect(recordButton).toHaveCount(0);
 wrongVersion=false;
 await loadButton.click();
 await page.getByLabel(donation?'Documentation gap observed on (UTC)':'Physically returned on (UTC)').fill(day);
 await page.getByLabel('Opaque evidence UUID').fill(evidence);
 await page.getByRole('checkbox').check();
 await page.getByRole('button',{name:donation?'Record donation documentation gap':'Record physical handback report'}).click();
 await expect(page.getByText(/Awaiting independent review/)).toBeVisible();
 first=false;await open();
 await page.getByLabel('Independent outcome').selectOption(result);
 await page.getByLabel('Opaque evidence UUID').fill(independent);
 await page.getByRole('checkbox').check();
 await page.getByRole('button',{name:'Close with independent evidence'}).click();
 if(mode==='different'){
   await expect(page.getByRole('alert')).toContainText('Could not verify this exact custody review',{timeout:3500});
   await expect(page.getByRole('status')).toHaveCount(0);
   const recover=page.getByRole('button',{name:'Check original custody submission'});
   await recover.click();
   await expect(page.getByRole('alert')).toContainText('did not match this exact custody review');
   await expect(page.getByRole('status')).toHaveCount(0);
   allowExactRead=true;
   await recover.click();
   await expect(page.getByRole('status')).toContainText(independent);
 }else{
   await expect(page.getByRole('status')).toContainText(donation?'Independently checked original donation evidence':'Independently witnessed handback',{timeout:3500});
   await expect(page.getByRole('status')).toContainText(independent);
 }
 expect(posts).toBe(2);expect(readbacks).toBe(mode==='direct'?0:mode==='different'?3:1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
