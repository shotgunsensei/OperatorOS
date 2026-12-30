import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),origin='https://food-picked-staff.invalid';
test('cashier works preparing, ready and refund-blocked pickup queue with exact native dispositions',async({page,context,request})=>{
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
  import React from 'react';import {createRoot} from 'react-dom/client';import Pickup from './src/components/industry/FoodTruckPickupDisplayPilot';
  import {setActiveTenantId} from '@/lib/auth';const {tenant,station}=document.documentElement.dataset;setActiveTenantId(tenant);
  createRoot(document.getElementById('root')).render(<Pickup tenant={tenant} station={station}/>);
 `},bundle:true,write:false,outfile:'food-staff-pickup.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')}});
 const server=spawn(process.execPath,['--import','tsx','test/fixtures/serve-food-register-browser.ts','--pickup-disposition'],{cwd:resolve(web,'../api'),env:process.env,stdio:['ignore','pipe','pipe']});
 try{
  const f=await new Promise<{url:string;tenant:string;station:string;menu:string;cashierId:string;session:string;managerSession:string;foreignSession:string;foreignTenant:string;cookieName:string;completedReleaseSteps:number}>((ready,reject)=>{
   let errors='';server.stderr?.on('data',d=>errors+=String(d));server.once('error',reject);server.once('exit',code=>reject(Error('Fixture exited '+code+': '+errors.slice(-1500))));
   createInterface({input:server.stdout!}).on('line',l=>{if(l.startsWith('register-fixture-ready '))ready(JSON.parse(l.slice('register-fixture-ready '.length)));});
  });
  expect(new URL(f.url).hostname).toBe('127.0.0.1');expect(f.completedReleaseSteps).toBeGreaterThanOrEqual(138);
  const root='/v1/modules/food-truck-ops/register',station=root+'/stations/'+f.station,desk=station+'/pickup-display',queuePath=desk+'/staff-queue';
  const call=async(method:string,path:string,data?:object,session=f.session,tenant=f.tenant)=>{const r=await request.fetch(f.url+path,{method,data,headers:{cookie:f.cookieName+'='+session,'x-tenant-id':tenant}});return {status:r.status(),wire:await r.json(),cache:r.headers()['cache-control']};};
  const drawer=randomUUID();expect((await call('PUT',station+'/drawers/'+drawer,{floatCents:1000})).status).toBe(201);
  async function pickup(ready:boolean,admitCode=true){const order=randomUUID(),path=root+'/drawers/'+drawer+'/orders/'+order,lane=station+'/kitchen/cold/tickets/'+drawer+'/'+order+'/action';
   expect((await call('PUT',path,{expectedMenuId:f.menu,channel:'pickup',note:'Private customer details not for staff board',tipCents:0,lines:[{itemId:'tea',variantId:'regular',quantity:1,modifierIds:[]}]})).status).toBe(201);
   const paid=await call('POST',path+'/cash',{operationId:randomUUID(),expectedVersion:1,receivedCents:216});expect(paid.status).toBe(200);
   const admit=admitCode?await call('PUT',desk+'/receipts/'+paid.wire.receiptId,{}):null;if(admit)expect(admit.status).toBe(201);
   if(ready)expect((await call('PUT',lane,{action:'ready',revision:0,commandId:randomUUID()},f.managerSession)).status).toBe(200);
   return {code:admit?(admit.wire.code as string):'',lane,receiptId:paid.wire.receiptId as string,order,path};}
  const preparing=await pickup(false),ready=await pickup(true),refunded=await pickup(true);
  expect((await call('PUT',root+'/drawers/'+drawer+'/receipts/'+refunded.receiptId+'/cash-refunds/'+randomUUID(),{amountCents:100,reason:'Synthetic return'},f.managerSession)).status).toBe(201);
  const first=await call('GET',queuePath);expect(first.status).toBe(200);expect(first.cache).toBe('no-store');
  expect(first.wire).toMatchObject({entries:expect.arrayContaining([{code:preparing.code,state:'preparing',waitingMinutes:0,canCollect:false,canDismiss:true},
   {code:ready.code,state:'ready',waitingMinutes:0,canCollect:true,canDismiss:true},{code:refunded.code,state:'refunded',waitingMinutes:0,canCollect:false,canDismiss:true}]),truncated:false});
  expect(JSON.stringify(first.wire)).not.toContain(preparing.receiptId);expect(JSON.stringify(first.wire)).not.toContain('Private customer');
  expect((await call('GET',desk+'/board')).wire).toEqual({ready:[ready.code]});expect((await call('GET',queuePath,undefined,f.managerSession)).status).toBe(200);
  expect((await call('GET',queuePath,undefined,f.foreignSession,f.foreignTenant)).status).toBe(404);
  await context.addCookies([{name:f.cookieName,value:f.session,url:origin,httpOnly:true,secure:true,sameSite:'Lax'}]);await page.setViewportSize({width:390,height:844});
  const terminalWrites:string[]=[];
  await page.route('**/*',async route=>{const u=new URL(route.request().url());if(u.origin!==origin)return route.abort();
   if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html data-tenant="${f.tenant}" data-station="${f.station}"><meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>`});
   if(!u.pathname.startsWith('/api/modules/food-truck-ops/'))return route.abort();if(route.request().method()==='PUT'&&/\/entries\/[^/]+$/.test(u.pathname))terminalWrites.push(u.pathname);
   return route.fulfill({response:await route.fetch({url:f.url+u.pathname.replace(/^\/api\//,'/v1/')+u.search,maxRedirects:0})});});
  await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});await page.getByText('Staff pickup queue',{exact:true}).click();
  const queue=page.getByRole('region',{name:'Staff pickup queue'}),form=page.getByRole('form',{name:'Remove pickup code'});
  await queue.getByRole('button',{name:'Load staff queue'}).click();await expect(queue.getByRole('group',{name:'Preparing',exact:true})).toContainText(preparing.code);
  await expect(queue.getByRole('group',{name:'Needs attention',exact:true})).toContainText('Refund recorded - do not hand off');
  // Explicit watch uses real native reads and updates on a different manager's kitchen action.
  await queue.getByRole('button',{name:'Watch live pickup queue'}).click();
  await expect(queue.getByRole('button',{name:'Pause live pickup watch'})).toBeVisible();
  await expect(queue.getByRole('group',{name:'Preparing',exact:true})).toContainText(preparing.code);
  expect((await call('PUT',preparing.lane,{action:'ready',revision:0,commandId:randomUUID()},f.managerSession)).status).toBe(200);
  await expect(queue.getByRole('group',{name:'Ready',exact:true})).toContainText(preparing.code,{timeout:15000});
  expect((await call('PUT',preparing.lane,{action:'recall',revision:1,commandId:randomUUID()},f.managerSession)).status).toBe(200);
  await expect(queue.getByRole('group',{name:'Preparing',exact:true})).toContainText(preparing.code,{timeout:15000});
  await queue.getByRole('button',{name:'Select '+ready.code+' for handoff'}).click();await expect(form.getByRole('textbox',{name:'Pickup code',exact:true})).toHaveValue(ready.code);expect(terminalWrites).toHaveLength(0);
  await expect(queue.getByRole('button',{name:'Watch live pickup queue'})).toBeVisible();
  // Fresh native fence refuses a selected ready code that was recalled after queue read.
  expect((await call('PUT',ready.lane,{action:'recall',revision:1,commandId:randomUUID()},f.managerSession)).status).toBe(200);
  await form.getByRole('button',{name:'Record disposition'}).click();await expect(page.getByRole('alert')).toContainText('not eligible');expect(terminalWrites).toHaveLength(0);
  expect((await call('PUT',ready.lane,{action:'ready',revision:2,commandId:randomUUID()},f.managerSession)).status).toBe(200);
  await queue.getByRole('button',{name:/Load staff queue|Refresh staff queue/}).click();await queue.getByRole('button',{name:'Select '+ready.code+' for handoff'}).click();
  await form.getByRole('button',{name:'Record disposition'}).click();await expect(page.getByText(/Original disposition verified/)).toBeVisible();
  await expect(queue.getByRole('group',{name:'Completed',exact:true})).toContainText(ready.code);expect(terminalWrites).toHaveLength(1);
  await queue.getByRole('button',{name:'Review removal for '+refunded.code}).click();await expect(queue.getByRole('region',{name:'Review pickup removal'})).toContainText('Refund recorded - do not hand off');
  await expect(queue.getByLabel('Observed removal reason')).toHaveValue('staff_verified_no_handoff');await expect(queue.getByLabel('Observed removal reason').locator('option')).toHaveCount(1);
  await expect(queue.getByRole('button',{name:'Record removal without handoff'})).toBeDisabled();await queue.getByLabel('I verified this order was not handed to the customer.').check();
  const exceptionReceipt=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/reviewed-removal/'));
  await queue.getByRole('button',{name:'Record removal without handoff'}).click();const exceptionResponse=await exceptionReceipt;expect(exceptionResponse.status()).toBe(201);
  expect(await exceptionResponse.json()).toMatchObject({code:refunded.code,action:'dismissed',input:{expectedActorId:f.cashierId,expectedState:'refunded',reason:'staff_verified_no_handoff',confirmedNotHandedOff:true}});
  await expect(queue.getByRole('group',{name:'Completed',exact:true})).toContainText(refunded.code);expect(terminalWrites).toHaveLength(1);
  const final=(await call('GET',queuePath)).wire;expect(final.entries).toEqual(expect.arrayContaining([expect.objectContaining({code:ready.code,state:'collected',canCollect:false,canDismiss:false}),expect.objectContaining({code:refunded.code,state:'dismissed',canCollect:false,canDismiss:false})]));
  expect((await call('GET',desk+'/board')).wire).toEqual({ready:[]});expect((await call('GET',ready.path)).wire).toMatchObject({remainingCents:0,quote:{totalCents:216}});
  const readyA=await pickup(true),readyB=await pickup(true),remove=await pickup(true);
  expect((await call('PUT',root+'/drawers/'+drawer+'/receipts/'+remove.receiptId+'/cash-refunds/'+randomUUID(),{amountCents:100,reason:'Synthetic cancelled pickup'},f.managerSession)).status).toBe(201);
  const batchPath=desk+'/disposition-batches/'+randomUUID();
  const invalid={expectedActorId:f.cashierId,entries:[{code:readyA.code,action:'collected',commandId:randomUUID(),physicallyChecked:true},
    {code:preparing.code,action:'collected',commandId:randomUUID(),physicallyChecked:true}]};
  expect((await call('PUT',batchPath,invalid)).status).toBe(409);
  expect((await call('GET',desk+'/entries/'+readyA.code)).wire).toEqual({state:'ready'});
  expect((await call('PUT',batchPath,invalid,f.foreignSession,f.foreignTenant)).status).toBe(404);
  await queue.getByRole('button',{name:/Load staff queue|Refresh staff queue/}).click();
  await queue.getByText('Batch pickup dispositions',{exact:true}).click();
  const batch=queue.getByRole('region',{name:'Batch pickup dispositions'});
  await batch.getByLabel('Select '+readyA.code+' for batch handoff').check();
  await batch.getByLabel('Select '+readyB.code+' for batch handoff').check();
  await batch.getByLabel('Select '+remove.code+' for batch removal').check();
  await batch.getByRole('button',{name:'Review selected pickup dispositions'}).click();
  for(const code of [readyA.code,readyB.code])await batch.getByLabel(code+': Physically verified customer code and completed handoff').check();
  await batch.getByLabel(remove.code+': Verified removal without handoff').check();
  await expect(form.getByRole('button',{name:'Record disposition'})).toBeDisabled();
  let lost:unknown;
  await page.route('**/disposition-batches/*',async route=>{
    const r=await route.fetch({url:f.url+new URL(route.request().url()).pathname.replace(/^\/api\//,'/v1/'),maxRedirects:0});
    expect(r.status()).toBe(201);lost=await r.json();await route.abort();},{times:1});
  await batch.getByRole('button',{name:'Record verified pickup disposition batch'}).click();
  await expect(batch.getByRole('button',{name:'Retry original pickup disposition batch'})).toBeVisible();
  const replay=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/disposition-batches/'));
  await batch.getByRole('button',{name:'Retry original pickup disposition batch'}).click();const replayed=await replay;
  expect(replayed.status()).toBe(200);expect(await replayed.json()).toEqual(lost);
  await expect(batch).toContainText('Original batch verified: 3 pickup dispositions.');
  const dispositions=(await call('GET',queuePath)).wire.entries;
  expect(dispositions).toEqual(expect.arrayContaining([expect.objectContaining({code:readyA.code,state:'collected'}),expect.objectContaining({code:readyB.code,state:'collected'}),expect.objectContaining({code:remove.code,state:'dismissed'})]));
  expect((await call('GET',readyA.path)).wire).toMatchObject({remainingCents:0,quote:{totalCents:216}});
  await queue.getByRole('button',{name:/Load staff queue|Refresh staff queue/}).click();await queue.getByRole('button',{name:'Review removal for '+preparing.code}).click();
  await queue.getByLabel('Observed removal reason').selectOption('customer_declined');await queue.getByLabel('I verified this order was not handed to the customer.').check();
  let originalRemoval:unknown,reviewWrites=0;await page.route('**/reviewed-removal/*',async route=>{const req=route.request(),u=new URL(req.url()),r=await route.fetch({url:f.url+u.pathname.replace(/^\/api\//,'/v1/')+u.search,maxRedirects:0});if(req.method()==='PUT'){reviewWrites++;expect(r.status()).toBe(201);originalRemoval=await r.json();return route.abort();}expect(r.status()).toBe(200);expect((await r.json()).receipt).toEqual(originalRemoval);return route.fulfill({response:r});});
  await queue.getByRole('button',{name:'Record removal without handoff'}).click();await expect(queue.getByRole('button',{name:'Check original reviewed pickup removal'})).toBeVisible();await expect(queue.getByText('Removal unconfirmed. Check the original saved reference before another disposition.')).toBeVisible();expect(reviewWrites).toBe(1);
  await page.reload();await page.addScriptTag({content:bundle.outputFiles[0].text});await expect(queue.getByRole('button',{name:'Check original reviewed pickup removal'})).toBeVisible();await expect(form.getByRole('button',{name:'Record disposition'})).toBeDisabled();await queue.getByRole('button',{name:'Check original reviewed pickup removal'}).click();await expect(queue.getByText('Original pickup removal verified. No refund or payment change.')).toBeVisible();expect(reviewWrites).toBe(1);await expect(queue.getByRole('group',{name:'Completed',exact:true})).toContainText(preparing.code);
  // A paid pickup whose original cashier forgot code admission is privately recoverable.
  const omitted=await pickup(false,false);const missing=desk+'/unadmitted-paid';
  const missingRead=await call('GET',missing);expect(missingRead.status).toBe(200);
  expect(missingRead.wire.entries).toEqual([expect.objectContaining({receiptId:omitted.receiptId,orderId:omitted.order,ready:false})]);
  const closePath=root+'/drawers/'+drawer+'/close',beforeAdmission=await call('GET',closePath+'/review');
  expect(beforeAdmission.status).toBe(200);expect(beforeAdmission.wire).toMatchObject({ready:true,unadmittedPickupCount:1});

  expect((await call('GET',missing,undefined,f.foreignSession,f.foreignTenant)).status).toBe(404);
  await page.getByText('Find paid pickups missing a code',{exact:true}).click();
  const recovery=page.getByRole('region',{name:'Find paid pickups missing a code'});
  await recovery.getByRole('button',{name:'Find eligible paid pickups'}).click();
  await recovery.getByRole('button',{name:'Review pickup '+omitted.order.slice(-6).toUpperCase()}).click();
  await recovery.getByRole('button',{name:'Add exact paid pickup'}).click();
  await expect(recovery.getByText('Original current pickup code verified. Do not take cash again.')).toBeVisible();
  const originalCode=await recovery.getByText(/^Customer pickup code /).innerText();
  await recovery.getByRole('button',{name:'Check original paid pickup code'}).click();
  await expect(recovery.getByText(originalCode,{exact:true})).toBeVisible();
  expect((await call('GET',missing)).wire.entries).toEqual([]);
  const afterAdmission=await call('GET',closePath+'/review');expect(afterAdmission.status).toBe(200);
  expect(afterAdmission.wire.ready).toBe(false);expect(afterAdmission.wire.unadmittedPickupCount).toBeUndefined();expect(afterAdmission.wire.pendingPickupCodes).toHaveLength(1);
  expect(afterAdmission.wire.basis).not.toBe(beforeAdmission.wire.basis);
  expect((await call('PUT',closePath,{countedCents:1000,reviewBasis:beforeAdmission.wire.basis})).status).toBe(409);

  expect((await call('GET',desk+'/board')).wire).toEqual({ready:[]});
  expect((await call('GET',omitted.path)).wire).toMatchObject({remainingCents:0,quote:{totalCents:216}});
  await recovery.getByRole('button',{name:'Done with original code'}).click();
  await context.setOffline(true);await expect(queue.getByText('Queue paused. Refresh when online.',{exact:true})).toBeVisible();await expect(queue.getByText(preparing.code,{exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
 }finally{if(server.exitCode===null){const done=once(server,'exit');server.kill('SIGTERM');await done;}}
});
