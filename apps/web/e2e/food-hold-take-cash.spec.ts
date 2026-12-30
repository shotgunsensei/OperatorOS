import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';

const web=resolve(import.meta.dirname,'..'),origin='https://food-register.invalid';
test.use({hasTouch:true});
test('signed assigned cashier holds and takes cash on a 390px counter without searching the held queue',async({page,context,request})=>{
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Register from './src/components/industry/FoodTruckRegister';
    import {setActiveTenantId} from '@/lib/auth';
    const tenant=document.documentElement.dataset.tenant;
    setActiveTenantId(tenant);
    createRoot(document.getElementById('root')!).render(<Register tenantId={tenant} canWrite={true} canManage={false}/>);
  `},bundle:true,write:false,outfile:'food-counter.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')}});
  const server=spawn(process.execPath,['--import','tsx','test/fixtures/serve-food-register-browser.ts','--cash-readback'],{
    cwd:resolve(web,'../api'),env:process.env,stdio:['ignore','pipe','pipe']});
  try{
    const fixture=await new Promise<{url:string;tenant:string;session:string;managerSession:string;foreignSession:string;foreignTenant:string;cookieName:string;station:string}>((ready,reject)=>{
      const stdout=createInterface({input:server.stdout!});let errors='';
      server.stderr?.on('data',x=>{errors+=String(x);});server.once('error',reject);
      server.once('exit',code=>reject(new Error('Fixture exited '+code+': '+errors.slice(-1500))));
      stdout.on('line',line=>{if(line.startsWith('register-fixture-ready '))ready(JSON.parse(line.slice('register-fixture-ready '.length)));});
    });
    expect(new URL(fixture.url).hostname).toBe('127.0.0.1');
    const presetsPath='/v1/modules/food-truck-ops/register/stations/'+fixture.station+'/cash-input-presets';
    const send=async(method:string,path:string,session:string,data?:object,tenant=fixture.tenant)=>{
      const r=await request.fetch(fixture.url+path,{method,data,headers:{cookie:fixture.cookieName+'='+session,'x-tenant-id':tenant}});return {status:r.status(),wire:await r.json()};};
    const preview=await send('GET',presetsPath,fixture.managerSession);expect(preview.status).toBe(200);expect(preview.wire.revision).toBe(0);
    const input={expectedActorId:preview.wire.currentActorId,expectedRevision:0,amounts:[1200,500,250],reviewed:true},command=presetsPath+'/'+randomUUID();
    expect((await send('PUT',command,fixture.session,input)).status).toBe(403);
    expect((await send('GET',presetsPath,fixture.foreignSession,undefined,fixture.foreignTenant)).status).toBe(404);
    expect((await send('PUT',command,fixture.managerSession,{...input,amounts:[500,500]})).status).toBe(400);
    const configured=await send('PUT',command,fixture.managerSession,input);expect(configured.status).toBe(201);
    expect(await send('PUT',command,fixture.managerSession,input)).toEqual({status:200,wire:configured.wire});
    expect((await send('PUT',presetsPath+'/'+randomUUID(),fixture.managerSession,input)).status).toBe(409);
    expect((await send('GET',presetsPath,fixture.session)).wire.amounts).toEqual(input.amounts);
    await context.addCookies([{name:fixture.cookieName,value:fixture.session,url:origin,httpOnly:true,secure:true,sameSite:'Lax'}]);
    await page.setViewportSize({width:390,height:844});
    let holdLoss=false,readLoss=false,wrongRead=false,changedRead=false,cashWrites=0,receiptId='';
    const holds:string[]=[],reads:string[]=[];
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin!==origin)return route.abort();
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html data-tenant="${fixture.tenant}"><meta name="viewport" content="width=device-width"><div id="root"></div>`});
      if(!url.pathname.startsWith('/api/modules/food-truck-ops/'))return route.abort();
      const res=await route.fetch({url:fixture.url+url.pathname.replace(/^\/api\//,'/v1/')+url.search,maxRedirects:0});
      if(/\/drawers\/[^/]+\/orders\/[^/]+$/.test(url.pathname)){
        if(req.method()==='PUT'){
          holds.push(url.pathname);expect(res.status()).toBe(201);
          expect(req.postDataJSON()).toMatchObject({channel:'walk-up',tipCents:0,lines:[{itemId:'tea',variantId:'regular',quantity:1,modifierIds:[]}]});
          if(holdLoss){holdLoss=false;return route.abort();}
        }
        if(req.method()==='GET'){
          reads.push(url.pathname);expect(res.status()).toBe(200);
          if(readLoss){readLoss=false;return route.abort();}
          if(wrongRead){wrongRead=false;const wire=await res.json();return route.fulfill({response:res,json:{...wire,stationId:'foreign'}});}
          if(changedRead){changedRead=false;const wire=await res.json();return route.fulfill({response:res,json:{...wire,version:2,remainingCents:116}});}
        }
      }
      if(url.pathname.endsWith('/cash')&&req.method()==='POST'){
        cashWrites++;expect(res.status()).toBe(200);const wire=await res.json();
        expect(req.postDataJSON()).toMatchObject({expectedVersion:1,receivedCents:500});
        expect(wire).toMatchObject({receivedCents:500,appliedCents:216,remainingCents:0,changeCents:284});receiptId=wire.receiptId;
      }
      return route.fulfill({response:res});
    });
    await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
    await page.getByRole('textbox',{name:'Opening cash',exact:true}).fill('10.00');
    await page.getByRole('button',{name:'Open drawer'}).click();
    await expect(page.getByRole('button',{name:'Edit station menu'})).toHaveCount(0);
    const pad=page.getByRole('group',{name:'Menu tiles'}),draft=page.getByRole('region',{name:'Ticket draft'});
    const cash=draft.getByRole('button',{name:'Hold & take cash',exact:true});
    const pick=()=>pad.getByRole('button',{name:/Quick pick 7.*Synthetic tea/}).tap();
    await pick();await expect(cash).toBeEnabled();
    await cash.tap();
    await expect(page.getByRole('heading',{name:'Balance due $2.16'})).toBeFocused();
    await expect(page.getByRole('region',{name:'Open ticket'})).toContainText('Synthetic tea');
    await expect(page.getByLabel('Cash received')).toBeEmpty();
    expect(holds).toHaveLength(1);expect(reads).toEqual(holds);expect(cashWrites).toBe(0);
    const configuredTenders=page.getByRole('group',{name:'Quick cash tender'});
    await expect(configuredTenders.getByRole('button')).toHaveText(['Exact cash $2.16','$12.00','$5.00','$2.50']);
    await expect(page.getByText('Station-programmed cash shortcuts · revision 1.',{exact:false})).toBeVisible();
    await expect(page.getByLabel('Cash received')).toBeEmpty();
    await page.getByRole('button',{name:'$5.00',exact:true}).click();
    expect(cashWrites).toBe(0);
    await page.getByRole('button',{name:'Record cash',exact:true}).click();
    await expect.poll(()=>receiptId).toMatch(/^[a-f0-9-]{36}$/);
    await expect(page.getByRole('article',{name:'Receipt'})).toContainText('Receipt '+receiptId);
    await expect(page.getByText('Change due $2.84',{exact:true})).toBeVisible();expect(cashWrites).toBe(1);
    // A transport or wrong-scope exact read leaves the original durable hold and no tender controls.
    for(const failure of ['transport','scope']){
      await pick();if(failure==='transport')readLoss=true;else wrongRead=true;
      await cash.tap();
      await expect(page.getByText('Ticket held. Could not verify its current balance. Resume it from Held tickets before taking cash.')).toBeVisible();
      await expect(draft).toHaveCount(0);await expect(page.getByLabel('Cash received')).toHaveCount(0);expect(cashWrites).toBe(1);
      const latest=holds.at(-1)!;
      expect(reads.at(-1)).toBe(latest);
      const resume=page.getByRole('region',{name:'Held tickets'}).getByRole('button',{name:/Resume Synthetic tea/}).first();
      await resume.click();await expect(page.getByRole('heading',{name:'Balance due $2.16'})).toBeVisible();
      expect(reads.at(-1)).toBe(latest);
      await page.getByRole('button',{name:'Return to held tickets'}).click();
    }
    await pick();changedRead=true;await cash.tap();
    await expect(page.getByText('Ticket held, but its balance changed. Resume it from Held tickets before taking cash.')).toBeVisible();
    await expect(page.getByLabel('Cash received')).toHaveCount(0);expect(cashWrites).toBe(1);
    await pick();holdLoss=true;await cash.tap();
    await expect(draft.getByRole('button',{name:'Check original hold'})).toBeEnabled();
    await expect(cash).toHaveCount(0);await expect(page.getByLabel('Cash received')).toHaveCount(0);
    const finalHold=holds.at(-1)!;const countBefore=holds.length;
    await draft.getByRole('button',{name:'Check original hold'}).click();
    await expect(page.getByText('Original ticket confirmed in Held tickets. No cash was recorded.')).toBeVisible();
    expect(reads.at(-1)).toBe(finalHold);expect(holds).toHaveLength(countBefore);expect(cashWrites).toBe(1);
    expect(new Set(holds).size).toBe(5);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  }finally{
    if(server.exitCode===null){const exiting=once(server,'exit');server.kill('SIGTERM');await exiting;}
  }
});
