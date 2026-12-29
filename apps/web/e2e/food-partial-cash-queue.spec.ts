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

test('cashier recovers partial installments on a fresh signed phone; manager verifies unpaid acknowledgment before settlement',async({browser})=>{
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
    await cashier.getByRole('textbox',{name:'Opening cash',exact:true}).fill('50.00');await cashier.getByRole('button',{name:'Open drawer'}).click();
    await cashier.getByRole('group',{name:'Menu tiles'}).getByRole('button',{name:/Taco combo/}).click();
    await cashier.getByLabel(/Beans/).check();await cashier.getByRole('button',{name:'Add to ticket'}).click();
    await cashier.getByRole('button',{name:'Hold ticket',exact:true}).click();await cashier.getByRole('button',{name:/Resume Taco combo/}).click();
    await cashier.getByLabel('Cash received').fill('2.00');await cashier.getByRole('button',{name:'Record cash',exact:true}).click();
    await expect(cashier.getByRole('heading',{name:'Balance due $3.67'})).toBeVisible();
    const fresh=await makePage(false,390);await fresh.getByRole('button',{name:/Resume Taco combo/}).click();
    const partial=fresh.getByRole('region',{name:'Recorded partial cash'});
    const lookup=fresh.waitForResponse(r=>r.url().includes('/partial-cash?'));await partial.getByRole('button',{name:'Verify recorded installments'}).click();
    const data=await (await lookup).json(),original=data.orders[0];
    expect(original).toMatchObject({totalCents:567,remainingCents:367,appliedCents:200,version:2});
    expect(original.installments).toHaveLength(1);
    await expect(partial).toContainText('Cash already recorded $2.00');
    await expect(partial).toContainText('Balance still due $3.67');
    expect(await fresh.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const download=fresh.waitForEvent('download');await partial.getByRole('button',{name:'Download partial cash acknowledgment'}).click();
    const saved=await download;expect(saved.suggestedFilename()).toBe('partial-cash-'+original.orderId+'.txt');
    const manager=await makePage(true,390),queue=manager.getByRole('region',{name:'Manager partial cash queue'});
    await queue.getByRole('button',{name:'Review unfinished cash tickets'}).click();
    await expect(queue).toContainText('Balance still due $3.67');
    const denied=await fetch(fixture.url+'/v1/modules/food-truck-ops/register/drawers/'+original.drawerId+'/partial-cash',{headers:{Cookie:fixture.cookieName+'='+fixture.foreignSession,'X-Tenant-Id':fixture.foreignTenant}});
    expect(denied.status).toBe(404);
    await fresh.getByLabel('Cash received').fill('4.00');await fresh.getByRole('button',{name:'Record cash',exact:true}).click();
    const receipt=fresh.getByRole('article',{name:'Receipt',exact:true});await expect(receipt).toContainText('$5.67');await expect(receipt).toContainText('$0.33');
    await queue.getByRole('button',{name:'Download partial cash acknowledgment'}).click();await expect(queue.getByRole('alert')).toBeVisible();
    await queue.getByRole('button',{name:'Review unfinished cash tickets'}).click();await expect(queue).toContainText('No partially paid open tickets');
  }finally{
    await Promise.all(contexts.map(c=>c.close()));
    if(server.exitCode===null){const exiting=once(server,'exit');server.kill('SIGTERM');await exiting;}
  }
});
