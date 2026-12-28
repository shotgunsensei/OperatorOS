import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';
test('390px manager allocates exact verified vendor reference then reviewer records the native internal split',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42096',tenant='synthetic-vendor-allocation';
  const root='/api/modules/hoa-property-management/vendor-historical-refs';
  const source={id:'reference-1',reviewId:'review-1',amountCents:10789,verificationHash:'a'.repeat(64)};
  const entry={...source,referenceCode:'HIST-001',digest:'d'.repeat(64),verifiedAt:'2026-12-28T14:00:00Z',verificationNote:'Independently checked.'};
  const basis={evidenceId:source.id,reviewId:source.reviewId,amountCents:source.amountCents,verificationHash:source.verificationHash,sourceSeal:'b'.repeat(64)};
  const draft={id:'allocation-1',version:1,state:'draft',evidenceId:source.id,reviewId:source.reviewId,sourceSeal:basis.sourceSeal,amountCents:10789,
    operatingCents:6000,reserveCents:4789,reason:'Maintenance allocation planning.',digest:'c'.repeat(64),reviewHash:null,canRevise:true,canReview:false};
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Desk from './src/components/industry/PropertyVendorHistoricalReference';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Desk tenantId={${JSON.stringify(tenant)}}/>);
  `},bundle:true,write:false,outfile:'allocation.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  let saved=false,reviewer=false,reviewed=false,writes=0;
  const result=()=>!saved?null:reviewed?{...draft,version:2,state:'reviewed',reviewHash:'e'.repeat(64),canRevise:false,canReview:false}:
    {...draft,canRevise:!reviewer,canReview:reviewer};
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===root)return route.fulfill({json:{reviewedInvoices:[],refs:[entry]}});
    if(url.pathname===root+'/'+source.id)return route.fulfill({json:{reference:entry,canVerify:false}});
    if(url.pathname===root+'/'+source.id+'/fund-allocation'){
      if(req.method()==='PUT'){writes++;expect(req.postDataJSON()).toEqual({expectedVersion:0,sourceSeal:basis.sourceSeal,operatingCents:6000,
        reserveCents:4789,reason:draft.reason,planningOnlyConfirmed:true});saved=true;return route.abort('failed');}
      return route.fulfill({json:{basis,allocation:result()}});
    }
    if(url.pathname===root+'/'+source.id+'/fund-allocation/review'&&req.method()==='PUT'){
      writes++;expect(req.postDataJSON()).toEqual({expectedVersion:1,digest:draft.digest,planningOnlyConfirmed:true});reviewed=true;return route.fulfill({json:result()});
    }
    throw Error('Unexpected '+req.method()+' '+url.pathname);
  });
  async function open(){await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});
    await page.getByLabel('Open saved historical reference').selectOption(source.id);
    await page.getByRole('button',{name:'Open verified fund allocation'}).click();}
  await page.setViewportSize({width:390,height:844});await open();
  await page.getByLabel('Operating allocation (USD)').fill('60.00');await page.getByLabel('Reserve allocation (USD)').fill('47.89');
  await page.getByLabel('Internal allocation reason').fill(draft.reason);
  await page.getByLabel('I verified the exact split for planning only.').check();
  await page.getByRole('button',{name:'Save internal allocation'}).click();
  await expect(page.getByText('Internal fund allocation saved for independent review.')).toBeVisible();
  reviewer=true;await open();
  await page.getByLabel('I independently reviewed this exact fund split and source. No posting authorized.').check();
  await page.getByRole('button',{name:'Review internal allocation'}).click();
  await expect(page.getByText('Independent internal fund allocation reviewed. No funds moved.')).toBeVisible();
  expect(writes).toBe(2);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
