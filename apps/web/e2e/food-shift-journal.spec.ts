import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),origin='https://food-shift-journal.invalid';
test('independent manager seals exact native shift journal, preserves pending evidence and records a corrected review',async({page,context,request})=>{
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';import Register from './src/components/industry/FoodTruckRegister';
    import {setActiveTenantId} from '@/lib/auth';const {tenant}=document.documentElement.dataset;setActiveTenantId(tenant);
    createRoot(document.getElementById('root')).render(<Register tenantId={tenant} canWrite={true} canManage={true}/>);
  `},bundle:true,write:false,outfile:'food-shift-journal.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')}});
  const server=spawn(process.execPath,['--import','tsx','test/fixtures/serve-food-register-browser.ts','--pickup-disposition'],{cwd:resolve(web,'../api'),
    env:{...process.env,OPERATOROS_FOOD_CASH_REFUND_SPLIT_ENABLED:'1'},stdio:['ignore','pipe','pipe']});
  try{
    const f=await new Promise<{url:string;tenant:string;station:string;menu:string;session:string;managerSession:string;foreignSession:string;foreignTenant:string;cookieName:string;completedReleaseSteps:number}>((ready,reject)=>{
      let errors='';server.stderr?.on('data',d=>errors+=String(d));server.once('error',reject);server.once('exit',code=>reject(Error('Fixture exited '+code+': '+errors.slice(-1500))));
      createInterface({input:server.stdout!}).on('line',l=>{if(l.startsWith('register-fixture-ready '))ready(JSON.parse(l.slice('register-fixture-ready '.length)));});
    });
    expect(new URL(f.url).hostname).toBe('127.0.0.1');expect(f.completedReleaseSteps).toBeGreaterThanOrEqual(138);
    const root='/v1/modules/food-truck-ops/register',station=root+'/stations/'+f.station;
    const call=async(method:string,path:string,data?:object,session=f.session,tenant=f.tenant)=>{const r=await request.fetch(f.url+path,{method,data,headers:{cookie:f.cookieName+'='+session,'x-tenant-id':tenant}});return {status:r.status(),wire:await r.json()};};
    const drawer=randomUUID(),order=randomUUID(),d=root+'/drawers/'+drawer,path=d+'/orders/'+order,journal=station+'/history/'+drawer+'/journal';
    expect((await call('PUT',station+'/drawers/'+drawer,{floatCents:5000})).status).toBe(201);
    expect((await call('GET',journal,undefined,f.managerSession)).status).toBe(404);
    expect((await call('PUT',path,{expectedMenuId:f.menu,channel:'walk-up',note:'',tipCents:50,lines:[{itemId:'taco',variantId:'regular',quantity:1,modifierIds:['beans']}]})).status).toBe(201);
    expect((await call('POST',path+'/cash',{operationId:randomUUID(),expectedVersion:1,receivedCents:200})).status).toBe(200);
    const paid=await call('POST',path+'/cash',{operationId:randomUUID(),expectedVersion:2,receivedCents:500});expect(paid.status).toBe(200);const receipt=paid.wire.receiptId;
    expect(receipt).toMatch(/^[a-f0-9-]{36}$/);
    const refund=randomUUID();expect((await call('PUT',d+'/receipts/'+receipt+'/cash-refunds/'+refund,{amountCents:100,reason:'Returned part of original sale'},f.managerSession)).status).toBe(201);
    expect((await call('PUT',d+'/movements/'+randomUUID(),{kind:'drop',amountCents:200,reason:'Safe drop'})).status).toBe(201);
    expect((await call('PUT',d+'/close',{countedCents:5300})).wire).toMatchObject({appliedCashCents:617,refundedCashCents:100,expectedCents:5317,varianceCents:-17});
    expect((await call('GET',journal)).status).toBe(404);expect((await call('GET',journal,undefined,f.foreignSession,f.foreignTenant)).status).toBe(404);
    const initial=await call('GET',journal,undefined,f.managerSession);expect(initial.status,JSON.stringify(initial.wire)).toBe(200);
    expect(initial.wire.snapshot).toMatchObject({subtotalCents:525,taxCents:42,tipCents:50,appliedCashCents:617,receivedCents:700,changeCents:83,refundCategories:null,
      refundedCashCents:100,movementNetCents:-200,expectedCents:5317,varianceCents:-17,externalCardFeesCents:null,pendingNativeOrders:0});
    const firstInput={basis:initial.wire.basis,previousId:null,status:'external-followup-pending',note:'Check separate card ledger',reviewed:true};
    expect((await call('PUT',journal+'/'+randomUUID(),firstInput)).status).toBe(403);
    await context.addCookies([{name:f.cookieName,value:f.managerSession,url:origin,httpOnly:true,secure:true,sameSite:'Lax'}]);await page.setViewportSize({width:390,height:844});
    await page.route('**/*',async route=>{
      const u=new URL(route.request().url());if(u.origin!==origin)return route.abort();
      if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html data-tenant="${f.tenant}"><meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>`});
      if(!u.pathname.startsWith('/api/modules/food-truck-ops/'))return route.abort();
      const result=await route.fetch({url:f.url+u.pathname.replace(/^\/api\//,'/v1/')+u.search,maxRedirects:0});return route.fulfill({response:result});
    });
    await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
    await page.getByText('Shift history and receipt lookup',{exact:true}).click();await page.getByRole('button',{name:'Load closed shifts'}).click();
    await page.getByText('Shift settlement journal',{exact:true}).click();const desk=page.getByRole('region',{name:'Shift settlement journal'});
    await desk.getByRole('button',{name:'Review exact journal'}).click();await expect(desk).toContainText('Refund allocation pending evidence');
    await expect(desk).toContainText('$6.17');await expect(desk).toContainText('No unresolved native tenders');
    await desk.getByLabel('Review note or correction (no customer/payment details)').fill(firstInput.note);
    await desk.getByLabel(/I independently reviewed/).check();await desk.getByRole('button',{name:'Seal manager journal review'}).click();
    await expect(desk).toContainText('Immutable journal review saved');const first=(await call('GET',journal,undefined,f.managerSession)).wire.reviews[0];
    expect(first).toMatchObject({basis:firstInput.basis,previousId:null,status:firstInput.status,note:firstInput.note});
    const download=page.waitForEvent('download');await desk.getByRole('button',{name:/Download immutable journal/}).click();const file=await download;expect(file.suggestedFilename()).toContain(first.id);
    const day=initial.wire.snapshot.sales[0].issuedAt.slice(0,10),split=station+'/drawers/'+drawer+'/receipts/'+receipt+'/cash-refunds/'+refund+'/split-evidence/'+randomUUID();
    const splitResult=await call('PUT',split,{expectedRefundCents:100,itemsCents:80,taxCents:5,tipCents:15,sourceDate:day,sourceRef:'RETURN-001',evidenceConfirmed:true},f.managerSession);expect(splitResult.status,JSON.stringify(splitResult.wire)).toBe(201);
    expect((await call('PUT',journal+'/'+randomUUID(),{...firstInput,previousId:first.id,note:'Stale source'},f.managerSession)).status).toBe(409);
    await desk.getByRole('button',{name:'Refresh shift journal'}).click();await expect(desk).toContainText('Native evidence changed since the latest review');await expect(desk).toContainText('Documented refund allocation: items $0.80, tax $0.05, tips $0.15');
    await desk.getByLabel('Review note or correction (no customer/payment details)').fill('Refund allocation now documented');await desk.getByRole('combobox',{name:'External settlement status'}).selectOption('no-external-tender-observed');
    await desk.getByLabel(/I independently reviewed/).check();await desk.getByRole('button',{name:'Record new immutable review'}).click();await expect(desk).toContainText('No external tender observed by reviewer');
    const final=(await call('GET',journal,undefined,f.managerSession)).wire;expect(final.reviews).toHaveLength(2);expect(final.reviews[0]).toMatchObject({previousId:first.id,snapshot:{refundCategories:{itemsCents:80,taxCents:5,tipCents:15},expectedCents:5317,varianceCents:-17}});expect(final.reviews[1]).toEqual(first);
    expect((await call('PUT',journal+'/'+first.id,firstInput,f.managerSession)).wire).toEqual(first);
    expect((await call('GET',d+'/close',undefined,f.managerSession)).wire).toMatchObject({appliedCashCents:617,refundedCashCents:100,expectedCents:5317,varianceCents:-17});
    const handoff=station+'/history/'+drawer+'/drawer-handoff',before=await call('GET',handoff,undefined,f.managerSession);
    expect(before.status).toBe(200);expect(before.wire).toMatchObject({canReceive:true,receipt:null,snapshot:{countedCents:5300,expectedCents:5317,varianceCents:-17}});
    const input={basis:before.wire.basis,receivedCents:5290,reference:'BAG-001',note:'Ten cents fewer witnessed than the cashier count',witnessed:true};
    expect((await call('PUT',handoff+'/'+randomUUID(),input)).status).toBe(403);
    expect((await call('GET',handoff,undefined,f.foreignSession,f.foreignTenant)).status).toBe(404);
    expect((await call('PUT',handoff+'/'+randomUUID(),{...input,basis:'0'.repeat(64)},f.managerSession)).status).toBe(409);
    expect((await call('PUT',handoff+'/'+randomUUID(),{...input,note:''},f.managerSession)).status).toBe(409);
    await page.getByText('Sealed drawer custody handoff',{exact:true}).click();const custody=page.getByRole('region',{name:'Sealed drawer custody handoff'});
    await custody.getByRole('button',{name:'Review counted drawer'}).click();await expect(custody).toContainText('cashier counted $53.00');
    await custody.getByLabel('Actual cash physically received ($)').fill('52.90');
    await custody.getByLabel('Sealed bag / internal reference').fill(input.reference);
    await custody.getByLabel('Custody note (required for a difference)').fill(input.note);
    await custody.getByLabel(/I independently verified the actual remaining cash/).check();
    let lostReceipt:unknown;
    await page.route('**/drawer-handoff/*',async route=>{
      const response=await route.fetch({url:f.url+new URL(route.request().url()).pathname.replace(/^\/api\//,'/v1/'),maxRedirects:0});
      expect(response.status()).toBe(201);lostReceipt=await response.json();await route.abort();
    },{times:1});
    await custody.getByRole('button',{name:'Record independent drawer custody'}).click();
    await expect(custody.getByRole('button',{name:'Retry original drawer custody receipt'})).toBeVisible();
    const recovered=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/drawer-handoff/'));
    await custody.getByRole('button',{name:'Retry original drawer custody receipt'}).click();const recoveredResponse=await recovered;
    expect(recoveredResponse.status()).toBe(200);expect(await recoveredResponse.json()).toEqual(lostReceipt);
    await expect(custody).toContainText('Handoff difference recorded');await expect(custody).toContainText('Physically received $52.90; custody difference -$0.10');
    const savedHandoff=(await call('GET',handoff,undefined,f.managerSession)).wire.receipt;
    expect(savedHandoff).toMatchObject({receivedCents:5290,differenceCents:-10,evidence:{countedCents:5300,varianceCents:-17},reference:input.reference});
    expect((await call('PUT',handoff+'/'+randomUUID(),input,f.managerSession)).status).toBe(409);
    expect((await call('GET',d+'/close',undefined,f.managerSession)).wire).toMatchObject({appliedCashCents:617,refundedCashCents:100,expectedCents:5317,countedCents:5300,varianceCents:-17});
    const investigations=handoff+'/followups',initialInvestigation=await call('GET',investigations,undefined,f.managerSession);
    expect(initialInvestigation.status).toBe(200);expect(initialInvestigation.wire).toMatchObject({handoffId:savedHandoff.id,reviews:[],canReview:true});
    const investigation={handoffId:savedHandoff.id,basis:initialInvestigation.wire.basis,previousId:null,outcome:'investigation-open',
      reference:'INC-001',note:'Review sealed bag count with cashier',reviewed:true};
    expect((await call('PUT',investigations+'/'+randomUUID(),investigation)).status).toBe(403);
    const investigationDesk=custody.getByRole('region',{name:'Custody discrepancy investigation'});
    await investigationDesk.getByRole('button',{name:'Review custody investigation'}).click();
    await investigationDesk.getByLabel('Internal evidence or incident reference').fill(investigation.reference);
    await investigationDesk.getByLabel('Investigation note or next action').fill(investigation.note);
    await investigationDesk.getByLabel(/I reviewed this exact custody receipt/).check();
    await investigationDesk.getByRole('button',{name:'Record custody investigation entry'}).click();
    await expect(investigationDesk).toContainText('Immutable custody investigation entry saved');
    const firstReview=(await call('GET',investigations,undefined,f.managerSession)).wire.reviews[0];
    expect(firstReview).toMatchObject({outcome:'investigation-open',differenceCents:-10,handoffId:savedHandoff.id});
    expect((await call('PUT',investigations+'/'+randomUUID(),{...investigation,note:'Stale review attempt'},f.managerSession)).status).toBe(409);
    await investigationDesk.getByLabel('Investigation disposition').selectOption('explanation-documented');
    await investigationDesk.getByLabel('Internal evidence or incident reference').fill('INC-002');
    await investigationDesk.getByLabel('Investigation note or next action').fill('Separate witness documented discrepancy; no cash adjustment');
    await investigationDesk.getByLabel(/I reviewed this exact custody receipt/).check();
    await investigationDesk.getByRole('button',{name:'Record custody investigation entry'}).click();
    await expect(investigationDesk).toContainText('Current disposition: Explanation documented');
    const finalInvestigation=(await call('GET',investigations,undefined,f.managerSession)).wire;
    expect(finalInvestigation.reviews).toHaveLength(2);expect(finalInvestigation.reviews[0]).toMatchObject({previousId:firstReview.id,outcome:'explanation-documented',differenceCents:-10});
    expect(finalInvestigation.reviews[1]).toEqual(firstReview);
    expect((await call('PUT',investigations+'/'+firstReview.id,investigation,f.managerSession)).wire).toEqual(firstReview);
    expect((await call('GET',handoff,undefined,f.managerSession)).wire.receipt).toEqual(savedHandoff);
    // Two independent physical custody acknowledgments, one native transaction.
    const cohort=[randomUUID(),randomUUID()].sort();
    for(const id of cohort){
      expect((await call('PUT',station+'/drawers/'+id,{floatCents:1000})).status).toBe(201);
      expect((await call('PUT',root+'/drawers/'+id+'/close',{countedCents:1000})).status).toBe(200);
    }
    const originalCohort=await Promise.all(cohort.map(id=>call('GET',station+'/history/'+id+'/drawer-handoff',undefined,f.managerSession)));
    expect(originalCohort.every(r=>r.status===200&&r.wire.canReceive)).toBe(true);
    const batchPath=station+'/history/drawer-handoff-batches/'+randomUUID();
    const batchInput={entries:cohort.map((drawerId,index)=>({drawerId,basis:originalCohort[index].wire.basis,receivedCents:1000-index*10,reference:'GROUP-00'+index,note:index?'Ten cent witnessed difference':'',witnessed:true}))};
    expect((await call('PUT',batchPath,batchInput)).status).toBe(403);
    expect((await call('PUT',batchPath,batchInput,f.foreignSession,f.foreignTenant)).status).toBe(404);
    expect((await call('PUT',batchPath,{entries:[batchInput.entries[0],{...batchInput.entries[1],basis:'0'.repeat(64)}]},f.managerSession)).status).toBe(409);
    expect((await call('GET',station+'/history/'+cohort[0]+'/drawer-handoff',undefined,f.managerSession)).wire.receipt).toBeNull();
    await page.getByText('Station daily cash close',{exact:true}).click();
    const stationDay=page.getByRole('region',{name:'Station daily cash close'});
    await stationDay.getByLabel('Close date (UTC)').fill(day);
    await stationDay.getByRole('button',{name:'Compare sealed drawers'}).click();
    await stationDay.getByText('Receive multiple sealed drawers',{exact:true}).click();
    const batchDesk=stationDay.getByRole('region',{name:'Receive multiple sealed drawers'});
    for(const id of cohort)await batchDesk.getByLabel(new RegExp('Drawer '+id.slice(-8)+' closed')).check();
    await batchDesk.getByRole('button',{name:'Review selected sealed drawers'}).click();
    for(const [index,id] of cohort.entries()){
      const suffix=id.slice(-8);
      await batchDesk.getByLabel('Actual received for '+suffix+' ($)',{exact:true}).fill(index?'9.90':'10.00');
      await batchDesk.getByLabel('Bag reference for '+suffix).fill(batchInput.entries[index].reference);
      await batchDesk.getByLabel('Difference note for '+suffix).fill(batchInput.entries[index].note);
      await batchDesk.getByLabel('Personally verified physical custody of drawer '+suffix).check();
    }
    let originalBatch:unknown;
    await page.route('**/drawer-handoff-batches/*',async route=>{
      const out=await route.fetch({url:f.url+new URL(route.request().url()).pathname.replace(/^\/api\//,'/v1/'),maxRedirects:0});
      expect(out.status()).toBe(201);originalBatch=await out.json();await route.abort();
    },{times:1});
    await batchDesk.getByRole('button',{name:'Record verified drawer custody batch'}).click();
    await expect(batchDesk.getByRole('button',{name:'Retry original drawer custody batch'})).toBeVisible();
    const batchReplay=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/drawer-handoff-batches/'));
    await batchDesk.getByRole('button',{name:'Retry original drawer custody batch'}).click();
    const batchRecovered=await batchReplay;expect(batchRecovered.status()).toBe(200);expect(await batchRecovered.json()).toEqual(originalBatch);
    await expect(batchDesk).toContainText('Verified custody records saved together');
    const independentlySaved=await Promise.all(cohort.map(id=>call('GET',station+'/history/'+id+'/drawer-handoff',undefined,f.managerSession)));
    expect(independentlySaved.map(r=>r.wire.receipt.differenceCents)).toEqual([0,-10]);
    expect((await call('PUT',batchPath,batchInput,f.managerSession)).status).toBe(409);
    for(const id of cohort)expect((await call('GET',root+'/drawers/'+id+'/close',undefined,f.managerSession)).wire).toMatchObject({countedCents:1000,varianceCents:0});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  }finally{if(server.exitCode===null){const done=once(server,'exit');server.kill('SIGTERM');await done;}}
});
