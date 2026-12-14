import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
const host='http://127.0.0.1:41987';
const tenant='synthetic-permit-pinned';
const path='/api/modules/permit-warranty/projects/job-a/inspections/inspection-a/internal-readiness';
const pin={id:'correction-a',version:2};
test.use({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});

test('pinned reinspection withholds changed or foreign repair and never auto-signs',async({page})=>{
  const bundle=await build({
    stdin:{resolveDir:web,loader:'tsx',contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {ConstructionInspectionReadiness} from './src/components/industry/ConstructionInspectionReadiness';
      localStorage.setItem('activeTenantId','${tenant}');
      createRoot(document.getElementById('root')).render(<ConstructionInspectionReadiness tenantId="${tenant}"
        projectId="job-a" inspectionId="inspection-a" canWrite target={${JSON.stringify(pin)}} />);
    `},
    bundle:true,write:false,outfile:'permit-pinned-readiness.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  });
  const requests:string[]=[];
  let mode:'exact'|'newer'|'other'|'forbidden'='exact';
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==host)return route.abort();
    if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',
      body:'<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main id="root"></main></body></html>'});
    expect(url.pathname).toBe(path);
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    requests.push(req.method());
    expect(req.method()).toBe('GET');
    if(mode==='forbidden')return route.fulfill({status:404,json:{error:'Inspection not found.'}});
    return route.fulfill({json:{state:'reviewable',sha256:'a'.repeat(64),failure:null,current:null,history:[],
      proof:{reference:mode==='exact'?'SYN-EXACT-PROOF':'SYN-WITHHOLD-PROOF',date:'2026-12-12',detail:'Synthetic'},
      assignment:{id:mode==='other'?'correction-b':pin.id,version:mode==='newer'?3:pin.version,instructions:'Synthetic repair'}}});
  });
  await page.goto(host+'/fixture');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const sign=page.getByRole('button',{name:'Sign exact internal review'});
  const reload=page.getByRole('button',{name:'Reload readiness'});
  await expect(sign).toBeVisible();
  await expect(page.getByText(/SYN-EXACT-PROOF/)).toBeVisible();
  for(const changed of ['newer','other'] as const){
    mode=changed;
    await Promise.all([page.waitForResponse(host+path),reload.click()]);
    await expect(page.getByRole('status')).toContainText('This exact correction changed or is no longer current. Nothing was signed.');
    await expect(sign).toHaveCount(0);
    await expect(page.getByText(/SYN-WITHHOLD-PROOF/)).toHaveCount(0);
  }
  mode='forbidden';
  await Promise.all([page.waitForResponse(host+path),reload.click()]);
  await expect(page.getByRole('alert')).toContainText('Inspection not found.');
  await expect(sign).toHaveCount(0);
  expect(requests).toEqual(['GET','GET','GET','GET']);
});
