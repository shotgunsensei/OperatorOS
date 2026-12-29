import {test,expect,type BrowserContext,type Page} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';

const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
const {build}=req('esbuild') as typeof import('esbuild');
const origin='https://app.operatoros.net',workspace='/app/apps/food-truck-ops';
type Fixture={url:string;tenant:string;station:string;session:string;managerSession:string;cookieName:string;foreignSession:string;foreignTenant:string;menu:string;cashierId:string};

test('replacement signed phone recovers exact reconciled offline receipt index without replay or collection',async({browser})=>{
  const compiled=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Recovery from './src/components/industry/FoodTruckOfflineRecovery';
    import {RegisterHistory} from './src/components/industry/FoodTruckRegister';
    import {withOfflineCashJournal} from './src/components/industry/food-offline-journal';
    Object.assign(globalThis,{journal:withOfflineCashJournal});
    import {setActiveTenantId} from '@/lib/auth';
    const tenant=document.documentElement.dataset.tenant;setActiveTenantId(tenant);
    const {drawer,actor,station}=document.documentElement.dataset;
    const root=createRoot(document.getElementById('root'));
    root.render(<Recovery tenant={tenant} drawer={drawer} actor={actor} station={station}/>);
    Object.assign(globalThis,{mountClosedHistory:()=>root.render(<RegisterHistory tenant={tenant} station={station} offlineActor={actor} canManage={false} focusHistory/>)});
  `},bundle:true,write:false,outfile:'food-receipt-history.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  const server=spawn(process.execPath,['--import','tsx','test/fixtures/serve-food-register-browser.ts','--offline-recovery'],{cwd:resolve(web,'../api'),env:process.env,stdio:['ignore','pipe','pipe']});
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
    const drawer=crypto.randomUUID(),grantId=crypto.randomUUID();
    let cashWrites=0;
    async function open(page:Page){await page.goto(origin+workspace);await page.addScriptTag({content:compiled.outputFiles[0].text});}
    async function makePage(manager:boolean,width:number){
      const ctx=await browser.newContext({viewport:{width,height:844}});contexts.push(ctx);
      await ctx.addCookies([{name:fixture.cookieName,value:manager?fixture.managerSession:fixture.session,url:origin,httpOnly:true,secure:true,sameSite:'Lax'}]);
      const page=await ctx.newPage();page.setDefaultTimeout(10_000);
      await page.route('**/*',async route=>{
        const request=route.request(),url=new URL(request.url());if(url.origin!==origin)return route.abort();
        if(url.pathname===workspace)return route.fulfill({contentType:'text/html',body:`<!doctype html><html data-tenant="${fixture.tenant}" data-drawer="${drawer}" data-actor="${fixture.cashierId}" data-station="${fixture.station}"><meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:12px;background:#161a24;color:#fff;font:16px system-ui"><main id="root"></main></body></html>`});
        if(!url.pathname.startsWith('/api/modules/food-truck-ops/'))return route.abort();
        if(request.method()==='PUT'&&url.pathname.endsWith('/offline/cash'))cashWrites++;
        return route.fulfill({response:await route.fetch({url:fixture.url+url.pathname.replace(/^\/api\//,'/v1/')+url.search,maxRedirects:0})});
      });
      await open(page);return page;
    }

    const original=await makePage(false,390),replacement=await makePage(false,390);
    const scope={tenant:fixture.tenant,actor:fixture.cashierId,drawer};
    const root='/api/modules/food-truck-ops/register/drawers/'+drawer+'/offline/';
    const opening=await original.evaluate(async({tenant,station,drawer})=>fetch('/api/modules/food-truck-ops/register/stations/'+station+'/drawers/'+drawer,{method:'PUT',headers:{'Content-Type':'application/json','X-Tenant-Id':tenant},body:JSON.stringify({floatCents:5000})}).then(r=>r.status),{tenant:fixture.tenant,station:fixture.station,drawer});
    expect(opening).toBe(201);
    const sale={orderId:crypto.randomUUID(),expectedTotalCents:216,receivedCents:300,tipCents:0,lines:[{itemId:'tea',variantId:'regular',quantity:1,modifierIds:[]}]};
    const sealed=await original.evaluate(async({scope,root,menu,station,grantId,sale})=>{
      const journal=(globalThis as unknown as {journal:typeof import('../src/components/industry/food-offline-journal').withOfflineCashJournal}).journal;
      return journal(scope,async j=>{
        const enrollment=await j.prepare(menu,grantId,station);
        const response=await fetch(root+'enrollment',{method:'PUT',headers:{'Content-Type':'application/json','X-Tenant-Id':scope.tenant},body:JSON.stringify(enrollment)});
        if(response.status!==200)throw Error('Enrollment rejected '+response.status);await j.confirm(await response.json());
        if(await j.beginHandoff(sale)!=='collect')throw Error('No original marker');await j.record(sale);
        return j.seal([sale.orderId]);
      });
    },{scope,root,menu:fixture.menu,station:fixture.station,grantId,sale});
    const panel=replacement.getByRole('region',{name:'Original offline test receipt recovery'});
    await panel.getByRole('button',{name:'Review original offline batch'}).click();await expect(panel).toContainText('Original drawer still held');
    await expect(panel.getByRole('button',{name:'Download verified offline receipt index'})).toHaveCount(0);expect(cashWrites).toBe(0);
    const sameTenant=await fetch(fixture.url+root.replace(/^\/api\//,'/v1/')+'recovery',{headers:{cookie:fixture.cookieName+'='+fixture.managerSession,'x-tenant-id':fixture.tenant}});
    expect(sameTenant.status).toBe(404);
    const foreign=await fetch(fixture.url+root.replace(/^\/api\//,'/v1/')+'recovery',{headers:{cookie:fixture.cookieName+'='+fixture.foreignSession,'x-tenant-id':fixture.foreignTenant}});
    expect(foreign.status).toBe(404);
    const settlement=await original.evaluate(async({root,tenant,sealed})=>{
      const r=await fetch(root+'cash',{method:'PUT',headers:{'Content-Type':'application/json','X-Tenant-Id':tenant},body:sealed});
      return {status:r.status,value:await r.json()};
    },{root,tenant:fixture.tenant,sealed});expect(settlement.status).toBe(200);
    const settled=settlement.value.sales[0];expect(settled).toMatchObject({orderId:sale.orderId,appliedCents:216,changeCents:84});expect(cashWrites).toBe(1);
    await panel.getByRole('button',{name:'Review original offline batch'}).click();const index=panel.getByRole('article',{name:'Verified offline receipt index'});
    await expect(index).toContainText('Receipt '+settled.receiptId);await expect(index).toContainText('Applied $2.16 | Change $0.84');
    expect(await replacement.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const download=replacement.waitForEvent('download');await index.getByRole('button',{name:'Download verified offline receipt index'}).click();
    const exported=await download;expect(exported.suggestedFilename()).toBe('offline-test-receipts-'+grantId+'.json');expect(cashWrites).toBe(1);
    const data=JSON.parse(await (await import('node:fs/promises')).readFile((await exported.path())!,'utf-8'));
    expect(data).toMatchObject({state:'reconciled',grantId,sales:[settled]});expect(data.sourceDigest).toMatch(/^[a-f0-9]{64}$/);expect(data).not.toHaveProperty('signature');
    await panel.getByLabel('Verify saved offline receipt index').setInputFiles((await exported.path())!);
    await expect(panel).toContainText('Saved receipt index matches the original reconciled batch');expect(cashWrites).toBe(1);
    const altered=Buffer.from(JSON.stringify({...data,sales:[{...settled,appliedCents:217}]}));
    await panel.getByLabel('Verify saved offline receipt index').setInputFiles({name:'changed.json',mimeType:'application/json',buffer:altered});
    await expect(panel.getByRole('alert')).toContainText('Saved receipt index does not match');expect(cashWrites).toBe(1);
    // Another signed device must still recover the original batch after the
    // cashier closes the drawer; history is read-only, not a new enrollment.
    const close=await original.evaluate(async({root,tenant})=>{const r=await fetch(root.replace('/offline/','/close'),{method:'PUT',headers:{'Content-Type':'application/json','X-Tenant-Id':tenant},body:JSON.stringify({countedCents:5216})});return {status:r.status,value:await r.json()};},{root,tenant:fixture.tenant});
    expect(close.status).toBe(201);expect(close.value).toMatchObject({appliedCashCents:216,varianceCents:0});
    const historyPath='/v1/modules/food-truck-ops/register/stations/'+fixture.station+'/history';
    const managerHistory=await fetch(fixture.url+historyPath,{headers:{cookie:fixture.cookieName+'='+fixture.managerSession,'x-tenant-id':fixture.tenant}});
    expect(managerHistory.status).toBe(200);expect((await managerHistory.json()).shifts.find((r:{drawerId:string})=>r.drawerId===drawer)).not.toHaveProperty('offlineRecoveryAvailable');
    await replacement.reload();await replacement.addScriptTag({content:compiled.outputFiles[0].text});
    await replacement.evaluate(()=>{(globalThis as unknown as {mountClosedHistory:()=>void}).mountClosedHistory();});
    const history=replacement.getByRole('region',{name:'Shift history and receipt lookup'});
    await history.getByRole('button',{name:'Load closed shifts'}).click();
    await history.getByText('Recover reconciled offline shift',{exact:true}).click();
    const closedPanel=history.getByRole('region',{name:'Original offline test receipt recovery'});
    await closedPanel.getByRole('button',{name:'Review original offline batch'}).click();
    await expect(closedPanel).toContainText('Receipt '+settled.receiptId);
    await closedPanel.getByRole('button',{name:'Open original offline receipt '+settled.receiptId.slice(-6)}).click();
    const originalReceipt=history.getByRole('article',{name:'Original receipt details'});
    await expect(originalReceipt).toContainText('Original total $2.16');await expect(originalReceipt).toContainText('Read-only original from this closed shift');expect(cashWrites).toBe(1);

  }finally{await Promise.all(contexts.map(c=>c.close()));if(server.exitCode===null){const exiting=once(server,'exit');server.kill('SIGTERM');await exiting;}}
});
