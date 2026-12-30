import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),origin='https://food-cap-adjustment.invalid';
test('manager replenishes exact sold-out native allowance and removes unused units without releasing paid sales',async({page,context,request})=>{
 test.setTimeout(180_000);
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
   import React from 'react';import {createRoot} from 'react-dom/client';import Cap from './src/components/industry/FoodTruckNativePosCap';
   import {setActiveTenantId} from '@/lib/auth';const {tenant,station,stop,menu,start,end}=document.documentElement.dataset;setActiveTenantId(tenant);
   createRoot(document.getElementById('root')).render(<Cap tenant={tenant} station={station} stop={stop} revision={1} menuId={menu} windowStart={start} windowEnd={end}/>);
 `},bundle:true,write:false,outfile:'food-cap-adjustment.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')}});
 const server=spawn(process.execPath,['--import','tsx','test/fixtures/serve-food-register-browser.ts','--pickup-disposition'],{cwd:resolve(web,'../api'),
  env:{...process.env,OPERATOROS_FOOD_NATIVE_POS_STOCK_LIMITS_ENABLED:'1'},stdio:['ignore','pipe','pipe']});
 try{
  const f=await new Promise<{url:string;tenant:string;station:string;menu:string;session:string;managerSession:string;foreignSession:string;foreignTenant:string;cookieName:string;completedReleaseSteps:number}>((ready,reject)=>{
   let errors='';server.stderr?.on('data',d=>errors+=String(d));server.once('error',reject);server.once('exit',code=>reject(Error('Fixture exited '+code+': '+errors.slice(-1500))));
   createInterface({input:server.stdout!}).on('line',l=>{if(l.startsWith('register-fixture-ready '))ready(JSON.parse(l.slice('register-fixture-ready '.length)));});
  });
  expect(new URL(f.url).hostname).toBe('127.0.0.1');expect(f.completedReleaseSteps).toBeGreaterThanOrEqual(138);
  const base='/v1/modules/food-truck-ops',root=base+'/register',station=root+'/stations/'+f.station;
  const call=async(method:string,path:string,data?:object,session=f.session,tenant=f.tenant)=>{const r=await request.fetch(f.url+path,{method,data,headers:{cookie:f.cookieName+'='+session,'x-tenant-id':tenant}});return {status:r.status(),wire:await r.json()};};
  const start=new Date(Math.ceil((Date.now()+10_000)/60_000)*60_000),end=new Date(start.getTime()+15*60_000),zone=start.getUTCDate()===end.getUTCDate()?'UTC':'Etc/GMT+8';
  const clock=(d:Date)=>Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(d).map(x=>[x.type,x.value]));
  const a=clock(start),b=clock(end),date=a.year+'-'+a.month+'-'+a.day,from=a.hour+':'+a.minute,to=b.hour+':'+b.minute;
  const stop=await call('POST',base+'/industry-operations',{kind:'service_event',title:'Stock reconciliation stop',data:{date,startTime:from,location:'Synthetic stop',lead:'Fixture staff',brief:'',ordersServed:null,closeout:''}},f.managerSession);
  expect(stop.status,JSON.stringify(stop.wire)).toBe(201);const stopId=stop.wire.id,plan=root+'/stops/'+stopId+'/stations/'+f.station+'/pickup-plan';
  expect((await call('PUT',plan+'/'+randomUUID(),{stopVersion:1,date,timezone:zone,baseRevision:0,paused:false,reviewed:true,slots:[{start:from,end:to,limit:10}]},f.managerSession)).status).toBe(201);
  const checked=await call('GET',plan+'/menu-review',undefined,f.managerSession);expect(checked.wire).toMatchObject({status:'candidate',planRevision:1,menu:{id:f.menu}});
  expect((await call('PUT',plan+'/menu-review/'+randomUUID(),{planRevision:1,menuId:f.menu,reviewed:true},f.managerSession)).status).toBe(201);
  await expect.poll(async()=>(await call('GET',station+'/reviewed-stop')).wire.stop?.stopId,{timeout:90_000,intervals:[1000]}).toBe(stopId);
  const drawer=randomUUID(),order=root+'/drawers/'+drawer+'/orders/',capPath=plan+'/native-stock-limits/';
  expect((await call('PUT',station+'/drawers/'+drawer,{floatCents:1000})).status).toBe(201);
  const common={menuId:f.menu,planRevision:1,windowStart:start.toISOString(),windowEnd:end.toISOString(),confirmNativeEnforcement:true};
  const invalidBatch={...common,items:[{itemId:'taco',quantity:2},{itemId:'zz-missing',quantity:1}]};
  expect((await call('PUT',capPath+'batch/'+randomUUID(),invalidBatch,f.managerSession)).status).toBe(409);
  expect((await call('GET',capPath.slice(0,-1),undefined,f.managerSession)).wire.caps).toHaveLength(0);
  expect((await call('PUT',capPath+'batch/'+randomUUID(),{...common,items:[{itemId:'taco',quantity:2},{itemId:'tea',quantity:1}]})).status).toBe(403);
  let lostBatch=true;const batchResponses:{path:string;input:object;status:number;wire:any}[]=[];
  await context.addCookies([{name:f.cookieName,value:f.managerSession,url:origin,httpOnly:true,secure:true,sameSite:'Lax'}]);await page.setViewportSize({width:390,height:844});
  await page.route('**/*',async route=>{const u=new URL(route.request().url());if(u.origin!==origin)return route.abort();
   if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html data-tenant="${f.tenant}" data-station="${f.station}" data-stop="${stopId}" data-menu="${f.menu}" data-start="${start.toISOString()}" data-end="${end.toISOString()}"><meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>`});
   if(!u.pathname.startsWith('/api/modules/food-truck-ops/'))return route.abort();
   const response=await route.fetch({url:f.url+u.pathname.replace(/^\/api\//,'/v1/')+u.search,maxRedirects:0});
   if(route.request().method()==='PUT'&&u.pathname.includes('/native-stock-limits/batch/')){
    batchResponses.push({path:u.pathname.replace(/^\/api\//,'/v1/'),input:route.request().postDataJSON(),status:response.status(),wire:await response.json()});
    if(lostBatch){lostBatch=false;return route.abort();}
   }
   return route.fulfill({response});});
  await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByRole('button',{name:'Review native limits'}).click();
  const batch=page.getByRole('region',{name:'Batch native stock allowances'});
  await batch.getByLabel('Initial units for Synthetic tea').fill('1');await batch.getByLabel('Initial units for Taco combo').fill('2');
  await batch.getByLabel(/I personally verified all entered/).check();
  await batch.getByRole('button',{name:'Enable selected native limits'}).click();
  await expect(batch.getByRole('button',{name:'Retry original native batch'})).toBeEnabled();expect(batchResponses[0].status).toBe(201);
  await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});await page.getByRole('button',{name:'Review native limits'}).click();
  await batch.getByRole('button',{name:'Retry original native batch'}).click();await expect(batch).toContainText('Selected native allowances enabled together');
  expect(batchResponses[1].status).toBe(200);expect(batchResponses[1].wire).toEqual(batchResponses[0].wire);
  const caps=batchResponses[1].wire.caps,capId=caps.find((c:{itemId:string})=>c.itemId==='tea').id,tacoId=caps.find((c:{itemId:string})=>c.itemId==='taco').id,
    rec=capPath+capId+'/reconciliation',adjust=capPath+capId+'/adjustments/';
  expect((await call('GET',capPath.slice(0,-1),undefined,f.managerSession)).wire.caps).toHaveLength(2);

  const ticket={expectedMenuId:f.menu,channel:'walk-up',note:'',tipCents:0,stopMenu:{stopId,planRevision:1,windowStart:start.toISOString(),windowEnd:end.toISOString()},lines:[{itemId:'tea',variantId:'regular',quantity:1,modifierIds:[]}]};
  const sold=randomUUID();expect((await call('PUT',order+sold,ticket)).status).toBe(201);
  const paid=await call('POST',order+sold+'/cash',{operationId:randomUUID(),expectedVersion:1,receivedCents:216});expect(paid.wire.receiptId).toBeTruthy();
  expect((await call('PUT',order+randomUUID(),ticket)).wire.code).toBe('REGISTER_NATIVE_CAPACITY');
  const before=await call('GET',rec,undefined,f.managerSession);expect(before.status,JSON.stringify(before.wire)).toBe(200);expect(before.wire).toMatchObject({effective:1,used:1,remaining:0,adjustmentEnabled:true,events:[]});
  const addition={basis:before.wire.basis,direction:'add',units:2,reason:'Two newly stocked drinks',confirmed:true};
  expect((await call('PUT',adjust+randomUUID(),addition)).status).toBe(403);
  expect((await call('GET',rec,undefined,f.foreignSession,f.foreignTenant)).status).toBe(404);
  expect((await call('PUT',adjust+randomUUID(),{...addition,direction:'remove',units:1},f.managerSession)).wire.code).toBe('NATIVE_POS_CAP_ADJUSTMENT_LIMIT');
  const teaItem=page.getByRole('listitem').filter({hasText:'Synthetic tea'});await teaItem.getByText('Replenish or remove stock allowance',{exact:true}).click();
  const desk=teaItem.getByRole('region',{name:'Reconcile native stock allowance'});await desk.getByRole('button',{name:'Review current allowance'}).click();await expect(desk).toContainText('Available for new native tickets 0');
  await desk.getByLabel('Adjustment units').fill('2');await desk.getByLabel('Adjustment reason').fill(addition.reason);await desk.getByLabel(/I personally verified/).check();await desk.getByRole('button',{name:'Record native stock adjustment'}).click();
  await expect(desk).toContainText('Exact stock adjustment recorded');await expect(desk).toContainText('Available for new native tickets 2');
  const after=(await call('GET',rec,undefined,f.managerSession)).wire;expect(after).toMatchObject({effective:3,used:1,remaining:2});const event=after.events[0];
  expect((await call('PUT',adjust+event.id,addition,f.managerSession)).wire).toEqual(event);
  expect((await call('PUT',adjust+randomUUID(),addition,f.managerSession)).wire.code).toBe('NATIVE_POS_CAP_ADJUSTMENT_CHANGED');
  const held=randomUUID();expect((await call('PUT',order+held,ticket)).status).toBe(201);
  await desk.getByRole('button',{name:'Refresh exact allowance'}).click();await expect(desk).toContainText('Available for new native tickets 1');
  await desk.getByLabel('Adjustment entry method').selectOption('physical');
  await desk.getByRole('button',{name:'0 observed',exact:true}).click();
  await expect(desk).toContainText('Remove 1 unavailable uncommitted units. Revised available for new tickets 0.');
await desk.getByLabel('Adjustment reason').fill('One unused unit damaged');await desk.getByLabel(/I personally verified/).check();await desk.getByRole('button',{name:'Record native stock adjustment'}).click();await expect(desk).toContainText('Available for new native tickets 0');
  expect((await call('PUT',order+randomUUID(),ticket)).wire.code).toBe('REGISTER_NATIVE_CAPACITY');
  expect((await call('PUT',order+held+'/void',{expectedVersion:1,reason:'Canceled unserved order'})).status).toBe(201);
  const race=await Promise.all([call('PUT',order+randomUUID(),ticket),call('PUT',order+randomUUID(),ticket)]);expect(race.map(r=>r.status).sort()).toEqual([201,409]);
  const final=(await call('GET',rec,undefined,f.managerSession)).wire;expect(final).toMatchObject({effective:2,used:2,remaining:0,cap:{id:capId,quantity:1}});expect(final.events).toHaveLength(2);expect(final.events[0]).toEqual(event);
  expect((await call('GET',order+sold)).wire).toMatchObject({remainingCents:0,quote:{totalCents:216}});
  const tacoBefore=(await call('GET',capPath+tacoId+'/reconciliation',undefined,f.managerSession)).wire;
  const batchItems=[{capId,basis:final.basis,direction:'add',units:1},{capId:tacoId,basis:tacoBefore.basis,direction:'remove',units:1}].sort((a,b)=>a.capId.localeCompare(b.capId));
  const invalidAdjustment={confirmed:true,reason:'Synthetic observed stock change',items:batchItems.map((x,i)=>i===1?{...x,basis:'0'.repeat(64)}:x)};
  expect((await call('PUT',capPath+'adjustment-batch/'+randomUUID(),invalidAdjustment,f.managerSession)).status).toBe(409);
  expect((await call('GET',rec,undefined,f.managerSession)).wire.effective).toBe(2);
  expect((await call('GET',capPath+tacoId+'/reconciliation',undefined,f.managerSession)).wire.effective).toBe(2);
  await batch.getByRole('button',{name:'Adjust active allowances'}).click();
  await batch.getByLabel('Synthetic tea',{exact:true}).check();await batch.getByLabel('Taco combo',{exact:true}).check();
  await batch.getByRole('button',{name:'Review selected allowances'}).click();
  await batch.getByLabel('Adjustment units for Synthetic tea').fill('1');
  await batch.getByLabel('Adjustment for Taco combo').selectOption('remove');await batch.getByLabel('Adjustment units for Taco combo').fill('1');
  await batch.getByLabel('Batch adjustment reason').fill('Synthetic observed stock change');await batch.getByLabel(/I personally verified all entered/).check();
  await batch.getByRole('button',{name:'Record selected native adjustments'}).click();
  await expect(batch).toContainText('Selected native allowances adjusted together');
  expect((await call('GET',rec,undefined,f.managerSession)).wire).toMatchObject({effective:3,used:2,remaining:1});
  expect((await call('GET',capPath+tacoId+'/reconciliation',undefined,f.managerSession)).wire).toMatchObject({effective:1,used:0,remaining:1});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
 }finally{if(server.exitCode===null){const done=once(server,'exit');server.kill('SIGTERM');await done;}}
});
