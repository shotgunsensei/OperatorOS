import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..'),origin='https://food-pickup-disposition.invalid';
test.use({hasTouch:true});
test('cashier verifies an interrupted exact pickup disposition after reload without a second handoff write',async({page,context,request})=>{
  test.setTimeout(90_000);
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Pickup from './src/components/industry/FoodTruckPickupDisplayPilot';
    import {setActiveTenantId} from '@/lib/auth';
    const {tenant,station}=document.documentElement.dataset;setActiveTenantId(tenant);
    createRoot(document.getElementById('root')).render(<Pickup tenant={tenant} station={station}/>);
  `},bundle:true,write:false,outfile:'food-pickup-disposition.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')}});
  const server=spawn(process.execPath,['--import','tsx','test/fixtures/serve-food-register-browser.ts','--pickup-disposition'],{
    cwd:resolve(web,'../api'),env:process.env,stdio:['ignore','pipe','pipe']});
  try{
    const f=await new Promise<{url:string;tenant:string;station:string;menu:string;cashierId:string;session:string;managerSession:string;foreignSession:string;foreignTenant:string;cookieName:string;completedReleaseSteps:number}>((ready,reject)=>{
      const stdout=createInterface({input:server.stdout!});let errors='';
      server.stderr?.on('data',data=>{errors+=String(data);});server.once('error',reject);
      server.once('exit',code=>reject(new Error('Fixture exited '+code+': '+errors.slice(-1500))));
      stdout.on('line',line=>{if(line.startsWith('register-fixture-ready '))ready(JSON.parse(line.slice('register-fixture-ready '.length)));});
    });
    expect(new URL(f.url).hostname).toBe('127.0.0.1');
    expect(f.completedReleaseSteps).toBeGreaterThanOrEqual(134);console.log('Canonical verified database release steps: '+f.completedReleaseSteps);
    const root='/v1/modules/food-truck-ops/register',station=root+'/stations/'+f.station,desk=station+'/pickup-display';
    const call=async (method:string,path:string,data?:object,session=f.session,tenant=f.tenant)=>{
      const response=await request.fetch(f.url+path,{method,data,headers:{cookie:f.cookieName+'='+session,'x-tenant-id':tenant}});
      return {status:response.status(),wire:await response.json(),cache:response.headers()['cache-control']};
    };
    const drawer=randomUUID();
    expect((await call('PUT',station+'/drawers/'+drawer,{floatCents:500})).status).toBe(201);
    async function pickup(){
      const order=randomUUID(),path=root+'/drawers/'+drawer+'/orders/'+order;
      expect((await call('PUT',path,{expectedMenuId:f.menu,channel:'pickup',note:'',tipCents:0,
        lines:[{itemId:'tea',variantId:'regular',quantity:1,modifierIds:[]}]})).status).toBe(201);
      const paid=await call('POST',path+'/cash',{operationId:randomUUID(),expectedVersion:1,receivedCents:216});
      expect(paid.status).toBe(200);
      const admit=await call('PUT',desk+'/receipts/'+paid.wire.receiptId,{});
      expect(admit.status).toBe(201);
      const lane=station+'/kitchen/cold/tickets/'+drawer+'/'+order+'/action';
      const command={action:'collected',commandId:randomUUID(),expectedActorId:f.cashierId};
      const evidence=await call('GET',desk+'/entries/'+admit.wire.code+'/disposition?'+new URLSearchParams(command));
      expect(evidence.wire).toMatchObject({state:'not_recorded',retryAllowed:false});
      expect((await call('PUT',lane,{action:'ready',revision:0,commandId:randomUUID()},f.managerSession)).status).toBe(200);
      return {code:admit.wire.code as string,lane,receiptId:paid.wire.receiptId as string};
    }
    const first=await pickup(),second=await pickup();
    await context.addCookies([{name:f.cookieName,value:f.session,url:origin,httpOnly:true,secure:true,sameSite:'Lax'}]);
    await page.setViewportSize({width:390,height:844});
    const writes:{path:string,body:{action:string;commandId:string;expectedActorId:string}}[]=[];
    let loss:'committed'|'absent'|null='committed',badRead=false;
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin!==origin)return route.abort();
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html data-tenant="${f.tenant}" data-station="${f.station}"><meta name="viewport" content="width=device-width"><main id="root"></main>`});
      if(!url.pathname.startsWith('/api/modules/food-truck-ops/'))return route.abort();
      const terminal=req.method()==='PUT'&&/\/entries\/[^/]+$/.test(url.pathname);
      if(terminal){
        writes.push({path:url.pathname.replace(/^\/api\//,'/v1/'),body:req.postDataJSON()});
        if(loss==='absent'){loss=null;return route.abort();}
      }
      const res=await route.fetch({url:f.url+url.pathname.replace(/^\/api\//,'/v1/')+url.search,maxRedirects:0});
      if(terminal&&loss==='committed'){expect(res.status()).toBe(201);loss=null;return route.abort();}
      if(badRead&&url.pathname.endsWith('/disposition')){badRead=false;const wire=await res.json();return route.fulfill({response:res,json:{...wire,commandId:randomUUID()}});}
      return route.fulfill({response:res});
    });
    const open=async()=>{await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});};
    const form=page.getByRole('form',{name:'Remove pickup code'});
    const check=form.getByRole('button',{name:'Check saved pickup action'});
    const retry=form.getByRole('button',{name:'Retry saved pickup action'});
    async function start(code:string){await form.getByRole('textbox',{name:'Pickup code',exact:true}).fill(code);await form.getByRole('button',{name:'Record disposition'}).tap();}
    await open();await start(first.code);await expect(check).toBeEnabled();expect(writes).toHaveLength(1);
    const saved=writes[0],readPath=saved.path+'/disposition?'+new URLSearchParams(saved.body);
    const exact=await call('GET',readPath);expect(exact.status).toBe(200);expect(exact.cache).toBe('no-store');
    expect(exact.wire).toMatchObject({state:'recorded',retryAllowed:false,actorId:f.cashierId,commandId:saved.body.commandId});
    expect((await call('GET',readPath,undefined,f.managerSession)).status).toBe(404);
    expect((await call('GET',readPath,undefined,f.foreignSession,f.foreignTenant)).status).toBe(404);
    expect((await call('GET',saved.path+'/disposition?'+new URLSearchParams({...saved.body,commandId:randomUUID()}))).status).toBe(404);
    await open();await expect(retry).toBeDisabled();badRead=true;await check.tap();
    await expect(page.getByRole('alert')).toContainText('Mismatched pickup action evidence');expect(writes).toHaveLength(1);
    await check.tap();await expect(page.getByRole('status')).toContainText('Original disposition verified');expect(writes).toHaveLength(1);
    await expect(form.getByRole('textbox',{name:'Pickup code',exact:true})).toBeVisible();
    loss='absent';await start(second.code);await expect(check).toBeEnabled();expect(writes).toHaveLength(2);
    await open();await check.tap();await expect(retry).toBeEnabled();
    expect((await call('PUT',second.lane,{action:'recall',revision:1,commandId:randomUUID()},f.managerSession)).status).toBe(200);
    await retry.tap();await expect(page.getByRole('alert')).toContainText('not eligible');expect(writes).toHaveLength(2);
    expect((await call('PUT',second.lane,{action:'ready',revision:2,commandId:randomUUID()},f.managerSession)).status).toBe(200);
    await check.tap();await expect(retry).toBeEnabled();await retry.tap();
    await expect(page.getByRole('status')).toContainText('Original disposition verified');expect(writes).toHaveLength(3);expect(writes[2]).toEqual(writes[1]);
    expect((await call('GET',desk+'/board')).wire).toEqual({ready:[]});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    await page.setViewportSize({width:1280,height:800});
    await expect(form.getByRole('textbox',{name:'Pickup code',exact:true})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  }finally{
    server.kill();await Promise.race([once(server,'exit'),new Promise(resolve=>setTimeout(resolve,2000))]);
  }
});
