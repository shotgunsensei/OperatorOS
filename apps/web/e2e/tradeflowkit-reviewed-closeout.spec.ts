import {test,expect} from '@playwright/test';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px TradeFlowKit reviews completed native checklist and recovers original job closeout',async({page})=>{
 const workSummary='Verified actual repair, office review remains.';
 const ids=[1,2,3,4].map(i=>'00000000-0000-4000-8000-00000000000'+i),digest='a'.repeat(64);
 await page.setViewportSize({width:390,height:844});
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/module-shells/TradeFlowKitCloseoutDesk';localStorage.setItem('activeTenantId','fixture');createRoot(document.getElementById('root')).render(<C tenantKey='fixture' job={{id:'${ids[0]}',customerId:'${ids[1]}',version:2,title:'Service work',status:'in_progress'}} canWrite={true} pending={false} onSaved={()=>{window.saved=true}}/>);`},write:false,bundle:true,outfile:'closeout.js',platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 let original='',writes=0;const tasks=[{id:ids[2],title:'Confirm repair',version:3,status:'completed'}];
 await page.route('**/*',route=>{const u=new URL(route.request().url());if(u.origin!=='https://desk.invalid')return route.abort();if(u.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});expect(route.request().headers()['x-tenant-id']).toBe('fixture');
 if(u.searchParams.has('commandId')){expect(u.searchParams.get('commandId')).toBe(original);return route.fulfill({json:{receiptId:ids[3],jobId:ids[0],customerId:ids[1],priorVersion:2,newVersion:3,commandId:original,digest,workSummaryDigest:createHash('sha256').update(workSummary).digest('hex'),status:'done',completedAt:new Date().toISOString(),taskBasis:tasks.map(({id,version,status})=>({id,version,status}))}});}
 if(route.request().method()==='POST'){writes++;const d=route.request().postDataJSON();original=d.commandId;expect(d).toEqual({commandId:original,digest,reviewed:true,workSummary});return route.abort();}
 return route.fulfill({json:{jobId:ids[0],customerId:ids[1],title:'Service work',version:2,status:'in_progress',tasks,complete:true,canClose:true,digest}});});
 await page.goto('https://desk.invalid/fixture');await page.addScriptTag({content:built.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByRole('button',{name:'Finish field work and review checklist'}).click();await expect(page.getByText('Confirm repair · completed')).toBeVisible();
 await expect(page.getByRole('button',{name:'Record reviewed job completion'})).toBeDisabled();await page.getByRole('textbox',{name:'Field work handoff'}).fill(workSummary);await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Record reviewed job completion'}).click();await expect(page.getByRole('alert')).toBeVisible();await page.getByRole('button',{name:'Recover original closeout'}).click();await expect(page.getByRole('status')).toContainText('Job completion recorded');expect(writes).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
