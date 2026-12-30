import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px independent manager reviews exact override and recovers lost receipt',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentOverrideReview';
 localStorage.setItem('activeTenantId','shop-fixture');const row={id:'00000000-0000-4000-8000-000000000001',tenantId:'shop-fixture',kind:'intake_split_exception',status:'recorded',version:1,data:{reference:'SOURCE-A',sku:'TAG-A',baseShareBps:6000,exceptionShareBps:5500,askingCents:2000,reason:'Reviewed original exception'}};
 createRoot(document.getElementById('root')).render(<C tenantId='shop-fixture' records={[row]} canEdit={true}/>);`},write:false,bundle:true,outfile:'override-review.js',platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const source='00000000-0000-4000-8000-000000000001',digest='a'.repeat(64),ref='REVIEW-A',notes='Reviewed exact source evidence.',proof={sourceId:source,sourceVersion:1,sourceDigest:digest,role:'delegated_manager',sourceRecordedByMe:false,evidence:{kind:'split_exception',reference:'SOURCE-A',tag:'TAG-A',baseShareBps:6000,exceptionShareBps:5500,askingCents:2000,reason:'Reviewed original exception'}};
 let self=true,saved=false,posts=0;
 await page.route('**/*',route=>{const u=new URL(route.request().url());if(u.origin!=='https://desk.invalid')return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
 if(u.pathname.endsWith('/override-review/'+source)){
   if(route.request().method()==='POST'){posts++;expect(route.request().postDataJSON()).toEqual({sourceVersion:1,sourceDigest:digest,outcome:'verified',reference:ref,reason:notes,reviewed:true});saved=true;return route.abort();}
   return route.fulfill({json:{...proof,sourceRecordedByMe:self,canReview:!self&&!saved,review:saved?{id:'00000000-0000-4000-8000-000000000002',outcome:'verified',reference:ref,reason:notes,reviewedOn:'2026-12-29',reviewerRole:'delegated_manager',recordedByMe:true}:null}});
 }return route.abort();});
 await page.goto('https://desk.invalid');await page.addScriptTag({content:built.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByLabel('Original override').selectOption(source);await page.getByRole('button',{name:'Load exact override evidence'}).click();
 await expect(page.getByText('A different existing authorized manager',{exact:false})).toBeVisible();await expect(page.getByRole('button',{name:'Record independent review'})).toHaveCount(0);
 self=false;await page.getByRole('button',{name:'Load exact override evidence'}).click();const region=page.getByRole('region',{name:'Verified original override'});await expect(region).toContainText('55.00%');await expect(region).toContainText('Delegated manager');
 await region.getByLabel('Audit outcome').selectOption('verified');await region.getByLabel('Independent review evidence reference').fill(ref);await region.getByLabel('Independent review notes').fill(notes);await region.getByRole('checkbox').check();await region.getByRole('button',{name:'Record independent review'}).click();
 await expect(page.getByRole('alert')).toContainText('not confirmed');await page.getByRole('button',{name:'Check original review receipt'}).click();await expect(page.getByRole('status')).toContainText('Exact independent review receipt confirmed');await expect(region).toContainText(ref);expect(posts).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
