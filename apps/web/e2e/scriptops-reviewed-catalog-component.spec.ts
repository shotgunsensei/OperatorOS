import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';
test('390px platform catalog adopts one exact reviewed edition explicitly and refuses mismatched response',async({page})=>{
 const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42644',tenant='synthetic-tenant',digest='a'.repeat(64);
 const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`import React from 'react';import {createRoot} from 'react-dom/client';import {ScriptOpsReviewedCatalog} from './src/components/module-shells/ScriptOpsReviewedCatalog';import {setActiveTenantId} from '@/lib/auth';setActiveTenantId(${JSON.stringify(tenant)});const root=createRoot(document.getElementById('root')!);const render=(canAdopt)=>root.render(<ScriptOpsReviewedCatalog canAdopt={canAdopt} onAdopted={()=>window.document.body.dataset.adopted='yes'} onOpen={id=>window.document.body.dataset.opened=id}/>);window.addEventListener('member',()=>render(false));render(true);`},bundle:true,write:false,outfile:'reviewed.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')}});
 let writes=0,wrong=true;await page.route('**/*',async route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
  expect(req.headers()['x-tenant-id']).toBe(tenant);
  if(req.method()==='GET'&&url.pathname.endsWith('/reviewed-catalog'))return route.fulfill({json:{tenantId:tenant,entries:[{name:'Inventory fixture',path:'packs/powershell/fixture.ps1',commit:'b'.repeat(40),contentSha256:'c'.repeat(64),license:'Apache-2.0',reviewReference:'synthetic-review',manifestDigest:digest,adoptionState:writes===2?'adopted':'available',...(writes===2?{adoptedScriptId:'00000000-0000-4000-8000-000000000001'}:{})}]}});
  if(req.method()==='POST'&&url.pathname.endsWith('/reviewed-catalog/adopt')){writes++;expect(req.postDataJSON()).toEqual({manifestDigest:digest,confirmed:true});return route.fulfill({json:{tenantId:wrong?'foreign':tenant,manifestDigest:digest,scriptId:'00000000-0000-4000-8000-000000000001',created:!wrong}});}
  throw Error('Unexpected request');});
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});await page.getByRole('button',{name:'Load reviewed editions'}).click();
 const adopt=page.getByRole('button',{name:'Adopt reviewed edition'});await expect(adopt).toBeDisabled();expect(writes).toBe(0);
 await page.getByRole('checkbox').check();await adopt.click();await expect(page.getByRole('status')).toContainText('could not be confirmed');expect(writes).toBe(1);await expect(page.locator('body')).not.toHaveAttribute('data-adopted','yes');
 wrong=false;await adopt.click();await expect(page.getByRole('status')).toContainText('Exact reviewed edition is available');expect(writes).toBe(2);await expect(page.locator('body')).toHaveAttribute('data-adopted','yes');
 await page.evaluate(()=>window.dispatchEvent(new Event('member')));await expect(adopt).toHaveCount(0);await expect(page.getByRole('button',{name:'Open reviewed script'})).toBeVisible();await page.getByRole('button',{name:'Load reviewed editions'}).click();await page.getByRole('button',{name:'Open reviewed script'}).click();await expect(page.locator('body')).toHaveAttribute('data-opened','00000000-0000-4000-8000-000000000001');expect(writes).toBe(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
