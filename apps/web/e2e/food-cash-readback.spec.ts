import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..'),origin='https://food-cash-readback.invalid';
test.use({hasTouch:true});
test('assigned cashier recovers committed installments read-only and retries only a verified absent original cash posting',async({page,context,request})=>{
  test.setTimeout(90_000);
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Register from './src/components/industry/FoodTruckRegister';import {setActiveTenantId} from '@/lib/auth';
    const tenant=document.documentElement.dataset.tenant;setActiveTenantId(tenant);
    createRoot(document.getElementById('root')).render(<Register tenantId={tenant} canWrite={true} canManage={false}/>);
  `},bundle:true,write:false,outfile:'food-cash-readback.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')}});
  const server=spawn(process.execPath,['--import','tsx','test/fixtures/serve-food-register-browser.ts','--cash-readback'],{
    cwd:resolve(web,'../api'),env:process.env,stdio:['ignore','pipe','pipe']});
  try{
    const fixture=await new Promise<{url:string;tenant:string;session:string;cookieName:string;station:string;managerSession:string;foreignTenant:string;foreignSession:string}>((ready,reject)=>{
      const stdout=createInterface({input:server.stdout!});let errors='';
      server.stderr?.on('data',data=>{errors+=String(data);});server.once('error',reject);
      server.once('exit',code=>reject(new Error('Fixture exited '+code+': '+errors.slice(-1500))));
      stdout.on('line',line=>{if(line.startsWith('register-fixture-ready '))ready(JSON.parse(line.slice('register-fixture-ready '.length)));});
    });
    expect(new URL(fixture.url).hostname).toBe('127.0.0.1');
    await context.addCookies([{name:fixture.cookieName,value:fixture.session,url:origin,httpOnly:true,secure:true,sameSite:'Lax'}]);
    await page.setViewportSize({width:390,height:844});
    const writes:{path:string;body:{operationId:string;receivedCents:number;expectedVersion:number};committed:boolean}[]=[];
    const reads:string[]=[];
    let loss:'committed'|'absent'|null='committed',badRead=false,badOrder=false,checkOrder=false,receiptId='';
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin!==origin)return route.abort();
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html data-tenant="${fixture.tenant}"><meta name="viewport" content="width=device-width"><div id="root"></div>`});
      if(!url.pathname.startsWith('/api/modules/food-truck-ops/'))return route.abort();
      const cash=url.pathname.endsWith('/cash')&&req.method()==='POST';
      if(cash&&loss==='absent'){writes.push({path:url.pathname,body:req.postDataJSON(),committed:false});loss=null;return route.abort();}
      const res=await route.fetch({url:fixture.url+url.pathname.replace(/^\/api\//,'/v1/')+url.search,maxRedirects:0});
      if(cash){
        expect(res.status()).toBe(200);const result=await res.json();
        writes.push({path:url.pathname,body:req.postDataJSON(),committed:true});if(result.receiptId)receiptId=result.receiptId;
        if(loss==='committed'){loss=null;return route.abort();}
      }
      if(/\/cash\/[^/]+$/.test(url.pathname)&&req.method()==='GET'){
        reads.push(url.pathname);expect(res.status()).toBe(200);const result=await res.json();
        if(badRead){badRead=false;return route.fulfill({response:res,json:{...result,operationId:'wrong-reference'}});}
        if(result.state==='recorded'&&result.result.remainingCents>0)checkOrder=true;
      }
      if(checkOrder&&/\/drawers\/[^/]+\/orders\/[^/]+$/.test(url.pathname)&&req.method()==='GET'){
        checkOrder=false;
        if(badOrder){badOrder=false;const wire=await res.json();return route.fulfill({response:res,json:{...wire,version:wire.version+1}});}
      }
      return route.fulfill({response:res});
    });
    const open=async()=>{await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});};
    await open();
    await page.getByRole('textbox',{name:'Opening cash',exact:true}).fill('10.00');await page.getByRole('button',{name:'Open drawer'}).click();
    const createTicket=async()=>{
      await page.getByRole('group',{name:'Menu tiles'}).getByRole('button',{name:/Quick pick 7.*Synthetic tea/}).tap();
      await page.getByRole('button',{name:'Hold ticket',exact:true}).click();
      await page.getByRole('region',{name:'Held tickets'}).getByRole('button',{name:/Resume Synthetic tea/}).first().click();
      await expect(page.getByRole('heading',{name:'Balance due $2.16'})).toBeVisible();
    };
    const cash=async(amount:string)=>{await page.getByLabel('Cash received').fill(amount);await page.getByRole('button',{name:'Record cash',exact:true}).click();};
    const read=()=>page.getByRole('button',{name:'Check original cash result'}).click();
    await createTicket();await cash('1.00');
    await expect(page.getByRole('button',{name:'Check original cash result'})).toBeEnabled();
    expect(writes).toHaveLength(1);
    const originalPath=writes[0].path+'/'+writes[0].body.operationId;
    const get=async(path:string,session:string,tenant:string)=>{
      const res=await request.get(fixture.url+path.replace(/^\/api\//,'/v1/'),{headers:{cookie:fixture.cookieName+'='+session,'x-tenant-id':tenant}});
      return {status:res.status(),wire:await res.json(),cache:res.headers()['cache-control']};
    };
    const recorded=await get(originalPath,fixture.session,fixture.tenant);
    expect(recorded.status).toBe(200);expect(recorded.cache).toBe('no-store');
    expect(recorded.wire).toMatchObject({state:'recorded',stationId:fixture.station,result:{version:2,receivedCents:100,appliedCents:100,remainingCents:116,receiptId:null}});
    expect((await get(originalPath,fixture.managerSession,fixture.tenant)).status).toBe(404);
    expect((await get(originalPath,fixture.foreignSession,fixture.foreignTenant)).status).toBe(404);
    const absent=await get(writes[0].path+'/unused-reference',fixture.session,fixture.tenant);
    expect(absent.wire).toMatchObject({state:'absent',version:2,remainingCents:116,drawerOpen:true});
    await open();await expect(page.getByLabel('Cash received')).toHaveCount(0);
    badRead=true;await read();await expect(page.getByRole('alert').filter({hasText:'Could not verify this exact cash result'})).toBeVisible();
    badOrder=true;await read();await expect(page.getByRole('alert').filter({hasText:'ticket no longer matches'})).toBeVisible();
    await expect(page.getByLabel('Cash received')).toHaveCount(0);expect(writes).toHaveLength(1);
    await read();await expect(page.getByRole('heading',{name:'Balance due $1.16'})).toBeVisible();
    await expect(page.getByLabel('Cash received')).toBeEmpty();expect(writes).toHaveLength(1);
    loss='committed';await cash('2.00');await expect(page.getByRole('button',{name:'Check original cash result'})).toBeEnabled();
    await open();await read();await expect(page.getByRole('article',{name:'Receipt'})).toContainText(receiptId);
    await expect(page.getByText('Change due $0.84',{exact:true})).toBeVisible();expect(writes).toHaveLength(2);
    const final=await get(writes[1].path+'/'+writes[1].body.operationId,fixture.session,fixture.tenant);
    expect(final.wire).toMatchObject({state:'recorded',result:{version:3,remainingCents:0,receiptId}});
    // An actual absent reference leaves cash and close blocked until the
    // cashier explicitly elects to post the exact previously received amount.
    await createTicket();loss='absent';await cash('3.00');await expect(page.getByRole('button',{name:'Check original cash result'})).toBeEnabled();
    await open();await expect(page.getByRole('button',{name:/Retry original cash posting/})).toHaveCount(0);
    await read();await expect(page.getByText(/No matching posting is recorded at this check/)).toBeVisible();
    expect(writes).toHaveLength(3);await expect(page.getByLabel('Cash received')).toHaveCount(0);
    await expect(page.getByRole('form',{name:'Blind cash count'})).toHaveCount(0);
    await page.getByRole('button',{name:'Retry original cash posting $3.00'}).click();
    await expect(page.getByText('Change due $0.84',{exact:true})).toBeVisible();
    expect(writes).toHaveLength(4);expect(writes[3].body).toEqual(writes[2].body);expect(writes[3].path).toBe(writes[2].path);
    const retry=await get(writes[3].path+'/'+writes[3].body.operationId,fixture.session,fixture.tenant);
    expect(retry.wire).toMatchObject({state:'recorded',result:{version:2,remainingCents:0,receiptId}});
    expect(reads.length).toBeGreaterThanOrEqual(6);
    // Same native cashier action, with an exact-cent plan that advances only
    // after a verified installment and retires when actual cash differs.
    await createTicket();await page.getByText('Split remaining cash balance',{exact:true}).click();
    const split=page.getByRole('region',{name:'Cash share planning'});
    await split.getByLabel('Number of remaining shares').selectOption('5');
    await expect(split.getByText('Proposed installments: $0.44 + $0.43 + $0.43 + $0.43 + $0.43 = $2.16. Extra cents go to the first shares.')).toBeVisible();
    await split.getByRole('button',{name:'Plan exact cash shares'}).click();await split.getByRole('button',{name:'Use next planned cash amount'}).click();
    await expect(page.getByLabel('Cash received')).toHaveValue('0.44');expect(writes).toHaveLength(4);
    await page.getByRole('button',{name:'Record cash',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Balance due $1.72'})).toBeVisible();await expect(split.getByText('Next planned installment 2 of 5: $0.43')).toBeVisible();
    await cash('0.50');await expect(page.getByRole('heading',{name:'Balance due $1.22'})).toBeVisible();await expect(split.getByText(/verified ticket balance or actual installment changed/)).toBeVisible();
    await split.getByLabel('Number of remaining shares').selectOption('2');await split.getByRole('button',{name:'Plan exact cash shares'}).click();await split.getByRole('button',{name:'Use next planned cash amount'}).click();await page.getByRole('button',{name:'Record cash',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Balance due $0.61'})).toBeVisible();await expect(split.getByText('Next planned installment 2 of 2: $0.61')).toBeVisible();
    await split.getByRole('button',{name:'Use next planned cash amount'}).click();await page.getByRole('button',{name:'Record cash',exact:true}).click();await expect.poll(()=>writes.length).toBe(8);await expect(page.getByRole('article',{name:'Receipt'})).toContainText(receiptId);
    expect(writes.slice(4).map(w=>w.body.receivedCents)).toEqual([44,50,61,61]);expect(writes.slice(4).every(w=>w.committed)).toBe(true);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  }finally{
    if(server.exitCode===null){const exited=once(server,'exit');server.kill('SIGTERM');await exited;}
  }
});
