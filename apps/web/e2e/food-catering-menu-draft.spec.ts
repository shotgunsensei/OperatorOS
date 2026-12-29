import {test,expect} from '@playwright/test';
import {build} from 'esbuild';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),origin='https://food-catering-reference.invalid';
test('390px manager uses actual menu choices in a reviewed catering quote and freezes the native prep brief',async({page,context})=>{
  test.setTimeout(90000);
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/FoodTruckCatering';import {setActiveTenantId} from '@/lib/auth';const tenant=document.documentElement.dataset.tenant;setActiveTenantId(tenant);createRoot(document.getElementById('root')).render(<C tenant={tenant}/>);`},bundle:true,write:false,outfile:'catering-reference.js',platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')}});
  const server=spawn(process.execPath,['--import','tsx','test/fixtures/serve-food-register-browser.ts','--cash-readback'],{cwd:resolve(web,'../api'),env:process.env,stdio:['ignore','pipe','pipe']});
  try{
    const fixture=await new Promise<{url:string;tenant:string;station:string;managerSession:string;cookieName:string}>((ready,reject)=>{let errors='';server.stderr?.on('data',d=>errors+=String(d));server.once('error',reject);server.once('exit',code=>reject(Error('Fixture exited '+code+': '+errors.slice(-2000))));createInterface({input:server.stdout!}).on('line',l=>{if(l.startsWith('register-fixture-ready '))ready(JSON.parse(l.slice('register-fixture-ready '.length)));});});
    expect(new URL(fixture.url).hostname).toBe('127.0.0.1');
    await context.addCookies([{name:fixture.cookieName,value:fixture.managerSession,url:origin,httpOnly:true,secure:true,sameSite:'Lax'}]);
    const writes:string[]=[];
    await page.route('**/*',async route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html data-tenant="${fixture.tenant}"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:10px"><div id="root"></div></body></html>`});
      if(!url.pathname.startsWith('/api/modules/food-truck-ops/'))return route.abort();if(req.method()!=='GET')writes.push(url.pathname);return route.fulfill({response:await route.fetch({url:fixture.url+url.pathname.replace(/^\/api\//,'/v1/')+url.search,maxRedirects:0})});});
    await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
    const inquiry=page.getByRole('form',{name:'Record catering inquiry'});
    await inquiry.getByLabel('Internal reference').fill('SYN-MENU-QUOTE');await inquiry.getByLabel('Service date and time (UTC)').fill('2090-01-12T15:00');await inquiry.getByLabel('Headcount').fill('12');await inquiry.getByRole('button',{name:'Save catering inquiry'}).click();
    const quote=page.getByRole('form',{name:'Approve catering quote'});await quote.getByRole('button',{name:'Build quote lines from station menu'}).click();
    const builder=quote.getByRole('region',{name:'Catering menu reference builder'});await builder.getByLabel('Source catering menu station').selectOption({label:'Side window'});await builder.getByRole('button',{name:'Load current station menu for quote'}).click();
    await builder.getByLabel('Menu item and variant').selectOption({label:'Taco combo / Regular · $5.00'});await builder.getByRole('button',{name:'Use inquiry guest count (12)'}).click();
    await expect(builder.getByText('Select the required choices before using this configuration.')).toBeVisible();await builder.getByRole('checkbox',{name:/Beans/}).check();await builder.getByLabel('Catering preparation lane').selectOption('hot');
    await expect(builder.getByText('12 × $5.25 = $63.00 before catering review, taxes or fees.')).toBeVisible();await expect(builder.getByRole('button',{name:'Stage reviewed catering menu line'})).toBeDisabled();await builder.getByRole('checkbox',{name:/I reviewed the exact choices/}).check();await builder.getByRole('button',{name:'Stage reviewed catering menu line'}).click();
    await builder.getByLabel('Menu item and variant').selectOption({label:'Synthetic tea / Regular · $2.00'});await builder.getByLabel('Catering portions').fill('12');await builder.getByLabel('Catering preparation lane').selectOption('cold');await builder.getByRole('checkbox',{name:/I reviewed the exact choices/}).check();await builder.getByRole('button',{name:'Stage reviewed catering menu line'}).click();
    await builder.getByRole('button',{name:'Add staged lines to catering quote draft'}).click();expect(writes).toHaveLength(1);
    const line1=quote.getByRole('group',{name:'Quote line 1'}),line2=quote.getByRole('group',{name:'Quote line 2'});
    await expect(line1.getByLabel('Prep item')).toHaveValue('Taco combo / Regular / Choose a side: Beans');await expect(line1.getByLabel('Price each (cents)')).toHaveValue('525');await expect(line2.getByLabel('Price each (cents)')).toHaveValue('200');
    await quote.getByLabel('Prep deadline (UTC)').fill('2090-01-12T11:00');await quote.getByRole('checkbox',{name:/Confirm internal approval/}).check();await line2.getByLabel('Price each (cents)').fill('210');await expect(quote.getByRole('checkbox',{name:/Confirm internal approval/})).not.toBeChecked();await quote.getByRole('checkbox',{name:/Confirm internal approval/}).check();
    await quote.getByRole('button',{name:'Approve quote and freeze prep brief'}).click();
    await expect(page.getByText(/Quote subtotal \$88\.20 before tax or fees/)).toBeVisible();const prep=page.getByRole('region',{name:'Catering prep brief'});await expect(prep.getByText('Hot prep: 12 × Taco combo / Regular / Choose a side: Beans')).toBeVisible();await expect(prep.getByText('Cold prep: 12 × Synthetic tea / Regular')).toBeVisible();expect(writes).toHaveLength(2);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  }finally{if(server.exitCode===null){const exited=once(server,'exit');server.kill('SIGTERM');await exited;}}
});
