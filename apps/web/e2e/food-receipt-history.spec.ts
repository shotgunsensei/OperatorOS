import {test,expect,type BrowserContext,type Page} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';

const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
const {build}=req('esbuild') as typeof import('esbuild');
const origin='https://food-receipt-history.invalid';
type Fixture={url:string;tenant:string;station:string;session:string;managerSession:string;cookieName:string;foreignSession:string;foreignTenant:string};

test('cashier finds frozen paid receipts by item on phone; manager sees original and refund; foreign station denied',async({browser})=>{
  const compiled=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Register from './src/components/industry/FoodTruckRegister';
    import {setActiveTenantId} from '@/lib/auth';
    const tenant=document.documentElement.dataset.tenant;setActiveTenantId(tenant);
    createRoot(document.getElementById('root')).render(<Register tenantId={tenant} canWrite={true} canManage={document.documentElement.dataset.manager==='yes'}/>);
  `},bundle:true,write:false,outfile:'food-receipt-history.js',format:'iife',platform:'browser',jsx:'automatic',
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
    await cashier.getByRole('group',{name:'Menu tiles'}).getByRole('button',{name:/Taco combo/}).click();
    await cashier.getByLabel(/Beans/).check();
    await cashier.getByRole('button',{name:'Add to ticket'}).click();
    await cashier.getByRole('button',{name:'Hold ticket',exact:true}).click();
    await cashier.getByRole('button',{name:/Resume Taco combo/}).click();
    await cashier.getByLabel('Cash received').fill('6.00');
    await cashier.getByRole('button',{name:'Record cash',exact:true}).click();
    const sold=cashier.getByRole('article',{name:'Receipt',exact:true});
    await expect(sold).toContainText('$5.67');
    const receiptId=(await sold.getByText(/^Receipt [a-f0-9-]{36}$/).innerText()).slice(8);
    await cashier.getByRole('button',{name:'Hide receipt'}).click();
    await cashier.getByRole('group',{name:'Menu tiles'}).getByRole('button',{name:/Quick pick 7.*Synthetic tea/}).click();
    await cashier.getByRole('button',{name:'Hold ticket',exact:true}).click();
    await cashier.getByRole('button',{name:/Resume Synthetic tea/}).click();
    await cashier.getByLabel('Cash received').fill('3.00');
    await cashier.getByRole('button',{name:'Record cash',exact:true}).click();
    await expect(sold).toContainText('$2.16');
    await cashier.getByRole('button',{name:'Hide receipt'}).click();
    await cashier.getByText('Shift history and receipt lookup',{exact:true}).click();
    const search=cashier.getByRole('region',{name:'Search station receipts'});
    await search.getByLabel('Sold item, variant or modifier').fill('BEANS');
    const result=cashier.waitForResponse(r=>r.url().includes('/receipt-history?'));
    await search.getByRole('button',{name:'Search receipt history'}).click();
    const response=await result;expect(response.status()).toBe(200);
    const data=await response.json();expect(data.receipts).toHaveLength(1);
    expect(data.receipts[0]).toMatchObject({id:receiptId,totalCents:567,stationId:fixture.station});
    const drawer=data.receipts[0].drawerId;
    await search.getByRole('button',{name:new RegExp('Receipt …'+receiptId.slice(-6))}).click();
    const original=cashier.getByRole('article',{name:'Original receipt details'});
    await expect(original).toContainText('Taco combo');await expect(original).toContainText('Beans $0.25');
    await expect(original).toContainText('Original total $5.67');await expect(original).toContainText('Change $0.33');
    const download=cashier.waitForEvent('download');await original.getByRole('button',{name:'Download original receipt'}).click();
    expect((await download).suggestedFilename()).toBe('receipt-'+receiptId+'.txt');
    const manager=await makePage(true,1280);
    const refund=await manager.evaluate(async({tenant,drawer,receiptId})=>fetch('/api/modules/food-truck-ops/register/drawers/'+drawer+'/receipts/'+receiptId+'/cash-refunds/'+crypto.randomUUID(),{method:'PUT',headers:{'Content-Type':'application/json','X-Tenant-Id':tenant},body:JSON.stringify({amountCents:100,reason:'Returned part of sale'})}).then(r=>r.status),{tenant:fixture.tenant,drawer,receiptId});
    expect(refund).toBe(201);
    await open(cashier);
    await cashier.getByText('Shift history and receipt lookup',{exact:true}).click();
    await search.getByLabel('Drawer ID (optional)').fill(drawer);
    await search.getByLabel('Sold item, variant or modifier').fill('Taco');
    await search.getByRole('button',{name:'Search receipt history'}).click();
    await search.getByRole('button',{name:new RegExp('Receipt …'+receiptId.slice(-6))}).click();
    await expect(original).toContainText('Partial cash refund recorded: $1.00');
    await expect(original).toContainText('Recorded cash after refunds: $4.67');
    await expect(original).toContainText('Original total $5.67');
    await original.getByRole('button',{name:'View cash refunds'}).click();
    await expect(original).toContainText('Returned part of sale');
    const searchPath=new URL(response.url()).pathname+new URL(response.url()).search;
    const bad=await cashier.evaluate(async({tenant,path})=>{
      const h={'x-tenant-id':tenant};return Promise.all([fetch(path+'&after='+crypto.randomUUID(),{headers:h}).then(r=>r.status),fetch(path.replace(/stations\/[^/]+/,'stations/'+crypto.randomUUID()),{headers:h}).then(r=>r.json()),fetch(path.replace(/from=[^&]+/,'from=1900-01-01'),{headers:h}).then(r=>r.status)]);
    },{tenant:fixture.tenant,path:searchPath});
    expect(bad[0]).toBe(404);expect(bad[1]).toEqual({receipts:[],nextCursor:null});expect(bad[2]).toBe(400);
    const foreignURL=fixture.url+searchPath.replace(/^\/api\//,'/v1/');
    const foreign=await fetch(foreignURL,{headers:{cookie:fixture.cookieName+'='+fixture.foreignSession,'x-tenant-id':fixture.foreignTenant}});
    expect(await foreign.json()).toEqual({receipts:[],nextCursor:null});
    expect(await cashier.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  }finally{
    for(const ctx of contexts)await ctx.close().catch(()=>undefined);
    if(server.exitCode===null){const exited=once(server,'exit');server.kill('SIGTERM');await exited;}
  }
});