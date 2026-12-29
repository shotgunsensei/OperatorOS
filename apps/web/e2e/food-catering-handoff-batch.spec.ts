import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';

const web=resolve(import.meta.dirname,'..'),origin='https://food-catering-batch.invalid';
test.use({hasTouch:true});
test('independent manager receives multiple catering lines atomically on phone and recovers after reload',async({page,context,request})=>{
  test.setTimeout(90_000);
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Readiness from './src/components/industry/FoodTruckCateringReadiness';import {setActiveTenantId} from '@/lib/auth';
    const {tenant,inquiry,quote}=document.documentElement.dataset;setActiveTenantId(tenant);
    createRoot(document.getElementById('root')).render(<Readiness tenant={tenant} inquiry={inquiry} quote={quote}/>);
  `},bundle:true,write:false,outfile:'catering-batch.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')}});
  const server=spawn(process.execPath,['--import','tsx','test/fixtures/serve-food-catering-handoff-batch-browser.ts'],{
    cwd:resolve(web,'../api'),env:process.env,stdio:['ignore','pipe','pipe','ipc']});
  try{
    const f=await new Promise<{url:string;tenant:string;session:string;cookieName:string;inquiry:string;quote:string;station:string;clerkSession:string;managerSession:string;foreignSession:string;foreignTenant:string}>((ready,reject)=>{
      const stdout=createInterface({input:server.stdout!});let errors='';server.stderr?.on('data',data=>{errors+=String(data);});
      server.once('error',reject);server.once('exit',code=>reject(new Error('Fixture exited '+code+': '+errors.slice(-1500))));
      stdout.on('line',line=>{if(line.startsWith('catering-batch-ready '))ready(JSON.parse(line.slice('catering-batch-ready '.length)));});
    });
    expect(new URL(f.url).hostname).toBe('127.0.0.1');

    await context.addCookies([{name:f.cookieName,value:f.managerSession,url:origin,httpOnly:true,secure:true,sameSite:'Lax'}]);
    const path='/api/modules/food-truck-ops/register/catering/'+f.inquiry+'/quotes/'+f.quote+'/prep-handoffs';
    let lost=true,write:{url:string;body:unknown;status:number}|undefined;
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html data-tenant="${f.tenant}" data-inquiry="${f.inquiry}" data-quote="${f.quote}"><meta name="viewport" content="width=device-width"><div id="root"></div>`});
      if(!url.pathname.startsWith('/api/modules/food-truck-ops/register/'))return route.abort();
      const response=await route.fetch({url:f.url+url.pathname.replace(/^\/api\//,'/v1/')+url.search,maxRedirects:0});
      if(req.method()==='PUT'&&url.pathname.includes('/prep-handoffs/batch/')){
        write={url:url.pathname,body:req.postDataJSON(),status:response.status()};
        if(lost){lost=false;return route.abort();}
      }
      return route.fulfill({response});
    });
    const call=async(url:string,body:unknown,session=f.managerSession,tenant=f.tenant)=>request.put(f.url+url.replace(/^\/api\//,'/v1/'),{headers:{cookie:f.cookieName+'='+session,'x-tenant-id':tenant},data:body as object});
    const original={stationId:f.station,reference:'RECV-BATCH-01',internalOnly:true,lines:[{lineNo:1,reviewRevision:1,readyUnits:7,shortfall:5},{lineNo:2,reviewRevision:1,readyUnits:4,shortfall:0}]};
    expect((await call(path+'/batch/'+randomUUID(),{...original,lines:[original.lines[0],{...original.lines[1],reviewRevision:2}]})).status()).toBe(409);
    expect((await call(path+'/batch/'+randomUUID(),original,f.session)).status()).toBe(403);
    expect((await call(path+'/batch/'+randomUUID(),original,f.clerkSession)).status()).toBe(403);
    expect((await call(path+'/batch/'+randomUUID(),original,f.foreignSession,f.foreignTenant)).status()).toBe(404);
    const open=async()=>{await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});};
    await page.setViewportSize({width:390,height:844});await open();await page.getByRole('button',{name:'Load prep readiness'}).tap();
    await page.getByRole('button',{name:'Load private handoff receipts'}).tap();
    const batch=page.getByRole('region',{name:'Batch catering receiving handoff'});
    await batch.getByLabel(/Line #1:/).check();await batch.getByLabel(/Line #2:/).check();
    await batch.getByLabel('Batch receiving station').selectOption(f.station);await batch.getByLabel('Batch internal reference').fill('RECV-BATCH-01');
    await batch.getByLabel(/I physically received/).check();expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    await batch.getByRole('button',{name:'Record selected receiving handoffs (2)'}).tap();
    await expect(batch.getByRole('button',{name:'Retry original receiving batch'})).toBeEnabled();expect(write?.status).toBe(201);
    const first=write!;expect(first.body).toEqual(original);expect((await call(first.url,first.body,f.session)).status()).toBe(409);
    await open();await expect(batch.getByRole('button',{name:'Retry original receiving batch'})).toBeEnabled();
    await batch.getByRole('button',{name:'Retry original receiving batch'}).tap();
    const receipt=batch.getByRole('article',{name:'Verified receiving batch receipt'});await expect(receipt).toContainText('Line #1: 7 received, 5 missing at Receiving truck');
    await expect(receipt).toContainText('Line #2: 4 received, 0 missing at Receiving truck');expect(write?.status).toBe(200);
    await expect(page.getByRole('button',{name:'Load prep readiness'})).toBeEnabled();
    const dispatchPath=path.replace(/prep-handoffs$/,'internal-dispatch');
    const dispatchSource=await request.get(f.url+dispatchPath.replace(/^\/api\//,'/v1/'),{headers:{cookie:f.cookieName+'='+f.session,'x-tenant-id':f.tenant}});
    expect(dispatchSource.status()).toBe(200);const dispatchDesk=await dispatchSource.json();
    const proposed={stationId:f.station,reference:'CREW-001',physicallyChecked:true,lines:[
      {lineNo:1,basis:dispatchDesk.lines[0].basis,dispatchedUnits:6,reason:'One received portion retained for staff review'},
      {lineNo:2,basis:dispatchDesk.lines[1].basis,dispatchedUnits:4,reason:''}]};
    expect((await call(dispatchPath+'/'+randomUUID(),proposed,f.managerSession)).status()).toBe(403);
    expect((await call(dispatchPath+'/'+randomUUID(),proposed,f.clerkSession)).status()).toBe(403);
    expect((await call(dispatchPath+'/'+randomUUID(),proposed,f.foreignSession,f.foreignTenant)).status()).toBe(404);
    expect((await call(dispatchPath+'/'+randomUUID(),{...proposed,lines:[proposed.lines[0],{...proposed.lines[1],dispatchedUnits:5}]},f.session)).status()).toBe(409);
    await context.addCookies([{name:f.cookieName,value:f.session,url:origin,httpOnly:true,secure:true,sameSite:'Lax'}]);await open();
    await page.getByRole('button',{name:'Load prep readiness'}).tap();
    await page.getByText('Internal catering dispatch disposition',{exact:true}).click();
    const dispatch=page.getByRole('region',{name:'Internal catering dispatch disposition'});
    await dispatch.getByRole('button',{name:'Review received catering portions'}).click();
    await dispatch.getByLabel('Dispatch receiving station').selectOption(f.station);
    for(const line of [1,2]){
      await dispatch.getByLabel('Include line '+line+' in final dispatch').check();
      await dispatch.getByRole('button',{name:'Go to next uncounted dispatch line'}).click();
      await expect(dispatch.getByLabel('Actually dispatched portions for line '+line)).toBeFocused();
      if(line===1){await dispatch.getByRole('button',{name:'Counted all 7 dispatched for line 1'}).click();await dispatch.getByRole('button',{name:'Subtract one observed portion from line 1'}).click();}
      else {await expect(dispatch.getByRole('button',{name:'Add five observed portions to line 2'})).toBeDisabled();await dispatch.getByRole('button',{name:'Counted all 4 dispatched for line 2'}).click();}
      await expect(dispatch.getByLabel('Actually dispatched portions for line '+line)).toHaveValue(line===1?'6':'4');
    }
    await dispatch.getByLabel('Retained portions reason for line 1').fill(proposed.lines[0].reason);
    await dispatch.getByLabel('Internal dispatch or crew reference').fill(proposed.reference);
    await dispatch.getByLabel(/I physically checked the selected portion counts/).check();
    let originalDispatch:unknown;
    await page.route('**/internal-dispatch/*',async route=>{
      const response=await route.fetch({url:f.url+new URL(route.request().url()).pathname.replace(/^\/api\//,'/v1/'),maxRedirects:0});
      expect(response.status()).toBe(201);originalDispatch=await response.json();await route.abort();
    },{times:1});
    await dispatch.getByRole('button',{name:'Record reviewed internal dispatch'}).click();
    await expect(dispatch.getByRole('button',{name:'Retry original internal dispatch'})).toBeVisible();
    const dispatchReplay=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/internal-dispatch/'));
    await dispatch.getByRole('button',{name:'Retry original internal dispatch'}).click();
    const replayed=await dispatchReplay;expect(replayed.status()).toBe(200);expect(await replayed.json()).toEqual(originalDispatch);
    await expect(dispatch).toContainText('10 physically dispatched; 1 retained from received portions.');
    expect((await call(dispatchPath+'/'+randomUUID(),proposed,f.session)).status()).toBe(409);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    const verification=once(server,'message');server.send('verify');expect((await verification)[0]).toEqual({verified:true});
  }finally{
    if(server.exitCode===null){const exiting=once(server,'exit');server.send('shutdown');await exiting;}
  }
});
