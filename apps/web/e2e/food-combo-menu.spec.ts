import {test,expect,type BrowserContext,type Page} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';

const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
const {build}=req('esbuild') as typeof import('esbuild');
const origin='https://food-combo.invalid';
type Fixture={url:string;tenant:string;station:string;session:string;managerSession:string;cookieName:string};
type Menu={id:string;definition:{favoriteItemIds:string[];items:{id:string;name:string;variants:{priceCents:number}[];prepLane?:'hot'|'cold';modifierGroups:{id:string;name:string;minimum:number;maximum:number;options:{id:string;name:string;cents:number}[]}[]}[]}};

test('manager publishes meal combo, assigned cashier chooses courses and reopens original frozen ticket',async({browser})=>{
  const compiled=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Register from './src/components/industry/FoodTruckRegister';
    import {setActiveTenantId} from '@/lib/auth';
    const tenant=document.documentElement.dataset.tenant;setActiveTenantId(tenant);
    createRoot(document.getElementById('root')).render(<Register tenantId={tenant} canWrite={true} canManage={document.documentElement.dataset.manager==='yes'}/>);
  `},bundle:true,write:false,outfile:'food-combo.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  const server=spawn(process.execPath,['--import','tsx','test/fixtures/serve-food-register-browser.ts','--cash-readback','--modifier-recipe'],{cwd:resolve(web,'../api'),env:process.env,stdio:['ignore','pipe','pipe']});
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
    const manager=await makePage(true,1280);
    await manager.getByRole('button',{name:'Edit station menu'}).click();
    const editor=manager.getByRole('form',{name:'Station menu editor'});
    await editor.getByRole('button',{name:'Build a meal combo'}).click();
    const builder=editor.getByRole('region',{name:'Meal combo builder'});
    await builder.getByLabel('Combo name').fill('Lunch special');
    await builder.getByLabel('Combo base price (dollars)').fill('7.00');
    await builder.getByLabel('Combo kitchen routing').selectOption('hot');
    await builder.getByRole('combobox',{name:'Course 1 option 1',exact:true}).selectOption({label:'Taco combo / Regular (standalone $5.00)'});
    await builder.getByRole('combobox',{name:'Course 2 option 1',exact:true}).selectOption({label:'Synthetic tea / Regular (standalone $2.00)'});
    await builder.getByRole('button',{name:'Add course option'}).nth(1).click();
    await builder.getByRole('combobox',{name:'Course 2 option 2',exact:true}).selectOption({label:'Taco combo / Regular (standalone $5.00)'});
    await builder.getByLabel('Course 2 option 2 upgrade (dollars)').fill('1.25');
    await builder.getByLabel(/I understand this is a separate menu item/).check();
    await builder.getByRole('button',{name:'Add combo to menu draft'}).click();
    const combo=editor.locator('details').filter({has:manager.locator('summary',{hasText:'Lunch special'})});
    await expect(combo.getByLabel('Item name')).toBeFocused();
    await expect(combo.getByLabel('Allergy notes')).toHaveValue('Contains wheat');
    await expect(combo.getByLabel('Pin as favorite')).toBeChecked();
    await editor.getByRole('button',{name:'Publish menu',exact:true}).click();
    await expect(editor.getByRole('region',{name:'Review exact modifier changes'})).toContainText('Lunch special');
    await editor.getByRole('button',{name:'Publish reviewed menu'}).click();
    await expect(editor.getByText('Active menu published. Existing tickets keep their original price.')).toBeVisible();
    const saved=await manager.evaluate(async({tenant,station})=>{
      const response=await fetch('/api/modules/food-truck-ops/register/stations/'+station+'/menus/active',{headers:{'X-Tenant-Id':tenant}});
      return response.json();
    },{tenant:fixture.tenant,station:fixture.station}) as Menu;
    const item=saved.definition.items.find(i=>i.name==='Lunch special')!;
    expect(item.variants[0].priceCents).toBe(700);
    expect(item.modifierGroups.map(g=>[g.minimum,g.maximum])).toEqual([[1,1],[1,1]]);
    expect(item.modifierGroups[1].options.map(o=>o.cents)).toEqual([0,125]);
    expect(saved.definition.favoriteItemIds).toContain(item.id);
    const cashier=await makePage(false,390);
    await expect(cashier.getByRole('button',{name:'Edit station menu'})).toHaveCount(0);
    await cashier.getByRole('textbox',{name:'Opening cash',exact:true}).fill('50.00');
    await cashier.getByRole('button',{name:'Open drawer'}).click();
    await cashier.getByRole('group',{name:'Menu tiles'}).getByRole('button',{name:/Lunch special/}).click();
    await expect(cashier.getByRole('button',{name:'Add to ticket'})).toBeDisabled();
    await cashier.getByRole('group',{name:'Main (1)'}).getByLabel(/Taco combo \/ Regular/).check();
    await expect(cashier.getByRole('button',{name:'Add to ticket'})).toBeDisabled();
    await cashier.getByRole('group',{name:'Side (1)'}).getByLabel(/Synthetic tea \/ Regular/).check();
    await expect(cashier.getByText('Selected line before tax: $7.00 each · $7.00 total.')).toBeVisible();
    await cashier.getByRole('group',{name:'Side (1)'}).getByLabel(/Taco combo \/ Regular/).check();
    await expect(cashier.getByRole('group',{name:'Side (1)'}).getByLabel(/Synthetic tea \/ Regular/)).not.toBeChecked();
    await expect(cashier.getByText('Selected line before tax: $8.25 each · $8.25 total.')).toBeVisible();
    await cashier.getByRole('button',{name:'Add to ticket'}).click();
    const draft=cashier.getByRole('region',{name:'Ticket draft'});
    await draft.getByRole('button',{name:'Copy choices from Lunch special line 1'}).click();
    await expect(cashier.getByRole('group',{name:'Main (1)'}).getByLabel(/Taco combo \/ Regular/)).toBeChecked();
    await expect(cashier.getByRole('group',{name:'Side (1)'}).getByLabel(/Taco combo \/ Regular/)).toBeChecked();
    await cashier.getByRole('group',{name:'Side (1)'}).getByLabel(/Synthetic tea \/ Regular/).check();
    await expect(draft.getByRole('button',{name:/Remove Lunch special/})).toHaveCount(1);
    await cashier.getByRole('button',{name:'Add separate configured item'}).click();
    await expect(draft.getByRole('button',{name:/Remove Lunch special/})).toHaveCount(2);
    await expect(draft).toContainText('Draft line $8.25 before tax');await expect(draft).toContainText('Draft line $7.00 before tax');
    await draft.getByRole('button',{name:'Remove Lunch special 2',exact:true}).click();
    await draft.getByRole('button',{name:'Edit choices for Lunch special line 1'}).click();
    await expect(cashier.getByRole('group',{name:'Side (1)'}).getByLabel(/Taco combo \/ Regular/)).toBeChecked();
    await cashier.getByRole('button',{name:'Set quantity to 2',exact:true}).click();
    await cashier.getByRole('button',{name:'Update draft choices'}).click();
    await expect(draft.getByText('2 × Lunch special',{exact:true})).toBeVisible();
    await draft.getByRole('button',{name:'Customize one Lunch special from line 1'}).click();
    await expect(cashier.getByRole('group',{name:'Side (1)'}).getByLabel(/Taco combo \/ Regular/)).toBeChecked();
    await cashier.getByRole('group',{name:'Side (1)'}).getByLabel(/Synthetic tea \/ Regular/).check();
    await cashier.getByRole('button',{name:'Save separate item'}).click();
    await expect(draft.getByRole('button',{name:/Remove Lunch special/})).toHaveCount(2);
    await expect(draft.getByText('Main: Taco combo / Regular', {exact:false})).toHaveCount(2);
    const held= cashier.waitForResponse(response=>response.request().method()==='PUT'&&/\/drawers\/[^/]+\/orders\/[^/]+$/.test(new URL(response.url()).pathname));
    await cashier.getByRole('button',{name:'Hold ticket',exact:true}).click();
    const response=await held;expect(response.status()).toBe(201);
    const snapshot=await response.json();
    expect(snapshot.quote).toMatchObject({subtotalCents:1525,taxCents:122,totalCents:1647,lines:[{name:'Lunch special',unitCents:825,quantity:1,
      modifiers:[{name:'Main: Taco combo / Regular',cents:0},{name:'Side: Taco combo / Regular',cents:125}]},{name:'Lunch special',unitCents:700,quantity:1,modifiers:[{name:'Main: Taco combo / Regular',cents:0},{name:'Side: Synthetic tea / Regular',cents:0}]}]});
    const refused=await cashier.evaluate(async({tenant,url,body})=>{
      const next=JSON.parse(body);next.lines[0].modifierIds.pop();
      const copy=url.replace(/[^/]+$/,crypto.randomUUID());
      const result=await fetch(copy,{method:'PUT',headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},body:JSON.stringify(next)});
      return result.status;
    },{tenant:fixture.tenant,url:new URL(response.url()).pathname,body:response.request().postData()!});
    expect(refused).toBe(400);
    await combo.getByRole('textbox',{name:'Variant price',exact:true}).fill('8.00');
    await editor.getByRole('button',{name:'Publish menu',exact:true}).click();
    await expect(editor.getByText('Active menu published. Existing tickets keep their original price.')).toBeVisible();
    await open(cashier);
    await expect(cashier.getByRole('button',{name:/Resume Lunch special.*16.47/})).toBeVisible();
    await cashier.getByRole('button',{name:/Resume Lunch special.*16.47/}).click();
    await expect(cashier.getByRole('heading',{name:'Balance due $16.47'})).toBeVisible();
    await expect(cashier.getByLabel('Cash received')).toBeEmpty();
    // One reviewed batch edition changes current products, never the already held original ticket.
    await editor.getByRole('button',{name:'Edit multiple menu items'}).click();
    const batch=editor.getByRole('region',{name:'Batch menu item editor'});
    await batch.getByLabel('New route for selected items').selectOption('cold');
    await batch.getByRole('checkbox',{name:/Synthetic tea/}).check();
    await batch.getByRole('checkbox',{name:/Taco combo/}).check();
    await expect(batch.getByRole('button',{name:'Apply reviewed batch to menu draft'})).toBeDisabled();
    await batch.getByRole('checkbox',{name:/I reviewed the selected items/}).check();
    await batch.getByRole('button',{name:'Apply reviewed batch to menu draft'}).click();
    await batch.getByLabel('Batch operation').selectOption('modifier');
    await batch.getByLabel('Source item').selectOption({label:'Taco combo'});
    await batch.getByLabel('Source modifier group').selectOption({label:'Choose a side'});
    await batch.getByRole('checkbox',{name:/Synthetic tea/}).check();
    await batch.getByRole('checkbox',{name:/Lunch special/}).check();
    await batch.getByRole('checkbox',{name:/I reviewed every destination/}).check();
    await batch.getByRole('button',{name:'Apply reviewed batch to menu draft'}).click();
    await editor.getByRole('button',{name:'Publish menu',exact:true}).click();
    const review=editor.getByRole('region',{name:'Review exact modifier changes'});
    await expect(review).toContainText('Synthetic tea');
    await expect(review).toContainText('Lunch special');
    await editor.getByRole('button',{name:'Publish reviewed menu'}).click();
    await expect(editor.getByText('Active menu published. Existing tickets keep their original price.')).toBeVisible();
    const batchMenu=await manager.evaluate(async({tenant,station})=>(await fetch('/api/modules/food-truck-ops/register/stations/'+station+'/menus/active',{headers:{'X-Tenant-Id':tenant}})).json(),{tenant:fixture.tenant,station:fixture.station}) as Menu;
    const source=batchMenu.definition.items.find(i=>i.name==='Taco combo')!,tea=batchMenu.definition.items.find(i=>i.name==='Synthetic tea')!,lunch=batchMenu.definition.items.find(i=>i.name==='Lunch special')!;
    expect([source.prepLane,tea.prepLane,lunch.prepLane]).toEqual(['cold','cold','hot']);
    const originalGroup=source.modifierGroups.find(g=>g.name==='Choose a side')!,teaGroup=tea.modifierGroups.find(g=>g.name==='Choose a side')!,lunchGroup=lunch.modifierGroups.find(g=>g.name==='Choose a side')!;
    expect(new Set([originalGroup.id,teaGroup.id,lunchGroup.id]).size).toBe(3);
    expect(new Set([originalGroup.options[0].id,teaGroup.options[0].id,lunchGroup.options[0].id]).size).toBe(3);
    expect([teaGroup.options[0].cents,lunchGroup.options[0].cents]).toEqual([25,25]);
    // Running out of one side across three products is one explicit reviewed menu edition.
    await editor.getByText('Withdraw unavailable modifier choices',{exact:true}).click();
    const withdrawal=editor.getByRole('region',{name:'Withdraw unavailable modifier choices'});
    for(const itemName of ['Taco combo','Synthetic tea','Lunch special'])await withdrawal.getByRole('checkbox',{name:'Withdraw Beans from '+itemName+' / Choose a side · $0.25',exact:true}).check();
    await withdrawal.getByRole('checkbox',{name:'Withdraw Rice from Taco combo / Choose a side · $0.25',exact:true}).check();
    await expect(withdrawal.getByRole('alert')).toContainText('required choice minimum');
    await expect(withdrawal.getByRole('button',{name:'Apply reviewed choice withdrawal to draft'})).toBeDisabled();
    await withdrawal.getByRole('checkbox',{name:'Withdraw Rice from Taco combo / Choose a side · $0.25',exact:true}).uncheck();
    await withdrawal.getByRole('checkbox',{name:/I reviewed these exact unavailable choices/}).check();
    await withdrawal.getByRole('button',{name:'Apply reviewed choice withdrawal to draft'}).click();
    await editor.getByRole('button',{name:'Publish menu',exact:true}).click();
    await expect(editor.getByRole('region',{name:'Review exact modifier changes'})).toContainText('Taco combo');
    await editor.getByRole('button',{name:'Publish reviewed menu'}).click();
    await expect(editor.getByText('Active menu published. Existing tickets keep their original price.')).toBeVisible();
    const revised=await manager.evaluate(async({tenant,station})=>(await fetch('/api/modules/food-truck-ops/register/stations/'+station+'/menus/active',{headers:{'X-Tenant-Id':tenant}})).json(),{tenant:fixture.tenant,station:fixture.station}) as Menu;
    for(const [itemName,prior] of [['Taco combo',originalGroup],['Synthetic tea',teaGroup],['Lunch special',lunchGroup]] as const){
      const group=revised.definition.items.find(i=>i.name===itemName)!.modifierGroups.find(g=>g.name==='Choose a side')!;
      expect(group).toMatchObject({id:prior.id,minimum:1,maximum:1,options:[prior.options.find(o=>o.name==='Rice')]});
    }
    const withdrawnOrder=await cashier.evaluate(async({tenant,url,menu})=>{const payload={expectedMenuId:menu,channel:'walk-up',note:'',tipCents:0,lines:[{itemId:'taco',variantId:'regular',quantity:1,modifierIds:['beans']}]};const result=await fetch(url.replace(/[^/]+$/,crypto.randomUUID()),{method:'PUT',headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},body:JSON.stringify(payload)});return result.status;},{tenant:fixture.tenant,url:new URL(response.url()).pathname,menu:revised.id});
    expect(withdrawnOrder).toBe(400);
    const pricing=manager.getByRole('region',{name:'Quick menu price changes'});
    await manager.getByText('Quick menu price changes',{exact:true}).first().click();
    await pricing.getByRole('button',{name:'Load current selling prices'}).click();
    await pricing.getByText('Calculate a reviewed price change across variants',{exact:true}).click();
    const percentage=pricing.getByRole('region',{name:'Plan percentage price changes'});
    await percentage.getByLabel('Percentage change direction').selectOption('decrease');
    await percentage.getByRole('button',{name:'10%',exact:true}).click();
    await percentage.getByRole('checkbox',{name:/Plan price for Lunch special \/ Combo/}).check();
    await percentage.getByRole('checkbox',{name:/Plan price for Synthetic tea \/ Regular/}).check();
    await expect(percentage.getByText('Lunch special / Combo: $8.00 → $7.20')).toBeVisible();
    await expect(percentage.getByRole('button',{name:'Stage reviewed percentage prices'})).toBeDisabled();
    await percentage.getByRole('checkbox',{name:'I reviewed every exact proposed variant price.'}).check();
    await percentage.getByRole('button',{name:'Stage reviewed percentage prices'}).click();
    await expect(pricing.getByLabel('New price Lunch special Combo')).toHaveValue('7.20');
    await expect(pricing.getByLabel('New price Synthetic tea Regular')).toHaveValue('1.80');
    await expect(pricing.getByRole('button',{name:'Publish reviewed price revision'})).toBeDisabled();
    await pricing.getByRole('checkbox',{name:/I reviewed every new price/}).check();
    await pricing.getByRole('button',{name:'Publish reviewed price revision'}).click();
    await expect(pricing.getByText(/New menu edition published: 2 variant price changes/)).toBeVisible();
    const currentPrices=await manager.evaluate(async({tenant,station})=>(await fetch('/api/modules/food-truck-ops/register/stations/'+station+'/menus/active',{headers:{'X-Tenant-Id':tenant}})).json(),{tenant:fixture.tenant,station:fixture.station}) as Menu;
    expect(currentPrices.definition.items.find(i=>i.name==='Lunch special')!.variants[0].priceCents).toBe(720);
    expect(currentPrices.definition.items.find(i=>i.name==='Synthetic tea')!.variants[0].priceCents).toBe(180);

    await expect(cashier.getByRole('heading',{name:'Balance due $16.47'})).toBeVisible();
    expect(await cashier.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  }finally{
    for(const ctx of contexts)await ctx.close().catch(()=>undefined);
    if(server.exitCode===null){const exited=once(server,'exit');server.kill('SIGTERM');await exited;}
  }
});
