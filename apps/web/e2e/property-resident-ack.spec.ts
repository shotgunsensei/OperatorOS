import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';
test('390px resident acknowledges exact current update and assigned reviewer reads only its acknowledgment',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42092',tenant='synthetic-resident-ack';
  const item={id:'case-exact',version:3,status:'under_review',update:'Your repair is being reviewed.'};
  const root='/api/modules/hoa-property-management/private-cases';
  const digest='a'.repeat(64),at='2026-12-28T14:00:00.000Z';
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Cases from './src/components/industry/PropertyPrivateCases';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Cases tenantId={${JSON.stringify(tenant)}} mode={location.search?'reviewer':'resident'}/>);
  `},bundle:true,write:false,outfile:'resident-ack.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  let saved=false,writes=0,reviewer=false,residentEvidenceChecks=0,reviewerEvidenceChecks=0;
  const privateEvidence='/api/modules/hoa-property-management/private-evidence';
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    // Capability read is isolated from resident acknowledgment. Neither an
    // inactive tenant policy nor a denied role permits private file access.
    if(url.pathname===privateEvidence+'/access'){
      expect(req.method()).toBe('GET');expect(url.search).toBe('');expect(req.postData()).toBeNull();
      if(reviewer){reviewerEvidenceChecks++;return route.fulfill({status:403,headers:{'Cache-Control':'private, no-store'},json:{error:'Evidence unavailable'}});}
      residentEvidenceChecks++;return route.fulfill({headers:{'Cache-Control':'private, no-store'},json:{enabled:false}});
    }
    if(url.pathname.startsWith(privateEvidence+'/'))throw Error('Private evidence unavailable; unexpected '+req.method()+' '+url.pathname);
    if(url.pathname===root+'/mine')return route.fulfill({json:{units:[],reports:[item]}});
    if(url.pathname===root+'/assigned')return route.fulfill({json:{assigned:[item]}});
    if(url.pathname===root+'/'+item.id+'/review')return route.fulfill({json:{...item,description:'Synthetic resident concern',internalNote:'PRIVATE STAFF NOTE'}});
    if(url.pathname===root+'/'+item.id+'/update-acknowledgment'){
      if(req.method()==='PUT'){expect(req.postDataJSON()).toEqual({expectedVersion:3,digest,readConfirmed:true});writes++;saved=true;return route.abort('failed');}
      return route.fulfill({json:{caseId:item.id,version:3,status:item.status,available:true,acknowledgedAt:saved?at:null,...(reviewer?{}:{update:item.update,digest})}});
    }
    throw Error('Unexpected '+req.method()+' '+url.pathname);
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});
  await expect.poll(()=>residentEvidenceChecks).toBeGreaterThan(0);
  await expect(page.getByRole('heading',{name:'Repair photos',exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Scan and store private file'})).toHaveCount(0);
  await page.getByRole('button',{name:'Check current update to acknowledge'}).click();
  await page.getByRole('button',{name:'I read this update'}).click();
  await expect(page.getByText(/Current update acknowledged/)).toBeVisible();
  await expect(page.getByText('PRIVATE STAFF NOTE')).toHaveCount(0);
  expect(writes).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  reviewer=true;await page.goto(origin+'/?reviewer');await page.addScriptTag({content:code.outputFiles[0].text});
  await page.getByRole('button',{name:'Under review · '+item.id}).click();
  await expect.poll(()=>reviewerEvidenceChecks).toBeGreaterThan(0);
  await expect(page.getByRole('heading',{name:'Repair photos',exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Scan and store private file'})).toHaveCount(0);
  await page.getByRole('button',{name:'Check resident acknowledgment'}).click();
  await expect(page.getByText(/Current update acknowledged/)).toBeVisible();
  await expect(page.getByRole('button',{name:'I read this update'})).toHaveCount(0);
  expect(writes).toBe(1);
});
