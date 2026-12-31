import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';

const products=[{slug:'snapproofos',name:'SnapProofOS',compact:true},{slug:'outcall',name:'OutCall',compact:false}] as const;
for(const product of products)test('390px '+product.name+' header keeps workspace position as the organization loads', async ({ page }) => {
 const shell=resolve(import.meta.dirname,'../src/components/module-shells');
 const fixtureOrganization=product.compact?'Synthetic Property Operations, Western Region / Warehouse and Field Services':
  'Synthetic Property Operations in Western Region';
 const bundled=await build({
  stdin:{resolveDir:shell,loader:'tsx',contents:`
   import React from 'react';
   import {createRoot} from 'react-dom/client';
   import Header from './OperatorOSEcosystemHeader';
   const root=createRoot(document.querySelector('#root')!);
   const render=()=>root.render(<><Header moduleName={${JSON.stringify(product.name)}} moduleSlug={${JSON.stringify(product.slug)}}/><main>Module workspace</main></>);
   Object.assign(window,{loadOrganization:()=>{Object.assign(window,{fixtureOrganization:${JSON.stringify(fixtureOrganization)}});render();}});
   render();`},
  write:false,bundle:true,format:'iife',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"production"'},
  plugins:[{name:'isolated-header',setup(builder){
   builder.onResolve({filter:/^(@\/|\.\/SharedCustomerPicker$)/},args=>({path:args.path,namespace:'header-fixture'}));
   builder.onLoad({filter:/.*/,namespace:'header-fixture'},({path})=>{
    if(path.endsWith('/TenantProvider'))return {contents:'export const useTenant=()=>({activeTenant:window.fixtureOrganization?{id:"fixture",name:window.fixtureOrganization}:null});'};
    // No signed active trial is present in this layout-only fixture.
    if(path.endsWith('/TrialConversionNotice'))return {contents:'export const useActiveTrial=()=>null; export default ()=>null;'};
    if(path.endsWith('/AuthProvider'))return {contents:'export const useAuth=()=>({user:{name:"Synthetic field operator"}});'};
    if(path.endsWith('/app-logos'))return {contents:'export const getAppIdentity=()=>null;'};
    const label=path.endsWith('/TenantMessenger')?'Messages':path.endsWith('/OperatorOSAccountMenu')?'Account':null;
    return {resolveDir:shell,contents:label?`import React from 'react';export default ()=>React.createElement('button',null,${JSON.stringify(label)});`:'export default ()=>null;'};
   });
  }}],
 });
 const origin='http://127.0.0.1:47991';
 await page.setViewportSize({width:390,height:844});
 await page.route('**/*',route=>{
  const url=new URL(route.request().url());
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/app.js')return route.fulfill({contentType:'application/javascript',body:bundled.outputFiles[0].text});
  return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Header fixture</title><div id="root"></div><script src="/app.js"></script></html>'});
 });
 await page.goto(origin);
 const main=page.getByRole('main');
 await expect(main).toBeVisible();
 const y=(await main.boundingBox())?.y;
 const nav=page.getByRole('navigation',{name:'OperatorOS account'});
 const navY=(await nav.boundingBox())?.y;
 await page.evaluate(()=> (window as typeof window&{loadOrganization:()=>void}).loadOrganization());
 const disclosure=page.locator('.operatoros-ecosystem-header__compact-context summary');
 if(product.compact)await expect(disclosure).toContainText('Synthetic Property Operations',{timeout:2000});
 else {
  const descriptor=page.locator('.operatoros-ecosystem-header__context');
  await expect(descriptor).toContainText('Synthetic Property Operations',{timeout:2000});
  await expect(descriptor).toContainText('Synthetic field operator');
 }
 expect((await nav.boundingBox())?.y).toBe(navY);
 expect((await main.boundingBox())?.y).toBe(y);
 await expect(page.getByRole('button',{name:'Messages'})).toBeVisible();
 if(product.compact){
  await disclosure.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('details.operatoros-ecosystem-header__compact-context p')).toContainText('Synthetic field operator');
 }
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
