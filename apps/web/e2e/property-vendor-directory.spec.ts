import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';
test('manager phone saves private vendor directory card then chooses the authorized vendor for native assignment',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42089',tenant='synthetic-vendor-directory';
  const root='/api/modules/hoa-property-management/vendor-work',vendor='vendor-exact';
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Work from './src/components/industry/PropertyVendorWork';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Work tenantId={${JSON.stringify(tenant)}} mode="manager"/>);
  `},bundle:true,write:false,outfile:'vendor-directory.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  let profile:Record<string,unknown>|null=null,writes=0;
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===root+'/routing-options')return route.fulfill({json:{units:[{id:'unit-exact',name:'Unit 21'}],vendors:[{id:vendor,name:'Fixture repair account'}]}});
    if(url.pathname===root+'/routing')return route.fulfill({json:{work:[]}});
    if(url.pathname===root+'/directory/'+vendor){
      if(req.method()==='PUT'){writes++;const data=req.postDataJSON();expect(data.expectedVersion).toBe(0);profile=data.profile;return route.abort('failed');}
      return route.fulfill({json:{vendorId:vendor,version:profile?1:0,profile,counts:{open:2,awaiting:1,accepted:4}}});
    }
    throw Error('Unexpected '+req.method()+' '+url.pathname);
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByText('Vendor directory and workload',{exact:true}).click();
  await page.getByLabel('Directory vendor').selectOption(vendor);
  await expect(page.getByText(/Open assignments: 2/)).toBeVisible();
  await page.getByLabel('Company / business name').fill('Fixture Repairs');
  await page.getByLabel('Trades / services').fill('Exterior plumbing');
  await page.getByLabel('Private routing notes').fill('Manager only');
  await page.getByLabel('I verified these business contact details.').check();
  await page.getByRole('button',{name:'Save vendor contact card'}).click();
  await expect(page.getByText('Vendor contact card saved.')).toBeVisible();
  await page.getByRole('button',{name:'Choose this vendor for an assignment'}).click();
  await expect(page.getByLabel('Authorized vendor account')).toHaveValue(vendor);
  expect(writes).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
