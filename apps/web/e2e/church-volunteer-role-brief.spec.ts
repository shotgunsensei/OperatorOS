import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Private role brief opens only beside the current accepted assignment on a phone',async({page})=>{
  const origin='http://127.0.0.1:41892',tenant='church-volunteer-fixture';
  const path='/api/modules/church-ops/industry-operations/volunteer-self';
  const audits:unknown[]=[];let published=true, revision=1;
  const row={coverageId:'97e994c7-293e-40e9-b9d9-6d29c919a4fc',coverageVersion:2,serviceVersion:1,role:'Sound',
    service:'Sunday',date:'2027-12-05',time:'09:00',location:'Sanctuary',status:'assigned'};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import ChurchVolunteerSelf from './src/components/industry/ChurchVolunteerSelf';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<ChurchVolunteerSelf/>);
  `},bundle:true,write:false,outfile:'church-volunteer-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    expect(route.request().headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===path)return route.fulfill({json:{assignments:audits.length?[{...row,status:'confirmed',coverageVersion:2+revision,serviceVersion:revision,time:revision===1?'09:00':'10:30'}]:[row]}});
    if(url.pathname===path+'/brief/'+row.coverageId)return published
      ?route.fulfill({json:{coverageId:row.coverageId,coverageVersion:2+revision,serviceVersion:revision,steps:['check-in','reset-station']}})
      :route.fulfill({status:404,json:{error:'Not found'}});
    if(url.pathname===path+'/respond'){
      audits.push(route.request().postDataJSON());
      return route.fulfill({json:{receiptId:'one-receipt',response:'accept'}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church volunteer fixture script');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:'Load my assignments'}).click();
  await expect(page.getByRole('heading',{name:'Sunday: Sound'})).toBeVisible();
  await page.getByRole('button',{name:'Review acceptance'}).click();
  await page.getByRole('button',{name:'Confirm acceptance'}).click();
  await expect(page.getByRole('status').filter({hasText:'Receipt:'})).toContainText('Receipt: one-receipt');
  await expect(page.getByText('2027-12-05 at 09:00 · Sanctuary · Confirmed')).toBeVisible();
  expect(audits).toHaveLength(1);
  await page.getByRole('button',{name:'Open my role brief'}).click();
  await expect(page.getByRole('region',{name:'Current role brief'})).toContainText('Reset your station before you leave');
  revision=2;
  await page.getByRole('button',{name:'Open my role brief'}).click();
  await expect(page.getByRole('alert')).toContainText('Load your assignments again');
  await expect(page.getByRole('region',{name:'Current role brief'})).toHaveCount(0);
  await expect(page.getByText(/09:00 · Sanctuary/)).toHaveCount(0);
  await page.getByRole('button',{name:'Load my assignments'}).click();
  await expect(page.getByText('2027-12-05 at 10:30 · Sanctuary · Confirmed')).toBeVisible();
  const asked=page.waitForRequest(req=>new URL(req.url()).pathname===path+'/brief/'+row.coverageId);
  await page.getByRole('button',{name:'Open my role brief'}).click();
  expect(new URL((await asked).url()).searchParams.toString()).toBe('coverageVersion=4&serviceVersion=2');
  await expect(page.getByRole('region',{name:'Current role brief'})).toContainText('Reset your station before you leave');
  published=false;
  await page.getByRole('button',{name:'Open my role brief'}).click();
  await expect(page.getByRole('alert')).toContainText('No current role brief');
  await expect(page.getByRole('region',{name:'Current role brief'})).toHaveCount(0);
});
