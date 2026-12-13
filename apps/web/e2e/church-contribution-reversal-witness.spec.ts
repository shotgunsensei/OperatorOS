import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Dormant phone witness displays original and reversed cents for each exact fund before acceptance',async({page})=>{
  const origin='http://127.0.0.1:41908',tenant='synthetic-church-witness';
  const path='/api/modules/church-ops/industry-operations/manual-contributions/correction';
  const audit:unknown[]=[];
  let accepted=false;
  const originalTotals={grossCents:1043,feeCents:43,netCents:1000,allocatedCents:1043};
  const reverseTotals={grossCents:-1043,feeCents:-43,netCents:-1000,allocatedCents:-1043};
  const review={format:'fund-witness-v1',currency:'USD',source:{id:'source',reference:'BATCH-ABC123',version:3,totals:originalTotals},
    correction:{id:'correction',reference:'CORR-ABC123',version:2,reason:'source-reconciliation',totals:reverseTotals},digest:'a'.repeat(64),
    funds:[{code:'GENERAL',originalCents:1000,reversalCents:-1000,netCents:0},{code:'PROGRAM',originalCents:43,reversalCents:-43,netCents:0}]};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Witness from './src/components/industry/ChurchContributionReversalReview';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Witness tenantId={${JSON.stringify(tenant)}} correctionId="correction"/>);
  `},bundle:true,write:false,outfile:'church-fund-witness-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(url.pathname===path+'/reversal-review')return route.fulfill({json:{status:accepted?'accepted':'pending',witnessed:accepted,review}});
    if(url.pathname===path+'/review'){
      audit.push(route.request().postDataJSON());accepted=true;return route.fulfill({json:{record:{status:'accepted',witnessed:true}}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing finance witness fixture script');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:'Load exact fund review',exact:true}).click();
  await expect(page.getByText('Original BATCH-ABC123 · version 3',{exact:true})).toBeVisible();
  await expect(page.getByText('Correction CORR-ABC123 · version 2',{exact:true})).toBeVisible();
  await expect(page.getByText('Reason: Source reconciliation',{exact:true})).toBeVisible();
  const funds=page.getByRole('list',{name:'Original and reversal by fund'});
  await expect(funds.getByRole('listitem').filter({hasText:'GENERAL'})).toContainText('Original $10.00 · Reversal -$10.00 · Difference $0.00');
  await expect(funds.getByRole('listitem').filter({hasText:'PROGRAM'})).toContainText('Original $0.43 · Reversal -$0.43 · Difference $0.00');
  const accept=page.getByRole('button',{name:'Accept witnessed reversal',exact:true});
  await expect(accept).toBeDisabled();
  await page.getByRole('checkbox',{name:'I reviewed the exact original version, reason, and each positive and negative fund amount.',exact:true}).check();
  await accept.click();
  await expect(page.getByText('Independent fund witness recorded. Original evidence remains locked.',{exact:true})).toBeVisible();
  await expect(page.getByRole('link',{name:/download|export|receipt/i})).toHaveCount(0);
  expect(audit).toEqual([{expectedVersion:2,decision:'accept',witness:{confirmed:true,originalVersion:3,digest:'a'.repeat(64)}}]);
});
