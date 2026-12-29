import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),origin='https://food-reorder-delivery.invalid';
test('manager receives actual partial reorder goods and exact net invoice cost once on phone',async({page,context,request})=>{
  const ingredient=randomUUID(),worksheet=randomUUID();
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';import Reorder from './src/components/industry/FoodTruckReorderWorksheet';import Batch from './src/components/industry/FoodTruckReorderDeliveryBatch';
    import {setActiveTenantId} from '@/lib/auth';const {tenant,station}=document.documentElement.dataset;setActiveTenantId(tenant);
    createRoot(document.getElementById('root')).render(<><Reorder tenant={tenant} station={station} ingredient="${ingredient}"/><Batch tenant={tenant} station={station} disabled={false} onBlocked={()=>{}} onRecorded={()=>{}}/></>);
  `},bundle:true,write:false,outfile:'food-reorder-delivery.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')}});
  const server=spawn(process.execPath,['--import','tsx','test/fixtures/serve-food-register-browser.ts','--modifier-recipe'],{cwd:resolve(web,'../api'),env:process.env,stdio:['ignore','pipe','pipe']});
  try{
    const f=await new Promise<{url:string;tenant:string;station:string;session:string;managerSession:string;foreignSession:string;foreignTenant:string;cookieName:string;completedReleaseSteps:number}>((ready,reject)=>{
      let errors='';server.stderr?.on('data',d=>errors+=String(d));server.once('error',reject);server.once('exit',code=>reject(Error('Fixture exited '+code+': '+errors.slice(-1500))));
      createInterface({input:server.stdout!}).on('line',l=>{if(l.startsWith('register-fixture-ready '))ready(JSON.parse(l.slice('register-fixture-ready '.length)));});
    });
    expect(new URL(f.url).hostname).toBe('127.0.0.1');expect(f.completedReleaseSteps).toBeGreaterThanOrEqual(138);
    const root='/v1/modules/food-truck-ops/register/stations/'+f.station+'/stock/ingredients/'+ingredient,plans=root+'/reorder-worksheets',delivery=plans+'/'+worksheet+'/deliveries';
    const call=async(method:string,path:string,data?:object,session=f.managerSession,tenant=f.tenant)=>{const r=await request.fetch(f.url+path,{method,data,headers:{cookie:f.cookieName+'='+session,'x-tenant-id':tenant}});return {status:r.status(),wire:await r.json()};};
    expect((await call('PUT',root,{name:'Synthetic cups',unit:'each',lowStockAt:5})).status).toBe(201);
    expect((await call('PUT',root+'/movements/'+randomUUID(),{kind:'count',revision:0,quantity:4,reason:'Measured count'})).status).toBe(201);
    expect((await call('PUT',plans+'/'+worksheet,{stockRevision:1,targetQuantity:20,sourceRef:'PLAN-1',note:'Replenish cups'})).status).toBe(201);
    expect((await call('GET',delivery)).status).toBe(404);
    expect((await call('PUT',plans+'/'+worksheet+'/reviews/'+randomUUID(),{reason:'Reviewed actual need',reviewed:true})).status).toBe(201);
    const initial=await call('GET',delivery);expect(initial.status,JSON.stringify(initial.wire)).toBe(200);expect(initial.wire).toMatchObject({remaining:16,received:0,currentOnHand:4,currentRevision:1});
    const date=new Date().toISOString().slice(0,10),input={basis:initial.wire.basis,stockRevision:1,quantity:10,netCents:250,purchaseDate:date,sourceRef:'INV-001',witnessed:true};
    expect((await call('PUT',delivery+'/'+randomUUID(),input,f.session)).status).toBe(403);
    expect((await call('GET',delivery,undefined,f.foreignSession,f.foreignTenant)).status).toBe(404);
    expect((await call('PUT',delivery+'/'+randomUUID(),{...input,quantity:17})).status).toBe(409);
    expect((await call('PUT',root+'/movements/'+randomUUID(),{kind:'receive',revision:1,quantity:10,reason:'Physical delivery for reviewed reorder '+worksheet})).status).toBe(400);
    await context.addCookies([{name:f.cookieName,value:f.managerSession,url:origin,httpOnly:true,secure:true,sameSite:'Lax'}]);await page.setViewportSize({width:390,height:844});
    await page.route('**/*',async route=>{const u=new URL(route.request().url());if(u.origin!==origin)return route.abort();
      if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html data-tenant="${f.tenant}" data-station="${f.station}"><meta name="viewport" content="width=device-width"><main id="root"></main>`});
      if(!u.pathname.startsWith('/api/modules/food-truck-ops/'))return route.abort();
      return route.fulfill({response:await route.fetch({url:f.url+u.pathname.replace(/^\/api\//,'/v1/')+u.search,maxRedirects:0})});
    });
    await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
    await page.getByText('Private reorder worksheet',{exact:true}).first().click();await page.getByRole('button',{name:'Load reorder worksheets'}).click();
    await page.getByText('Receive physical reorder delivery',{exact:true}).click();const desk=page.getByRole('region',{name:'Receive physical reorder delivery'});
    await desk.getByRole('button',{name:'Review remaining delivery quantity'}).click();await expect(desk).toContainText('remaining 16');
    async function fill(q:string,c:string,ref:string){
      await desk.getByLabel('Physically received quantity (each)').fill(q);await desk.getByLabel('Net invoice goods cost ($)').fill(c);
      await desk.getByLabel('Invoice purchase date').fill(date);await desk.getByLabel('Unique invoice line reference').fill(ref);
      await desk.getByLabel(/I physically received/).check();
    }
    await desk.getByText('Count delivery cases and loose units',{exact:true}).click();const packageTally=desk.getByRole('region',{name:'Review physically received packages'});
    await packageTally.getByRole('button',{name:'2',exact:true}).click();await packageTally.getByLabel('Verified each per package').fill('10');
    await expect(packageTally.getByRole('button',{name:'Use reviewed usable delivery quantity'})).toBeDisabled();
    await packageTally.getByLabel('Verified each per package').fill('6');await packageTally.getByLabel('Additional loose each').fill('1');await packageTally.getByLabel('Rejected or damaged each excluded').fill('3');
    await expect(packageTally).toContainText('13 each delivered minus 3 excluded = 10 usable each');
    await packageTally.getByRole('checkbox',{name:/I physically checked the package counts/}).check();
    await packageTally.getByRole('button',{name:'Use reviewed usable delivery quantity'}).click();
    await expect(desk.getByLabel('Physically received quantity (each)')).toHaveValue('10');
    await desk.getByLabel('Net invoice goods cost ($)').fill('2.50');await desk.getByLabel('Invoice purchase date').fill(date);await desk.getByLabel('Unique invoice line reference').fill('INV-001');
    await desk.getByLabel(/I physically received/).check();
    let lost:unknown;await page.route('**/deliveries/*',async route=>{
      const r=await route.fetch({url:f.url+new URL(route.request().url()).pathname.replace(/^\/api\//,'/v1/'),maxRedirects:0});
      expect(r.status()).toBe(201);lost=await r.json();await route.abort();},{times:1});
    await desk.getByRole('button',{name:'Record physical delivery and cost'}).click();
    await expect(desk.getByRole('button',{name:'Retry original delivery receipt'})).toBeVisible();
    const replay=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/deliveries/'));
    await desk.getByRole('button',{name:'Retry original delivery receipt'}).click();const replayed=await replay;expect(replayed.status()).toBe(200);expect(await replayed.json()).toEqual(lost);
    await expect(desk).toContainText('remaining 6');await expect(desk).toContainText('10 each received - $2.50');
    const after=await call('GET',delivery);expect(after.wire).toMatchObject({received:10,remaining:6,currentOnHand:14,currentRevision:2});
    expect((await call('PUT',delivery+'/'+randomUUID(),{...input,stockRevision:2,quantity:6})).status).toBe(409); // duplicate invoice
    expect((await call('PUT',delivery+'/'+randomUUID(),{...input,quantity:6,sourceRef:'INV-002'})).status).toBe(409); // stale stock
    await fill('6','1.80','INV-002');await desk.getByRole('button',{name:'Record physical delivery and cost'}).click();
    await expect(desk).toContainText('remaining 0');await expect(desk).toContainText('6 each received - $1.80');
    const final=await call('GET',delivery);expect(final.wire).toMatchObject({received:16,remaining:0,currentOnHand:20,currentRevision:3,canReceive:false});
    expect(final.wire.receipts).toHaveLength(2);expect(final.wire.receipts[0]).toEqual(lost);
    // A second real plan is partially delivered and the remaining units are
    // explicitly abandoned internally, preserving the receive and invoice.
    expect((await call('PUT',root+'/movements/'+randomUUID(),{kind:'count',revision:3,quantity:4,reason:'New physical count'})).status).toBe(201);
    const second=randomUUID(),secondDelivery=plans+'/'+second+'/deliveries',cancelPath=plans+'/'+second+'/delivery-cancellations/';
    expect((await call('PUT',plans+'/'+second,{stockRevision:4,targetQuantity:10,sourceRef:'PLAN-2',note:'Replenish cups again'})).status).toBe(201);
    expect((await call('PUT',plans+'/'+second+'/reviews/'+randomUUID(),{reason:'Reviewed new measured need',reviewed:true})).status).toBe(201);
    const secondDesk=await call('GET',secondDelivery),secondInput={basis:secondDesk.wire.basis,stockRevision:4,quantity:2,netCents:60,purchaseDate:date,sourceRef:'INV-003',witnessed:true};
    const secondReceipt=await call('PUT',secondDelivery+'/'+randomUUID(),secondInput);expect(secondReceipt.status).toBe(201);
    const cancelBody={basis:secondDesk.wire.basis,expectedReceived:2,expectedRemaining:4,reason:'Supplier quantity unavailable; abandon internal remainder',confirmed:true};
    expect((await call('PUT',cancelPath+randomUUID(),cancelBody,f.session)).status).toBe(403);
    expect((await call('PUT',cancelPath+randomUUID(),{...cancelBody,expectedReceived:0})).status).toBe(409);
    await page.getByRole('button',{name:'Refresh reorder worksheets'}).click();
    const secondArticle=page.getByRole('article').filter({hasText:'Source PLAN-2'});
    await secondArticle.getByText('Receive physical reorder delivery',{exact:true}).click();
    const secondMobile=secondArticle.getByRole('region',{name:'Receive physical reorder delivery'});
    await secondMobile.getByRole('button',{name:'Review remaining delivery quantity'}).click();
    await expect(secondMobile).toContainText('remaining 4');
    await secondMobile.getByText('Cancel unreceived plan remainder',{exact:true}).click();
    await secondMobile.getByLabel('Reason for cancelling unreceived remainder').fill(cancelBody.reason);
    await secondMobile.getByLabel(/I verified this remaining quantity/).check();
    const cancelResponse=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/delivery-cancellations/'));
    await secondMobile.getByRole('button',{name:'Record unreceived remainder cancellation'}).click();
    const cancelled=await cancelResponse;expect(cancelled.status()).toBe(201);const cancelledWire=await cancelled.json();
    await expect(secondMobile).toContainText('Unreceived remainder cancelled: 4 each');
    const closed=await call('GET',secondDelivery);expect(closed.wire).toMatchObject({received:2,remaining:4,currentOnHand:6,currentRevision:5,canReceive:false,cancellation:cancelledWire});
    expect(closed.wire.receipts).toEqual([secondReceipt.wire]);
    expect((await call('PUT',secondDelivery+'/'+randomUUID(),{...secondInput,stockRevision:5,quantity:4,sourceRef:'INV-004'})).status).toBe(409);
    expect(await call('PUT',cancelPath+cancelledWire.id,cancelBody)).toEqual({status:200,wire:cancelledWire});
    const batchStock=root.slice(0,root.lastIndexOf('/ingredients/')),batchPlans=[{ingredient:randomUUID(),worksheet:randomUUID(),name:'Batch napkins',unit:'each'},{ingredient:randomUUID(),worksheet:randomUUID(),name:'Batch flour',unit:'g'}];
    for(const r of batchPlans){const path=batchStock+'/ingredients/'+r.ingredient,plan=path+'/reorder-worksheets/'+r.worksheet;
      expect((await call('PUT',path,{name:r.name,unit:r.unit,lowStockAt:5})).status).toBe(201);
      expect((await call('PUT',path+'/movements/'+randomUUID(),{kind:'count',revision:0,quantity:5,reason:'Measured batch receiving'})).status).toBe(201);
      expect((await call('PUT',plan,{stockRevision:1,targetQuantity:15,sourceRef:'PLAN-BATCH-'+r.unit,note:'Reviewed supply need'})).status).toBe(201);
      expect((await call('PUT',plan+'/reviews/'+randomUUID(),{reason:'Review batch supplies',reviewed:true})).status).toBe(201);
    }
    await page.getByText('Receive multiple reviewed reorder lines',{exact:true}).click();const receiving=page.getByRole('region',{name:'Receive multiple reviewed reorder lines'});
    await receiving.getByRole('button',{name:'Load reviewed delivery worksheets'}).click();
    for(const r of batchPlans)await receiving.getByLabel(new RegExp(r.name+' / PLAN-BATCH')).check();
    await receiving.getByLabel('Observed common invoice date').fill(date);
    await receiving.getByRole('button',{name:'Apply observed date to selected lines'}).click();
    for(const [i,r] of batchPlans.entries()){
      await receiving.getByRole('button',{name:'Go to next unmeasured delivery line'}).click();
      await expect(receiving.getByLabel('Measured received quantity for '+r.name)).toBeFocused();
      for(let n=0;n<i+3;n++)await receiving.getByRole('button',{name:'Add 1 '+r.unit+' for '+r.name,exact:true}).click();
      await expect(receiving.getByLabel('Measured received quantity for '+r.name)).toHaveValue(String(i+3));
      await receiving.getByLabel('Net invoice goods cost for '+r.name+' ($)',{exact:true}).fill(i?'3.50':'2.50');
      await expect(receiving.getByLabel('Invoice date for '+r.name)).toHaveValue(date);
      await receiving.getByLabel('Invoice line reference for '+r.name).fill('INV-BATCH-'+i);
      await receiving.getByLabel(new RegExp('I physically received the measured usable quantity and checked the invoice line for '+r.name)).check();
    }
    let originalBatch:unknown;await page.route('**/reorder-delivery-batches/*',async route=>{
      const res=await route.fetch({url:f.url+new URL(route.request().url()).pathname.replace(/^\/api\//,'/v1/'),maxRedirects:0});expect(res.status()).toBe(201);originalBatch=await res.json();await route.abort();
    },{times:1});
    await receiving.getByRole('button',{name:'Record reviewed multi-line physical delivery'}).click();
    await expect(receiving.getByRole('button',{name:'Retry original multi-line delivery'})).toBeVisible();
    const batchReplay=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/reorder-delivery-batches/'));
    await receiving.getByRole('button',{name:'Retry original multi-line delivery'}).click();const recoveredBatch=await batchReplay;
    expect(recoveredBatch.status()).toBe(200);expect(await recoveredBatch.json()).toEqual(originalBatch);
    await expect(receiving).toContainText('Physical deliveries recorded together.');
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  }finally{if(server.exitCode===null){const done=once(server,'exit');server.kill('SIGTERM');await done;}}
});
