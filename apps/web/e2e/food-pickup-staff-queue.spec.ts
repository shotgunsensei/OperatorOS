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
  async function pickup(ready:boolean){const order=randomUUID(),path=root+'/drawers/'+drawer+'/orders/'+order,lane=station+'/kitchen/cold/tickets/'+drawer+'/'+order+'/action';
   expect((await call('PUT',path,{expectedMenuId:f.menu,channel:'pickup',note:'Private customer details not for staff board',tipCents:0,lines:[{itemId:'tea',variantId:'regular',quantity:1,modifierIds:[]}]})).status).toBe(201);
   const paid=await call('POST',path+'/cash',{operationId:randomUUID(),expectedVersion:1,receivedCents:216});expect(paid.status).toBe(200);
   const admit=await call('PUT',desk+'/receipts/'+paid.wire.receiptId,{});expect(admit.status).toBe(201);
   if(ready)expect((await call('PUT',lane,{action:'ready',revision:0,commandId:randomUUID()},f.managerSession)).status).toBe(200);
   return {code:admit.wire.code as string,lane,receiptId:paid.wire.receiptId as string,order,path};}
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
  await queue.getByRole('button',{name:'Select '+ready.code+' for handoff'}).click();await expect(form.getByLabel('Pickup code')).toHaveValue(ready.code);expect(terminalWrites).toHaveLength(0);
  // Fresh native fence refuses a selected ready code that was recalled after queue read.
  expect((await call('PUT',ready.lane,{action:'recall',revision:1,commandId:randomUUID()},f.managerSession)).status).toBe(200);
  await form.getByRole('button',{name:'Record disposition'}).click();await expect(page.getByRole('alert')).toContainText('not eligible');expect(terminalWrites).toHaveLength(0);
  expect((await call('PUT',ready.lane,{action:'ready',revision:2,commandId:randomUUID()},f.managerSession)).status).toBe(200);
  await queue.getByRole('button',{name:/Load staff queue|Refresh staff queue/}).click();await queue.getByRole('button',{name:'Select '+ready.code+' for handoff'}).click();
  await form.getByRole('button',{name:'Record disposition'}).click();await expect(page.getByText(/Original disposition verified/)).toBeVisible();
  await expect(queue.getByRole('group',{name:'Completed',exact:true})).toContainText(ready.code);expect(terminalWrites).toHaveLength(1);
  await queue.getByRole('button',{name:'Select '+refunded.code+' for removal'}).click();await expect(form.getByLabel('Pickup code')).toHaveValue(refunded.code);await expect(form.getByLabel('Disposition')).toHaveValue('dismissed');expect(terminalWrites).toHaveLength(1);
  await form.getByRole('button',{name:'Record disposition'}).click();await expect(queue.getByRole('group',{name:'Completed',exact:true})).toContainText(refunded.code);expect(terminalWrites).toHaveLength(2);
  const final=(await call('GET',queuePath)).wire;expect(final.entries).toEqual(expect.arrayContaining([expect.objectContaining({code:ready.code,state:'collected',canCollect:false,canDismiss:false}),expect.objectContaining({code:refunded.code,state:'dismissed',canCollect:false,canDismiss:false})]));
  expect((await call('GET',desk+'/board')).wire).toEqual({ready:[]});expect((await call('GET',ready.path)).wire).toMatchObject({remainingCents:0,quote:{totalCents:216}});
  await context.setOffline(true);await expect(queue.getByRole('status')).toContainText('Queue paused');await expect(queue.getByText(preparing.code,{exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
 }finally{if(server.exitCode===null){const done=once(server,'exit');server.kill('SIGTERM');await done;}}
});
