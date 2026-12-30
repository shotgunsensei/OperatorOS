import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Volunteer phone filters exact service dates and keeps retry tied to the original response',async({page})=>{
  const origin='http://127.0.0.1:41892',tenant='church-volunteer-fixture';
  const path='/api/modules/church-ops/industry-operations/volunteer-self';
  const audits:unknown[]=[],batchWrites:unknown[]=[];let batchReceipt:any=null,batchReads=0;
  let scheduleReads=0;
  const row={coverageId:'97e994c7-293e-40e9-b9d9-6d29c919a4fc',coverageVersion:2,serviceVersion:1,role:'Sound',
    service:'Sunday',date:'2027-12-05',time:'09:00',location:'Sanctuary',status:'assigned'};
  const alternatives=[
    {...row,coverageId:'11111111-1111-4111-8111-111111111111',role:'Lighting',date:'2027-12-12',location:'Sanctuary Annex',status:'confirmed'},
    {...row,coverageId:'22222222-2222-4222-8222-222222222222',role:'Welcome',date:'2027-12-19',location:'Sanctuary Annex'},
  ];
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
    if(url.pathname===path){
      scheduleReads++;
      return route.fulfill({json:{assignments:[audits.length?{...row,status:'confirmed',coverageVersion:3}:row,...alternatives]}});
    }
    if(url.pathname===path+'/respond'){
      audits.push(route.request().postDataJSON());
      if(audits.length===1)return route.abort();
      return route.fulfill({json:{receiptId:'one-receipt',response:'accept'}});
    }
    if(url.pathname===path+'/respond-batch'){
      const cmd=route.request().postDataJSON();batchWrites.push(cmd);batchReceipt={batchId:cmd.batchId,receiptId:'33333333-3333-4333-8333-333333333333',results:cmd.responses.map((r:any,i:number)=>({...r,receiptId:'44444444-4444-4444-8444-'+String(i).padStart(12,'0'),resultingCoverageVersion:r.coverageVersion+1,recordedAt:'2027-12-01T00:00:00Z'}))};return route.abort();
    }
    if(url.pathname===path+'/batch-response-receipts/'+batchReceipt?.batchId){batchReads++;return route.fulfill({json:batchReceipt});}
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'));
  if(!js)throw new Error('Missing Church volunteer fixture script');
  await page.goto(origin);
  await page.addScriptTag({content:js.text});
  await page.getByRole('button',{name:'Load my assignments'}).click();
  const status=page.getByRole('combobox',{name:'Assignment status'});
  const location=page.getByRole('combobox',{name:'Assignment location'});
  const dateFilter=page.getByRole('combobox',{name:'Service date'});
  const cards=page.getByRole('article');
  await expect(page.getByText('Showing 3 of 3 assignments')).toBeVisible();
  await status.selectOption('assigned');
  await expect(cards.getByText('2027-12-12',{exact:false})).toHaveCount(0);
  await location.selectOption('Sanctuary');
  await expect(cards.getByText('2027-12-05',{exact:false})).toBeVisible();
  await expect(cards.getByText('2027-12-19',{exact:false})).toHaveCount(0);
  await status.selectOption('confirmed');
  await expect(page.getByText('No assignments match these filters.')).toBeVisible();
  await page.getByRole('button',{name:'Clear assignment filters'}).click();
  await expect(page.getByText('Showing 3 of 3 assignments')).toBeVisible();
  expect(scheduleReads).toBe(1);
  expect(audits).toHaveLength(0);
  await dateFilter.selectOption('2027-12-19');
  await expect(cards).toHaveCount(1);
  await expect(cards.getByText('2027-12-19 at 09:00 · Sanctuary Annex · Awaiting confirmation')).toBeVisible();
  await location.selectOption('Sanctuary');
  await expect(page.getByText('No assignments match these filters.')).toBeVisible();
  await dateFilter.selectOption('2027-12-05');
  await status.selectOption('assigned');
  await expect(page.getByRole('heading',{name:'Sunday: Sound'})).toBeVisible();
  const acceptance=cards.getByRole('button',{name:'Review acceptance'});
  await acceptance.click();
  const review=cards.getByRole('region',{name:'Review assignment response'});
  await expect(review).toBeFocused();
  await expect(review).toContainText('Sunday: Sound');
  await expect(review).toContainText('2027-12-05 at 09:00 · Sanctuary');
  await expect(dateFilter).toBeDisabled();
  await review.getByRole('button',{name:'Go back'}).click();
  await expect(review).toHaveCount(0);
  await expect(acceptance).toBeFocused();
  expect(audits).toHaveLength(0);
  await acceptance.click();
  await expect(status).toBeDisabled();
  await page.getByRole('button',{name:'Confirm acceptance'}).click();
  await expect(page.getByRole('alert')).toContainText('Retry this same response');
  await expect(page.getByRole('button',{name:'Load my assignments'})).toBeDisabled();
  await expect(location).toBeDisabled();
  await expect(dateFilter).toBeDisabled();
  await page.getByRole('button',{name:'Retry same response'}).click();
  await expect(page.getByRole('status')).toContainText('Receipt: one-receipt');
  await expect(page.getByText('No assignments match these filters.')).toBeVisible();
  expect(scheduleReads).toBe(2);
  await status.selectOption('confirmed');
  await expect(page.getByText('2027-12-05 at 09:00 · Sanctuary · Confirmed')).toBeVisible();
  expect(audits).toHaveLength(2);
  expect(audits[0]).toEqual(audits[1]);
  expect(audits[0]).toMatchObject({coverageId:row.coverageId,coverageVersion:2,serviceVersion:1,response:'accept'});
  await page.evaluate(()=>dispatchEvent(new StorageEvent('storage',{key:'activeTenantId'})));
  await expect(status).toHaveCount(0);
  await expect(page.getByRole('alert')).toContainText('Organization changed');
  await page.getByRole('button',{name:'Load my assignments'}).click();
  await expect(page.getByText('Showing 3 of 3 assignments')).toBeVisible();
  await expect(dateFilter).toHaveValue('');
  const batch=page.getByRole('region',{name:'Review multiple assignments'});await batch.getByRole('button',{name:'Review several assignments together'}).click();
  await batch.getByLabel('Response for Lighting').selectOption('decline');await batch.getByLabel('Response for Welcome').selectOption('accept');
  await expect(batch.getByRole('button',{name:'Save selected assignment responses'})).toBeDisabled();await batch.getByLabel(/I reviewed each selected assignment/).check();
  await batch.getByRole('button',{name:'Save selected assignment responses'}).click();const recovery=page.getByRole('region',{name:'Original batch recovery'});
  await expect(recovery).toBeVisible();await recovery.getByRole('button',{name:'Check original saved batch'}).click();await expect(page.getByText(/Original batch recorded: 1 accepted, 1 declined/)).toBeVisible();
  expect(batchWrites).toHaveLength(1);expect(batchReads).toBe(1);expect(batchWrites[0]).toMatchObject({responses:[{coverageId:alternatives[0].coverageId,response:'decline'},{coverageId:alternatives[1].coverageId,response:'accept'}]});
});

test('Volunteer phone keeps confirmed response receipt when schedule refresh fails and recovers read-only',async({page})=>{
  const origin='http://127.0.0.1:41893',tenant='church-response-refresh-fixture';
  const path='/api/modules/church-ops/industry-operations/volunteer-self';
  const commands:unknown[]=[];let scheduleReads=0;
  const row={coverageId:'97e994c7-293e-40e9-b9d9-6d29c919a4fc',coverageVersion:2,serviceVersion:1,role:'Sound',
    service:'Sunday',date:'2027-12-05',time:'09:00',location:'Sanctuary',status:'assigned'};
  const other={...row,coverageId:'other',date:'2027-12-19',location:'Annex'};
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import ChurchVolunteerSelf from './src/components/industry/ChurchVolunteerSelf';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<ChurchVolunteerSelf/>);
  `},bundle:true,write:false,outfile:'church-response-refresh.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    expect(route.request().headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===path){
      if(++scheduleReads===2)return route.fulfill({status:503,json:{error:'Synthetic schedule unavailable'}});
      return route.fulfill({json:{assignments:[commands.length?{...row,status:'confirmed',coverageVersion:3}:row,other]}});
    }
    if(url.pathname===path+'/respond'){
      commands.push(route.request().postDataJSON());
      return route.fulfill({json:{receiptId:'exact-saved-receipt',response:'accept'}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  const load=page.getByRole('button',{name:'Load my assignments'});
  await load.click();
  await page.getByRole('combobox',{name:'Assignment location'}).selectOption('Sanctuary');
  await page.getByRole('combobox',{name:'Assignment status'}).selectOption('assigned');
  await page.getByRole('button',{name:'Review acceptance'}).click();
  await page.getByRole('button',{name:'Confirm acceptance'}).click();
  await expect(page.getByRole('status')).toContainText('Receipt: exact-saved-receipt');
  await expect(page.getByRole('alert')).toContainText('Your response was saved. The schedule could not be refreshed.');
  await expect(page.getByRole('button',{name:'Retry same response'})).toHaveCount(0);
  await expect(page.getByRole('heading',{name:'Sunday: Sound'})).toHaveCount(0);
  await expect(load).toBeEnabled();
  await load.click();
  await expect(page.getByRole('combobox',{name:'Assignment status'})).toHaveValue('assigned');
  await expect(page.getByRole('combobox',{name:'Assignment location'})).toHaveValue('Sanctuary');
  await page.getByRole('combobox',{name:'Assignment status'}).selectOption('confirmed');
  await expect(page.getByText('2027-12-05 at 09:00 · Sanctuary · Confirmed')).toBeVisible();
  await expect(page.getByRole('status')).toContainText('Receipt: exact-saved-receipt');
  expect(commands).toHaveLength(1);
  expect(scheduleReads).toBe(3);
});


test('Mobile manager finds the exact existing account and explicitly links only the reviewed roster revision',async({page})=>{
  const tenant='church-volunteer-link',origin='http://127.0.0.1:41922';
  const path='/api/modules/church-ops/industry-operations/volunteer-self';
  const volunteerId='11111111-1111-4111-8111-111111111111',userId='22222222-2222-4222-8222-222222222222',membershipId='33333333-3333-4333-8333-333333333333';
  const roster=[{id:volunteerId,tenantId:tenant,kind:'volunteer',title:'Roster Alice',status:'active',version:3,data:{team:'AV'}}];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {ChurchVolunteerAccountLinks} from './src/components/industry/ChurchVolunteerSelf';
    localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<ChurchVolunteerAccountLinks tenantId={${JSON.stringify(tenant)}} roster={${JSON.stringify(roster)}} disabled={false}/>);
  `},bundle:true,write:false,outfile:'church-volunteer-link-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  let linked=false;
  const writes:unknown[]=[];
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===path+'/link-lookup'){
      expect(req.postDataJSON()).toEqual({email:'alice@example.invalid',volunteerId,rosterVersion:3});
      return route.fulfill({json:{userId,volunteerId,membershipId,rosterVersion:3,name:'Exact existing member'}});
    }
    if(url.pathname===path+'/link'&&req.method()==='GET')return route.fulfill({json:{userId,volunteerId,state:linked?'linked':'available'}});
    if(url.pathname===path+'/link'&&req.method()==='POST'){
      writes.push(req.postDataJSON());linked=true;
      return route.fulfill({json:{linked}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
  await page.getByText('Link a volunteer to an existing account',{exact:true}).click();
  await page.getByLabel('Roster entry').selectOption(volunteerId);
  await page.getByLabel('Exact existing account email').fill('alice@example.invalid');
  await page.getByRole('button',{name:'Find exact existing account'}).click();
  await expect(page.getByRole('region',{name:'Verified roster account'})).toContainText('Exact existing member');
  await expect(page.getByLabel('Exact existing account email')).toHaveValue('');
  expect(writes).toEqual([]);
  await page.getByRole('button',{name:'Link exact account'}).click();
  await expect(page.getByRole('status')).toContainText('currently active');
  expect(writes).toEqual([{action:'link',userId,volunteerId,verifiedPair:{membershipId,rosterVersion:3}}]);
});
