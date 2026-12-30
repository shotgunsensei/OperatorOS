import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),origin='https://food-paid-extrawaste.invalid';
test('closed paid receipt permits one additional measured waste batch, preserving its original deduction and tender',async({page,context,request})=>{
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Register from './src/components/industry/FoodTruckRegister';import {setActiveTenantId} from '@/lib/auth';
    const {tenant}=document.documentElement.dataset;setActiveTenantId(tenant);
    createRoot(document.getElementById('root')).render(<Register tenantId={tenant} canWrite={true} canManage={true}/>);
  `},bundle:true,write:false,outfile:'food-paid-extra-waste.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')}});
  const server=spawn(process.execPath,['--import','tsx','test/fixtures/serve-food-register-browser.ts','--pickup-disposition'],{cwd:resolve(web,'../api'),env:process.env,stdio:['ignore','pipe','pipe']});
  try{
    const f=await new Promise<{url:string;tenant:string;station:string;menu:string;cashierId:string;session:string;managerSession:string;foreignSession:string;foreignTenant:string;cookieName:string;completedReleaseSteps:number}>((ready,reject)=>{
      let errors='';server.stderr?.on('data',d=>errors+=String(d));server.once('error',reject);server.once('exit',code=>reject(Error('Fixture exited '+code+': '+errors.slice(-1500))));
      createInterface({input:server.stdout!}).on('line',l=>{if(l.startsWith('register-fixture-ready '))ready(JSON.parse(l.slice('register-fixture-ready '.length)));});
    });
    expect(new URL(f.url).hostname).toBe('127.0.0.1');expect(f.completedReleaseSteps).toBeGreaterThanOrEqual(138);
    const root='/v1/modules/food-truck-ops/register',station=root+'/stations/'+f.station,stock=station+'/stock';
    const call=async(method:string,path:string,data?:object,session=f.managerSession,tenant=f.tenant)=>{
      const r=await request.fetch(f.url+path,{method,data,headers:{cookie:f.cookieName+'='+session,'x-tenant-id':tenant}});return {status:r.status(),wire:await r.json()};};
    const tea=randomUUID(),cups=randomUUID(),ingredient=(id:string)=>stock+'/ingredients/'+id;
    expect((await call('PUT',ingredient(tea),{name:'Tea leaf',unit:'g',lowStockAt:20})).status).toBe(201);
    expect((await call('PUT',ingredient(cups),{name:'Drink cup',unit:'each',lowStockAt:2})).status).toBe(201);
    const move=async(id:string,kind:string,quantity:number,revision:number,reason:string)=>call('PUT',ingredient(id)+'/movements/'+randomUUID(),{kind,quantity,revision,reason});
    expect((await move(tea,'count',100,0,'Initial physical count')).status).toBe(201);expect((await move(cups,'count',10,0,'Initial physical count')).status).toBe(201);
    expect((await call('PUT',stock+'/menus/'+f.menu+'/recipes/'+randomUUID(),{baseRecipeId:null,itemId:'tea',variantId:'regular',batchYield:1,
      ingredients:[{ingredientId:tea,quantity:25},{ingredientId:cups,quantity:1}]})).status).toBe(201);
    const drawer=randomUUID(),order=randomUUID(),path=root+'/drawers/'+drawer+'/orders/'+order;
    expect((await call('PUT',station+'/drawers/'+drawer,{floatCents:5000},f.session)).status).toBe(201);
    expect((await call('PUT',path,{expectedMenuId:f.menu,channel:'walk-up',note:'',tipCents:0,lines:[{itemId:'tea',variantId:'regular',quantity:1,modifierIds:[]}]},f.session)).status).toBe(201);
    const paid=await call('POST',path+'/cash',{operationId:randomUUID(),expectedVersion:1,receivedCents:300},f.session);expect(paid.status).toBe(200);
    const receipt=paid.wire.receiptId,waste=stock+'/drawers/'+drawer+'/receipts/'+receipt+'/extra-waste';
    expect((await call('PUT',root+'/drawers/'+drawer+'/close',{countedCents:5216},f.session)).status).toBe(201);
    expect((await call('GET',waste,undefined,f.session)).status).toBe(403);
    expect((await call('GET',waste,undefined,f.foreignSession,f.foreignTenant)).status).toBe(404);
    const balance=async()=>{const found=await call('GET',stock+'/ingredients');return Object.fromEntries(found.wire.ingredients.map((r:{id:string;onHand:number;revision:number})=>[r.id,[r.onHand,r.revision]]));};
    expect(await balance()).toMatchObject({[tea]:[75,2],[cups]:[9,2]});
    await context.addCookies([{name:f.cookieName,value:f.managerSession,url:origin,httpOnly:true,secure:true,sameSite:'Lax'}]);await page.setViewportSize({width:390,height:844});
    await page.route('**/*',async route=>{
      const u=new URL(route.request().url());if(u.origin!==origin)return route.abort();
      if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html data-tenant="${f.tenant}"><meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>`});
      if(!u.pathname.startsWith('/api/modules/food-truck-ops/'))return route.abort();
      return route.fulfill({response:await route.fetch({url:f.url+u.pathname.replace(/^\/api\//,'/v1/')+u.search,maxRedirects:0})});
    });
    const open=async()=>{await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});await page.getByText('Shift history and receipt lookup',{exact:true}).click();
      await page.getByLabel('Receipt or order ID').fill(receipt);await page.getByRole('button',{name:'Find original receipt'}).click();await page.getByText('Record measured extra waste or remake',{exact:true}).click();};
    await open();const desk=page.getByRole('region',{name:'Paid receipt extra waste'});
    await desk.getByRole('button',{name:'Review paid recipe and stock'}).click();
    await expect(desk).toContainText('Original sale already deducted 25 g');await expect(desk).toContainText('Original sale already deducted 1 each');
    await expect(desk.getByLabel('Extra measured Tea leaf (g)')).toBeEmpty();
    await expect(desk.getByLabel('Extra measured Drink cup (each)')).toBeEmpty();
    const fill=async(a:string,b:string)=>{await desk.getByLabel('Extra measured Tea leaf (g)').fill(a);await desk.getByLabel('Extra measured Drink cup (each)').fill(b);
      await desk.getByLabel('Incident reason').fill('Extra remake after spill');await desk.getByLabel(/I measured only additional physically used/).check();};
    await fill('10','2');expect((await move(cups,'receive',1,2,'Independent delivery before extra-waste review')).status).toBe(201);
    const stale=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/extra-waste/'));
    await desk.getByRole('button',{name:'Record additional measured waste'}).click();expect((await stale).status()).toBe(409);
    expect(await balance()).toMatchObject({[tea]:[75,2],[cups]:[10,3]});
    await desk.getByRole('button',{name:'Check saved waste and latest stock'}).click();
    await expect(desk.getByLabel('Extra measured Tea leaf (g)')).toBeEmpty();await desk.getByRole('button',{name:'Add 10 g for Tea leaf',exact:true}).click();for(let n=0;n<5;n++)await desk.getByRole('button',{name:'Add 1 g for Tea leaf',exact:true}).click();await desk.getByRole('button',{name:'Add 1 each for Drink cup',exact:true}).click();await desk.getByLabel('Incident reason').fill('Extra remake after spill');await desk.getByLabel(/I measured only additional physically used/).check();await expect(desk.getByLabel('Extra measured Tea leaf (g)')).toHaveValue('15');
    const success=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/extra-waste/'));
    await desk.getByRole('button',{name:'Record additional measured waste'}).click();const response=await success;expect(response.status()).toBe(201);
    const saved=await response.json(),command=response.request().postDataJSON();
    await expect(desk.getByRole('article',{name:'Original extra waste record'})).toContainText('Tea leaf: extra 15 g');
    expect(await balance()).toMatchObject({[tea]:[60,3],[cups]:[9,4]});
    expect((await call('PUT',waste+'/'+randomUUID(),command)).status).toBe(409);
    expect((await move(tea,'waste',1,3,'Extra measured waste for paid receipt '+receipt)).status).toBe(400);
    expect((await move(tea,'receive',5,3,'Subsequent real delivery')).status).toBe(201);
    expect((await call('PUT',waste+'/'+saved.commandId,command))).toEqual({status:200,wire:saved});
    await open();await desk.getByRole('button',{name:'Review paid recipe and stock'}).click();
    await expect(desk.getByRole('article',{name:'Original extra waste record'})).toContainText('Original sale used 25 g separately');
    expect(await balance()).toMatchObject({[tea]:[65,4],[cups]:[9,4]});
    const history=(await call('GET',ingredient(tea)+'/movements')).wire.movements;
    expect(history.filter((m:{kind:string})=>m.kind==='sale')).toMatchObject([{quantity:25,revision:2}]);
    expect(history.filter((m:{kind:string})=>m.kind==='waste')).toMatchObject([{quantity:15,revision:3,delta:-15}]);
    const original=(await call('GET',root+'/drawers/'+drawer+'/receipts/'+receipt,undefined,f.session)).wire;
    expect(original.totalCents).toBe(216);expect(original.tenders).toHaveLength(1);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  }finally{if(server.exitCode===null){const done=once(server,'exit');server.kill('SIGTERM');await done;}}
});
