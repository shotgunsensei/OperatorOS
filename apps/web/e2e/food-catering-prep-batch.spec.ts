import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';

const web=resolve(import.meta.dirname,'..'),origin='https://food-catering-batch.invalid';
test.use({hasTouch:true});
test('signed manager records multiple physical prep counts atomically and recovers exact batch after reload',async({page,context,request})=>{
  test.setTimeout(90_000);
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Readiness from './src/components/industry/FoodTruckCateringReadiness';import {setActiveTenantId} from '@/lib/auth';
    const {tenant,inquiry,quote}=document.documentElement.dataset;setActiveTenantId(tenant);
    createRoot(document.getElementById('root')).render(<Readiness tenant={tenant} inquiry={inquiry} quote={quote}/>);
  `},bundle:true,write:false,outfile:'catering-batch.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')}});
  const server=spawn(process.execPath,['--import','tsx','test/fixtures/serve-food-catering-prep-batch-browser.ts'],{
    cwd:resolve(web,'../api'),env:process.env,stdio:['ignore','pipe','pipe','ipc']});
  try{
    const f=await new Promise<{url:string;tenant:string;session:string;cookieName:string;inquiry:string;quote:string;clerkSession:string;managerSession:string;foreignSession:string;foreignTenant:string}>((ready,reject)=>{
      const stdout=createInterface({input:server.stdout!});let errors='';server.stderr?.on('data',data=>{errors+=String(data);});
      server.once('error',reject);server.once('exit',code=>reject(new Error('Fixture exited '+code+': '+errors.slice(-1500))));
      stdout.on('line',line=>{if(line.startsWith('catering-batch-ready '))ready(JSON.parse(line.slice('catering-batch-ready '.length)));});
    });
    expect(new URL(f.url).hostname).toBe('127.0.0.1');
    await context.addCookies([{name:f.cookieName,value:f.session,url:origin,httpOnly:true,secure:true,sameSite:'Lax'}]);
    const path='/api/modules/food-truck-ops/register/catering/'+f.inquiry+'/quotes/'+f.quote+'/prep-readiness';
    type Line={lineNo:number;revision:number;planned:number;ready:number};
    const writes:{url:string;body:{lines:Line[]};status:number;receipt:any}[]=[];
    let lose=true,misread=false;
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin!==origin)return route.abort();
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html data-tenant="${f.tenant}" data-inquiry="${f.inquiry}" data-quote="${f.quote}"><meta name="viewport" content="width=device-width"><div id="root"></div>`});
      if(!url.pathname.startsWith(path))return route.abort();
      const response=await route.fetch({url:f.url+url.pathname.replace(/^\/api\//,'/v1/')+url.search,maxRedirects:0});
      if(req.method()==='PUT'&&url.pathname.includes('/measured-batch/')){
        const receipt=await response.json();writes.push({url:url.pathname,body:req.postDataJSON(),status:response.status(),receipt});
        if(lose){lose=false;return route.abort();}
        if(misread){misread=false;return route.fulfill({response,json:{...receipt,quoteId:'wrong'}});}
      }
      return route.fulfill({response});
    });
    const open=async()=>{await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});};
    await page.setViewportSize({width:390,height:844});await open();await page.getByRole('button',{name:'Load prep readiness'}).tap();
    await page.getByRole('button',{name:'Count multiple prep lines'}).tap();
    const batch=page.getByRole('region',{name:'Measured catering prep batch'}),submit=batch.getByRole('button',{name:/Record selected counted lines together/});
    for(const n of [1,2,3])await expect(batch.getByLabel('Ready portions for line '+n)).toBeEmpty();
    await batch.getByRole('button',{name:'Counted all 12 ready for line 1'}).tap();await expect(batch.getByLabel('Ready portions for line 1')).toHaveValue('12');await batch.getByRole('button',{name:'Go to next uncounted prep line'}).tap();await expect(batch.getByLabel('Ready portions for line 2')).toBeFocused();await expect(submit).toBeDisabled();
    await batch.getByLabel('Ready portions for line 2').fill('5');await expect(submit).toBeDisabled();
    await batch.getByRole('button',{name:'Observed zero for line 2'}).tap();await expect(batch.getByLabel('Ready portions for line 2')).toHaveValue('0');await expect(submit).toBeEnabled();await expect(batch.getByLabel('Ready portions for line 3')).toBeEmpty();
    await expect(batch.getByText('0 ready · 4 missing',{exact:true})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    await submit.tap();await expect(batch.getByRole('button',{name:'Retry original counted batch'})).toBeEnabled();
    expect(writes).toHaveLength(1);expect(writes[0].status).toBe(201);
    expect(writes[0].body.lines).toEqual([{lineNo:1,revision:1,planned:12,ready:12},{lineNo:2,revision:0,planned:4,ready:0}]);
    await expect(page.getByRole('button',{name:'Load prep readiness'}).or(page.getByRole('button',{name:'Refresh prep readiness'}))).toBeDisabled();

    const read=async(url:string,body:{lines:Line[]},session=f.session,tenant=f.tenant)=>{
      const response=await request.put(f.url+url.replace(/^\/api\//,'/v1/'),{headers:{cookie:f.cookieName+'='+session,'x-tenant-id':tenant},data:body});
      expect(response.headers()['cache-control']).toBe('no-store');return {status:response.status(),receipt:await response.json()};
    };
    const original=writes[0];
    expect((await read(original.url,original.body,f.clerkSession)).status).toBe(403);
    expect((await read(original.url,original.body,f.foreignSession,f.foreignTenant)).status).toBe(404);
    expect((await read(original.url,original.body,f.managerSession)).status).toBe(409);
    expect((await read(original.url,{lines:[original.body.lines[0],{...original.body.lines[1],ready:1}]})).status).toBe(409);
    expect((await read(path+'/measured-batch/'+randomUUID(),{lines:[{lineNo:1,revision:1,planned:12,ready:8},{lineNo:3,revision:0,planned:1,ready:1}]})).status).toBe(409);
    expect((await read(path.replace(f.quote,randomUUID())+'/measured-batch/'+randomUUID(),original.body)).status).toBe(404);
    await open();await expect(batch.getByRole('button',{name:'Retry original counted batch'})).toBeEnabled();
    misread=true;await batch.getByRole('button',{name:'Retry original counted batch'}).tap();
    await expect(batch.getByRole('alert')).toContainText('Could not verify the exact count receipt');
    await expect(batch.getByRole('button',{name:'Retry original counted batch'})).toBeEnabled();
    await batch.getByRole('button',{name:'Retry original counted batch'}).tap();
    await expect(batch.getByText('All selected measured counts recorded. No work was dispatched.')).toBeVisible();
    expect(writes).toHaveLength(3);expect(writes.map(w=>w.status)).toEqual([201,200,200]);
    expect(writes[1]).toMatchObject({url:original.url,body:original.body,receipt:original.receipt});
    expect(writes[2]).toMatchObject({url:original.url,body:original.body,receipt:original.receipt});
    await expect(page.getByRole('article',{name:'Soup & bread prep readiness'})).toContainText('Ready · Revision 2');
    await expect(page.getByRole('article',{name:'Tea prep readiness'})).toContainText('Shortage: 4 missing · Revision 1');
    await expect(page.getByRole('article',{name:'Included labels prep readiness'})).toContainText('Needs review');
    await page.setViewportSize({width:1280,height:800});await batch.getByText('Verified counted batch receipt').click();
    await expect(batch.getByText('Line #1: 12 ready · 0 missing · revision 2')).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    const verification=once(server,'message');server.send('verify');expect((await verification)[0]).toEqual({verified:true});
  }finally{
    if(server.exitCode===null&&server.connected){const done=once(server,'exit');server.send('shutdown');await done;}
  }
});
