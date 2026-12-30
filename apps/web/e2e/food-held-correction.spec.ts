import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),origin='https://food-held-correction.invalid';
test('cashier atomically corrects exact held selections, recovers lost replacement, and pays only the replacement',async({page,context,request})=>{
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';import Register from './src/components/industry/FoodTruckRegister';
    import {setActiveTenantId} from '@/lib/auth';const {tenant}=document.documentElement.dataset;setActiveTenantId(tenant);
    createRoot(document.getElementById('root')).render(<Register tenantId={tenant} canWrite={true} canManage={false}/>);
  `},bundle:true,write:false,outfile:'food-held-correction.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')}});
  const server=spawn(process.execPath,['--import','tsx','test/fixtures/serve-food-register-browser.ts','--pickup-disposition'],{cwd:resolve(web,'../api'),env:process.env,stdio:['ignore','pipe','pipe']});
  try{
    const f=await new Promise<{url:string;tenant:string;station:string;menu:string;cashierId:string;session:string;managerSession:string;foreignSession:string;foreignTenant:string;cookieName:string;completedReleaseSteps:number}>((ready,reject)=>{
      let errors='';server.stderr?.on('data',d=>errors+=String(d));server.once('error',reject);server.once('exit',code=>reject(Error('Fixture exited '+code+': '+errors.slice(-1500))));
      createInterface({input:server.stdout!}).on('line',l=>{if(l.startsWith('register-fixture-ready '))ready(JSON.parse(l.slice('register-fixture-ready '.length)));});
    });
    expect(new URL(f.url).hostname).toBe('127.0.0.1');expect(f.completedReleaseSteps).toBeGreaterThanOrEqual(138);
    const root='/v1/modules/food-truck-ops/register',station=root+'/stations/'+f.station;
    const call=async(method:string,path:string,data?:object,session=f.session,tenant=f.tenant)=>{const r=await request.fetch(f.url+path,{method,data,headers:{cookie:f.cookieName+'='+session,'x-tenant-id':tenant}});return {status:r.status(),wire:await r.json()};};
    const drawer=randomUUID(),original=randomUUID(),path=root+'/drawers/'+drawer+'/orders/'+original;
    expect((await call('PUT',station+'/drawers/'+drawer,{floatCents:5000})).status).toBe(201);
    const source={expectedMenuId:f.menu,channel:'walk-up',note:'Original order note',tipCents:0,lines:[{itemId:'taco',variantId:'regular',quantity:1,modifierIds:['beans']}]};
    expect((await call('PUT',path,source)).status).toBe(201);
    const input={expectedVersion:1,reason:'Correct quantity and pickup details',expectedTotalCents:1400,replacement:{...source,channel:'pickup',note:'Pickup at side window',tipCents:50,
      lines:[{...source.lines[0],quantity:2},{itemId:'tea',variantId:'regular',quantity:1,modifierIds:[]}]}};
    expect((await call('GET',path+'/correction',undefined,f.managerSession)).status).toBe(404);
    expect((await call('GET',path+'/correction',undefined,f.foreignSession,f.foreignTenant)).status).toBe(404);
    const cancelled=randomUUID();expect((await call('PUT',path+'/correction/'+cancelled+'/cancel',{expectedVersion:1})).wire).toMatchObject({state:'cancelled',commandId:cancelled});
    expect((await call('PUT',path+'/correction/'+cancelled,input)).status).toBe(409);
    const soldOut=await call('PUT',station+'/availability/tea',{expectedMenuId:f.menu,soldOut:true,revision:0,commandId:randomUUID()},f.managerSession);expect(soldOut.status).toBe(200);
    const rejected=randomUUID(),refused=await call('PUT',path+'/correction/'+rejected,input);expect(refused.status).toBe(409);expect(refused.wire.code).toBe('REGISTER_ITEM_SOLD_OUT');
    expect((await call('GET',path)).wire).toMatchObject({version:1,voidedAt:null,remainingCents:567,note:'Original order note'});
    expect((await call('GET',root+'/drawers/'+drawer+'/orders/'+rejected)).status).toBe(404);
    expect((await call('PUT',station+'/availability/tea',{expectedMenuId:f.menu,soldOut:false,revision:1,commandId:randomUUID()},f.managerSession)).status).toBe(200);
    await context.addCookies([{name:f.cookieName,value:f.session,url:origin,httpOnly:true,secure:true,sameSite:'Lax'}]);await page.setViewportSize({width:390,height:844});page.setDefaultTimeout(10_000);
    let lost=true,recorded:{replacementId:string;replacementTotalCents:number}|null=null;const correctionWrites:string[]=[];
    await page.route('**/*',async route=>{
      const u=new URL(route.request().url());if(u.origin!==origin)return route.abort();
      if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html data-tenant="${f.tenant}"><meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>`});
      if(!u.pathname.startsWith('/api/modules/food-truck-ops/'))return route.abort();
      const result=await route.fetch({url:f.url+u.pathname.replace(/^\/api\//,'/v1/')+u.search,maxRedirects:0});
      if(route.request().method()==='PUT'&&/\/correction\/[^/]+$/.test(u.pathname)){
        correctionWrites.push(u.pathname);if(lost){lost=false;expect(result.status()).toBe(201);recorded=await result.json();return route.abort();}
      }
      return route.fulfill({response:result});
    });
    const open=async()=>{await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});};
    await open();await page.getByRole('button',{name:/Resume Taco combo/}).click();await expect(page.getByRole('heading',{name:'Balance due $5.67'})).toBeVisible();
    await page.getByText('Correct unpaid held ticket',{exact:true}).click();const desk=page.getByRole('region',{name:'Correct original held ticket'});
    await desk.getByRole('button',{name:'Load original choices for correction'}).click();
    await expect(desk.getByLabel('Corrected ticket note')).toHaveValue('Original order note');
    const line=desk.getByRole('group',{name:'Corrected line 1'});await expect(line.getByLabel('Beans',{exact:false})).toBeChecked();
    await line.getByLabel('Quantity').fill('2');await desk.getByRole('button',{name:'Add another item'}).click();
    await desk.getByRole('group',{name:'Corrected line 2'}).getByRole('combobox',{name:'Item',exact:true}).selectOption('tea');
    await desk.getByRole('combobox',{name:'Corrected order channel'}).selectOption('pickup');await desk.getByLabel('Corrected ticket note').fill('Pickup at side window');
    await desk.getByLabel('Corrected customer-requested cash tip (dollars)').fill('0.50');await expect(desk.getByRole('status')).toContainText('Corrected $14.00');
    await desk.getByLabel('Why is this held ticket being corrected?').fill('Correct quantity and pickup details');
    await desk.getByLabel(/I reviewed the corrected total/).check();await desk.getByRole('button',{name:'Replace unpaid held ticket'}).click();
    const recovery=page.getByRole('region',{name:'Original held correction recovery'});await expect(recovery).toBeVisible();
    await expect.poll(()=>correctionWrites.length).toBe(1);
    await open();await expect(recovery).toBeVisible();await expect(page.getByLabel('Cash received')).toHaveCount(0);
    await recovery.getByRole('button',{name:'Check original held correction'}).click();await expect(page.getByText(/Corrected replacement held/)).toBeVisible();expect(correctionWrites).toHaveLength(1);
    const saved=recorded!;expect(saved.replacementTotalCents).toBe(1400);expect(saved.replacementId).not.toBe(original);
    expect((await call('GET',path)).wire).toMatchObject({version:2,remainingCents:567,note:'Original order note',quote:{totalCents:567}});
    const newPath=root+'/drawers/'+drawer+'/orders/'+saved.replacementId;
    const replacement=(await call('GET',newPath)).wire;expect(replacement).toMatchObject({version:1,remainingCents:1400,channel:'pickup',note:'Pickup at side window',quote:{tipCents:50,totalCents:1400}});
    expect((await call('POST',path+'/cash',{operationId:randomUUID(),expectedVersion:2,receivedCents:600})).status).toBe(409);
    await page.getByRole('button',{name:/Resume Taco combo.*14.00/}).click();await expect(page.getByRole('heading',{name:'Balance due $14.00'})).toBeVisible();
    await page.getByLabel('Cash received').fill('15.00');await page.getByRole('button',{name:'Record cash',exact:true}).click();
    await expect(page.getByRole('article',{name:'Receipt',exact:true})).toContainText('Total $14.00');
    const after=(await call('GET',newPath)).wire;expect(after.remainingCents).toBe(0);
    const paid=(await call('GET',root+'/drawers/'+drawer+'/receipts')).wire;expect(paid.receipts).toHaveLength(1);expect(paid.receipts[0]).toMatchObject({orderId:saved.replacementId,totalCents:1400});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  }finally{if(server.exitCode===null){const done=once(server,'exit');server.kill('SIGTERM');await done;}}
});
