import {test,expect,type BrowserContext,type Page} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';

const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
const {build}=req('esbuild') as typeof import('esbuild');
const origin='https://food-discount-request.invalid';
type Fixture={url:string;tenant:string;station:string;session:string;managerSession:string;cookieName:string;foreignSession:string;foreignTenant:string};

test('cashier requests, separate manager declines then approves exact discount, original receipt remains correct',async({browser})=>{
  const compiled=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Register from './src/components/industry/FoodTruckRegister';
    import {setActiveTenantId} from '@/lib/auth';
    const tenant=document.documentElement.dataset.tenant;setActiveTenantId(tenant);
    createRoot(document.getElementById('root')).render(<Register tenantId={tenant} canWrite={true} canManage={document.documentElement.dataset.manager==='yes'}/>);
  `},bundle:true,write:false,outfile:'food-discount-request.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  const server=spawn(process.execPath,['--import','tsx','test/fixtures/serve-food-register-browser.ts','--cash-readback'],{cwd:resolve(web,'../api'),env:process.env,stdio:['ignore','pipe','pipe']});
  const contexts:BrowserContext[]=[];
  try{
    const fixture=await new Promise<Fixture>((ready,reject)=>{
      let errors='';server.stderr?.on('data',data=>{errors+=String(data);});
      server.once('error',reject);server.once('exit',code=>reject(new Error('Fixture exited '+code+': '+errors.slice(-2000))));
      createInterface({input:server.stdout!}).on('line',line=>{
        if(line.startsWith('register-fixture-ready '))ready(JSON.parse(line.slice('register-fixture-ready '.length)));
      });
    });
    expect(new URL(fixture.url).hostname).toBe('127.0.0.1');
    async function open(page:Page){await page.goto(origin);await page.addScriptTag({content:compiled.outputFiles[0].text});}
    async function makePage(manager:boolean,width:number){
      const ctx=await browser.newContext({viewport:{width,height:844}});contexts.push(ctx);
      await ctx.addCookies([{name:fixture.cookieName,value:manager?fixture.managerSession:fixture.session,url:origin,httpOnly:true,secure:true,sameSite:'Lax'}]);
      const page=await ctx.newPage();page.setDefaultTimeout(10_000);
      await page.route('**/*',async route=>{
        const request=route.request(),url=new URL(request.url());if(url.origin!==origin)return route.abort();
        if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html data-tenant="${fixture.tenant}" data-manager="${manager?'yes':'no'}"><meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:12px;background:#161a24;color:#fff;font:16px system-ui"><main id="root"></main></body></html>`});
        if(!url.pathname.startsWith('/api/modules/food-truck-ops/'))return route.abort();
        return route.fulfill({response:await route.fetch({url:fixture.url+url.pathname.replace(/^\/api\//,'/v1/')+url.search,maxRedirects:0})});
      });
      await open(page);return page;
    }
    const cashier=await makePage(false,390);
    await cashier.getByRole('textbox',{name:'Opening cash',exact:true}).fill('50.00');
    await cashier.getByRole('button',{name:'Open drawer'}).click();
    await cashier.getByRole('group',{name:'Menu tiles'}).getByRole('button',{name:/Quick pick 7.*Synthetic tea/}).click();
    await cashier.getByRole('button',{name:'Hold ticket',exact:true}).click();
    await cashier.getByRole('button',{name:/Resume Synthetic tea/}).click();
    await expect(cashier.getByRole('heading',{name:'Balance due $2.16'})).toBeVisible();
    await cashier.getByText('Request manager discount',{exact:true}).click();
    let request=cashier.getByRole('region',{name:'Cashier discount request'});
    await request.getByRole('button',{name:'Check for existing request'}).click();
    const send=async(amount:string,reason:string)=>{
      await request.getByLabel('Requested discount amount').fill(amount);
      await request.getByLabel('Discount request reason').fill(reason);
      const wire=cashier.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/discount-request/'));
      await request.getByRole('button',{name:'Send discount request'}).click();
      const response=await wire;expect(response.status()).toBe(201);return response.json();
    };
    const first=await send('0.50','First customer request');
    await expect(request).toContainText('Requested $0.50 on original $2.16');
    await expect(cashier.getByRole('heading',{name:'Balance due $2.16'})).toBeVisible();
    const mgr=await makePage(true,390);await mgr.getByText('Manager discounts',{exact:true}).click();
    const desk=mgr.getByRole('region',{name:'Manager discounts'});
    await desk.getByRole('button',{name:'Find eligible unpaid tickets'}).click();
    await desk.getByLabel('Unpaid ticket').selectOption(first.orderId);
    const review=desk.getByRole('region',{name:'Review cashier discount request'});
    await expect(review).toContainText('First customer request');
    await review.getByLabel('Decline reason').fill('Not eligible for first discount');
    await review.getByRole('button',{name:'Decline discount request'}).click();
    await expect(review).toHaveCount(0);
    await request.getByRole('button',{name:'Refresh request status'}).click();
    await expect(request).toContainText('Not eligible for first discount');
    const second=await send('0.75','Approved customer service correction');
    expect(second.id).not.toBe(first.id);
    expect(second.orderId).toBe(first.orderId);
    const path='/api/modules/food-truck-ops/register/drawers/'+second.drawerId+'/orders/'+second.orderId+'/discount/'+second.id;
    const approval={amountCents:second.amountCents,expectedVersion:second.expectedVersion,reason:second.reason,requestId:second.id};
    const put=(page:Page,url:string,body:object)=>page.evaluate(async({url,body,tenant})=>fetch(url,{method:'PUT',headers:{'Content-Type':'application/json','x-tenant-id':tenant},body:JSON.stringify(body)}).then(r=>r.status),{url,body,tenant:fixture.tenant});
    expect(await put(cashier,path,approval)).toBe(403);
    expect(await put(mgr,path,{...approval,amountCents:60})).toBe(409);
    const direct={amountCents:60,expectedVersion:second.expectedVersion,reason:'Bypass review'};
    expect(await put(mgr,path.replace(second.id,crypto.randomUUID()),direct)).toBe(409);
    await desk.getByRole('button',{name:'Refresh unpaid tickets'}).click();
    await desk.getByLabel('Unpaid ticket').selectOption(second.orderId);
    await expect(review).toContainText('Approved customer service correction');
    await desk.getByRole('button',{name:'Approve requested discount'}).click();
    await expect(desk.getByRole('status')).toContainText('Discount approved: $0.75');
    // Reopen the original ticket in a fresh render, then fetch its exact approved request.
    await request.getByRole('button',{name:'Refresh request status'}).click();
    await expect(request).toContainText('approved');
    await request.getByRole('button',{name:'Refresh approved ticket price'}).click();
    await expect(cashier.getByRole('heading',{name:'Balance due $1.35'})).toBeVisible();
    await expect(cashier.getByText(/Manager discount.*Verified adjusted total may be paid in cash installments/)).toBeVisible();
    await cashier.getByLabel('Cash received').fill('2.00');
    const payment=cashier.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/cash'));
    await cashier.getByRole('button',{name:'Record cash',exact:true}).click();
    const posted=await payment;expect(posted.status()).toBe(200);
    const value=await posted.json();expect(value.remainingCents).toBe(0);
    const receipt=cashier.getByRole('article',{name:'Receipt',exact:true});
    await expect(receipt).toContainText('$1.35');await expect(receipt).toContainText('$0.65');
    const original=await cashier.evaluate(async({tenant,drawer,id})=>fetch('/api/modules/food-truck-ops/register/drawers/'+drawer+'/receipts/'+id,{headers:{'x-tenant-id':tenant}}).then(r=>r.json()),{tenant:fixture.tenant,drawer:second.drawerId,id:value.receiptId});
    expect(original.quote).toMatchObject({discountRequestId:second.id,discountCents:75,taxCents:10,totalCents:135});
    expect(original.tenders).toHaveLength(1);
    const stationRoot='/api/modules/food-truck-ops/register/stations/'+fixture.station;
    const menu=await cashier.evaluate(async({url,tenant})=>fetch(url,{headers:{'x-tenant-id':tenant}}).then(r=>r.json()),{url:stationRoot+'/menus/active',tenant:fixture.tenant});
    const compOrder=crypto.randomUUID(),orderPath='/api/modules/food-truck-ops/register/drawers/'+second.drawerId+'/orders/'+compOrder;
    const originalHeld=await put(cashier,orderPath,{expectedMenuId:menu.id,channel:'walk-up',note:'',tipCents:0,lines:[
      {itemId:'tea',variantId:'regular',quantity:1,modifierIds:[]},{itemId:'taco',variantId:'regular',quantity:1,modifierIds:['beans']}]});
    expect(originalHeld).toBe(201);
    await open(cashier);await cashier.getByRole('button',{name:/Resume Synthetic tea/}).click();
    await expect(cashier.getByRole('heading',{name:'Balance due $7.83'})).toBeVisible();
    await cashier.getByText('Request manager discount',{exact:true}).click();request=cashier.getByRole('region',{name:'Cashier discount request'});
    await request.getByRole('button',{name:'Check for existing request'}).click();
    await request.getByLabel('Request type').selectOption('comp');
    await request.getByLabel('Requested comp item').selectOption('1');
    await request.getByLabel('Discount request reason').fill('Manager review of incorrect taco');
    const compSent=cashier.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/discount-request/'));
    await request.getByRole('button',{name:'Send item comp request'}).click();
    const compResponse=await compSent;expect(compResponse.status()).toBe(201);const comp=await compResponse.json();
    expect(comp).toMatchObject({orderId:compOrder,compLineIndex:1,compLineName:'Taco combo',amountCents:525,totalCents:783});
    expect(await put(mgr,orderPath+'/discount/'+comp.id,{requestId:comp.id,expectedVersion:comp.expectedVersion,reason:comp.reason,compLineIndex:0})).toBe(409);
    expect(await put(mgr,orderPath+'/discount/'+comp.id,{requestId:comp.id,expectedVersion:comp.expectedVersion,reason:comp.reason,amountCents:300})).toBe(409);
    expect(await put(mgr,orderPath+'/discount/'+comp.id,{requestId:comp.id,expectedVersion:comp.expectedVersion,reason:comp.reason,compLineIndex:1,expectedActorId:crypto.randomUUID()})).toBe(404);
    await mgr.getByText('Pending cashier discount and comp requests',{exact:true}).click();
    const stationCompQueue=mgr.getByRole('region',{name:'Manager station discount request queue'});
    await stationCompQueue.getByRole('button',{name:'Load pending discount requests'}).click();
    const currentComp=stationCompQueue.getByRole('article').filter({hasText:'Manager review of incorrect taco'});
    await currentComp.getByRole('button',{name:/Review approval for/}).click();
    const exactComp=stationCompQueue.getByRole('region',{name:'Exact cashier discount approval'});
    await expect(exactComp).toContainText('Taco combo');
    await expect(exactComp.getByRole('button',{name:'Approve exact cashier request'})).toBeDisabled();
    await exactComp.getByLabel(/I reviewed this exact unpaid request/).check();
    let approvedComp:unknown;
    await mgr.route('**/discount/'+comp.id,async route=>{const res=await route.fetch({url:fixture.url+new URL(route.request().url()).pathname.replace(/^\/api\//,'/v1/'),maxRedirects:0});expect(res.status()).toBe(201);approvedComp=await res.json();await route.abort();},{times:1});
    await exactComp.getByRole('button',{name:'Approve exact cashier request'}).click();
    await expect(stationCompQueue.getByRole('button',{name:'Check original manager discount approval'})).toBeVisible();
    await expect.poll(()=>approvedComp).toBeTruthy();
    await open(mgr);
    const readComp=mgr.waitForResponse(r=>r.request().method()==='GET'&&r.url().endsWith('/orders/'+compOrder+'/discount'));
    await stationCompQueue.getByRole('button',{name:'Check original manager discount approval'}).click();
    const readback=await readComp;expect(readback.status()).toBe(200);expect(await readback.json()).toEqual(approvedComp);
    await expect(stationCompQueue).toContainText('Comp approved: $5.25');
    await request.getByRole('button',{name:'Refresh request status'}).click();await expect(request).toContainText('approved');
    await request.getByRole('button',{name:'Refresh approved ticket price'}).click();await expect(cashier.getByRole('heading',{name:'Balance due $2.16'})).toBeVisible();
    await cashier.getByLabel('Cash received').fill('3.00');
    const compPayment=cashier.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/cash'));
    await cashier.getByRole('button',{name:'Record cash',exact:true}).click();const compPaid=await (await compPayment).json();
    const compReceipt=await cashier.evaluate(async({tenant,drawer,id})=>fetch('/api/modules/food-truck-ops/register/drawers/'+drawer+'/receipts/'+id,{headers:{'x-tenant-id':tenant}}).then(r=>r.json()),{tenant:fixture.tenant,drawer:second.drawerId,id:compPaid.receiptId});
    expect(compReceipt.quote).toMatchObject({discountRequestId:comp.id,compLineIndex:1,discountCents:525,totalCents:216,taxCents:16});
    expect(compReceipt.tenders).toHaveLength(1);
    const voidOrder=crypto.randomUUID(),voidPath='/api/modules/food-truck-ops/register/drawers/'+second.drawerId+'/orders/'+voidOrder;
    expect(await put(cashier,voidPath,{expectedMenuId:menu.id,channel:'walk-up',note:'',tipCents:0,lines:[{itemId:'tea',variantId:'regular',quantity:1,modifierIds:[]}]})).toBe(201);
    await open(cashier);await cashier.getByRole('button',{name:/Resume Synthetic tea/}).click();
    await cashier.getByText('Request manager void',{exact:true}).click();const voidDesk=cashier.getByRole('region',{name:'Cashier void request'});
    await voidDesk.getByRole('button',{name:'Check existing void request'}).click();
    await voidDesk.getByLabel('Void request reason').fill('Customer cancelled before tender');
    const voidSent=cashier.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/void-request/'));
    await voidDesk.getByRole('button',{name:'Send manager void request'}).click();const voidResponse=await voidSent;expect(voidResponse.status()).toBe(201);const vr=await voidResponse.json();
    expect(vr).toMatchObject({orderId:voidOrder,status:'pending',totalCents:216});
    expect(await put(cashier,voidPath.replace('/orders/'+voidOrder,'')+'/void-requests/'+vr.id,{basis:vr.basis,outcome:'approve',reason:'Unauthorized'})).toBe(403);
    const decisionPath=voidPath.replace('/orders/'+voidOrder,'')+'/void-requests/'+vr.id;
    expect(await put(mgr,decisionPath,{basis:'0'.repeat(64),outcome:'approve',reason:'Stale approval'})).toBe(409);
    await mgr.getByText('Manager unpaid void requests',{exact:true}).click();const managerVoid=mgr.getByRole('region',{name:'Manager unpaid void requests'});
    await managerVoid.getByRole('button',{name:'Load cashier void requests'}).click();
    await managerVoid.getByLabel('Cashier void request').selectOption(vr.id);
    await managerVoid.getByLabel('Manager void decision reason').fill('Verified unpaid cancelled ticket');
    const voidApproved=mgr.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/void-requests/'));
    await managerVoid.getByRole('button',{name:'Approve whole unpaid void'}).click();
    const managerResponse=await voidApproved;expect(managerResponse.status()).toBe(201);const managerReceipt=await managerResponse.json();
    expect(managerReceipt).toMatchObject({status:'approved',voidReceipt:{orderId:voidOrder,version:2,reason:'Verified unpaid cancelled ticket'}});
    expect(await put(mgr,decisionPath,{basis:vr.basis,outcome:'approve',reason:'Verified unpaid cancelled ticket'})).toBe(200);
    await voidDesk.getByRole('button',{name:'Refresh void request status'}).click();await expect(voidDesk).toContainText('approved');
    await voidDesk.getByRole('button',{name:'Refresh approved voided ticket'}).click();
    await expect(cashier.getByRole('heading',{name:'Balance due $2.16'})).toHaveCount(0);
    const voided=await cashier.evaluate(async({url,tenant})=>fetch(url,{headers:{'x-tenant-id':tenant}}).then(r=>r.json()),{url:voidPath,tenant:fixture.tenant});
    expect(voided).toMatchObject({version:2,remainingCents:216});expect(voided.voidedAt).toBeTruthy();
    // The cashier opens the paid receipt. The separate manager discovers
    // the actual request from the current truck queue without a receipt ID.
    await open(cashier);await cashier.getByText('Shift history and receipt lookup',{exact:true}).click();
    await cashier.getByLabel('Receipt or order ID').fill(compPaid.receiptId);
    await cashier.getByRole('button',{name:'Find original receipt'}).click();
    await cashier.getByText('Cashier refund request and manager decision',{exact:true}).click();
    await open(mgr);
    const requester=cashier.getByRole('region',{name:'Cashier refund request and manager decision'});
    await requester.getByRole('button',{name:'Review cash refund request'}).click();
    await requester.getByLabel('Requested refund amount ($)',{exact:true}).fill('0.50');
    await requester.getByLabel('Cashier refund request reason').fill('Verified returned drink');
    await requester.getByRole('button',{name:'Send manager cash refund request'}).click();
    await expect(requester).toContainText('Request saved. No cash changed.');
    await mgr.getByText('Pending cashier refund requests',{exact:true}).click();
    const managerQueue=mgr.getByRole('region',{name:'Manager refund request queue'});
    await managerQueue.getByRole('button',{name:'Load pending refund requests'}).click();
    const queued=managerQueue.getByRole('article').filter({hasText:'Verified returned drink'});
    await expect(queued).toContainText('$0.50 requested');await expect(queued).toContainText('Current open drawer and exact receipt');
    await queued.getByRole('button',{name:/Review refund decision/}).click();
    await managerQueue.getByText('Cashier refund request and manager decision',{exact:true}).click();
    const reviewer=managerQueue.getByRole('region',{name:'Cashier refund request and manager decision'});
    await reviewer.getByRole('button',{name:'Review cash refund request'}).click();
    await expect(reviewer).toContainText('status pending');
    await reviewer.getByLabel('Manager cash refund decision reason').fill('Personally witnessed fifty cents returned');
    await reviewer.getByLabel(/I independently verified and physically returned/).check();
    let requestReceipt:unknown;
    await mgr.route('**/cash-refund-request/*/decision',async route=>{
      const response=await route.fetch({url:fixture.url+new URL(route.request().url()).pathname.replace(/^\/api\//,'/v1/'),maxRedirects:0});
      expect(response.status()).toBe(201);requestReceipt=await response.json();await route.abort();
    },{times:1});
    await reviewer.getByRole('button',{name:'Record verified requested cash refund'}).click();
    await expect(reviewer.getByRole('button',{name:'Retry original refund request or decision'})).toBeVisible();
    await expect(managerQueue.getByRole('button',{name:'Refresh pending refund requests'})).toBeDisabled();
    await expect(managerQueue.getByRole('button',{name:'Return to pending refunds without recording'})).toBeDisabled();
    // The native result committed and the request disappeared from the pending
    // queue, but the exact station/drawer/receipt decision survives reload.
    await open(mgr);
    await expect(managerQueue.getByRole('region',{name:'Exact selected refund decision'})).toBeVisible();
    await managerQueue.getByText('Cashier refund request and manager decision',{exact:true}).click();
    await expect(reviewer.getByRole('button',{name:'Retry original refund request or decision'})).toBeVisible();
    await expect(reviewer.getByRole('button',{name:'Record verified requested cash refund'})).toHaveCount(0);
    let recoveryWrites=0;
    await mgr.route('**/cash-refund-request/*/decision',async route=>{recoveryWrites++;await route.continue();});
    const refundRead=mgr.waitForResponse(r=>r.request().method()==='GET'&&r.url().includes('/cash-refund-request/')&&r.url().includes('kind=decision'));
    await reviewer.getByRole('button',{name:'Check original refund request or decision'}).click();
    const refundReadback=await refundRead;expect(refundReadback.status()).toBe(200);expect((await refundReadback.json()).request).toEqual(requestReceipt);expect(recoveryWrites).toBe(0);await mgr.unroute('**/cash-refund-request/*/decision');
    await expect(managerQueue).toContainText('No pending refund requests for this truck.');
    await requester.getByRole('button',{name:'Review cash refund request'}).click();
    await expect(requester).toContainText('Native refund recorded $0.50');
    // A cashier's unresolved request can become stale when a native ticket is
    // paid. An independent manager must find and decline it without repricing.
    const staleOrder=crypto.randomUUID(),stalePath='/api/modules/food-truck-ops/register/drawers/'+second.drawerId+'/orders/'+staleOrder;
    expect(await put(cashier,stalePath,{expectedMenuId:menu.id,channel:'walk-up',note:'',tipCents:0,lines:[{itemId:'tea',variantId:'regular',quantity:1,modifierIds:[]}]})).toBe(201);
    await open(cashier);await cashier.getByRole('button',{name:/Resume Synthetic tea/}).click();await cashier.getByText('Request manager discount',{exact:true}).click();request=cashier.getByRole('region',{name:'Cashier discount request'});await request.getByRole('button',{name:'Check for existing request'}).click();
    const stale=await send('0.50','Later paid unchanged');
    await cashier.getByLabel('Cash received').fill('2.16');const stalePaid=cashier.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/cash'));await cashier.getByRole('button',{name:'Record cash',exact:true}).click();const paidResponse=await stalePaid;expect(paidResponse.status()).toBe(200);const paid=await paidResponse.json();
    const queuePath=stationRoot+'/discount-requests';
    expect(await cashier.evaluate(async({url,tenant})=>(await fetch(url,{headers:{'x-tenant-id':tenant}})).status,{url:queuePath,tenant:fixture.tenant})).toBe(403);
    await mgr.getByText('Pending cashier discount and comp requests',{exact:true}).click();const staleQueue=mgr.getByRole('region',{name:'Manager station discount request queue'});await staleQueue.getByRole('button',{name:'Load pending discount requests'}).click();
    const staleRow=staleQueue.getByRole('article').filter({hasText:'Later paid unchanged'});await expect(staleRow).toContainText('Original ticket price, state or cash changed');await staleRow.getByRole('button',{name:/Review decline/}).click();
    await staleQueue.getByLabel('Manager decline reason').fill('Original ticket settled at unchanged price');await staleQueue.getByRole('checkbox',{name:/I reviewed this exact cashier request/}).check();
    await mgr.route('**/discount-request/*/decline',async route=>{const res=await route.fetch({url:fixture.url+new URL(route.request().url()).pathname.replace(/^\/api\//,'/v1/'),maxRedirects:0});expect(res.status()).toBe(200);await route.abort();},{times:1});
    await staleQueue.getByRole('button',{name:'Record exact discount request decline'}).click();await expect(staleQueue.getByRole('button',{name:'Retry original manager discount decline'})).toBeVisible();
    await open(mgr);await staleQueue.getByRole('button',{name:'Retry original manager discount decline'}).click();await expect(staleQueue).toContainText('No pending cashier discount requests.');
    const saved=await cashier.evaluate(async({url,tenant})=>(await fetch(url,{headers:{'x-tenant-id':tenant}})).json(),{url:stalePath+'/discount-request',tenant:fixture.tenant});expect(saved.request).toMatchObject({id:stale.id,status:'declined',declineReason:'Original ticket settled at unchanged price'});
    const unchanged=await cashier.evaluate(async({tenant,drawer,id})=>(await fetch('/api/modules/food-truck-ops/register/drawers/'+drawer+'/receipts/'+id,{headers:{'x-tenant-id':tenant}})).json(),{tenant:fixture.tenant,drawer:second.drawerId,id:paid.receiptId});expect(unchanged.quote.totalCents).toBe(216);expect(unchanged.quote.discountCents??0).toBe(0);expect(unchanged.tenders).toHaveLength(1);
    expect(await cashier.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    expect(await mgr.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  }finally{
    for(const ctx of contexts)await ctx.close().catch(()=>undefined);
    if(server.exitCode===null){const exited=once(server,'exit');server.kill('SIGTERM');await exited;}
  }
});