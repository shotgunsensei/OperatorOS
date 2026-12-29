import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { readFile } from 'node:fs/promises';

const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
const api=resolve(web,'../api');
const {build}=req('esbuild') as typeof import('esbuild');
const origin='https://food-register.invalid';
let fixture: {url:string;tenant:string;session:string;cookieName:string};
let server:ChildProcess;
let bundle:string;

test.beforeAll(async()=>{
  const compiled=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react'; import {createRoot} from 'react-dom/client';
    import Food from './src/components/industry/FoodTruckOperations';
    import {setActiveTenantId} from '@/lib/auth';
    const tenant=document.documentElement.dataset.tenant;
    setActiveTenantId(tenant);
    createRoot(document.getElementById('root')).render(<Food tenantId={tenant} canWrite={true}/>);
  `},bundle:true,write:false,outfile:'register-browser.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
  alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
  bundle=compiled.outputFiles[0].text;
  server=spawn(process.execPath,['--import','tsx','test/fixtures/serve-food-register-browser.ts'],{
    cwd:api,env:process.env,stdio:['ignore','pipe','pipe'],
  });
  fixture=await new Promise((resolveReady,reject)=>{
    const stdout=createInterface({input:server.stdout!});
    let errors='';
    server.stderr?.on('data',data=>{errors+=String(data);});
    server.once('error',reject);
    server.once('exit',value=>reject(new Error('Register fixture exited '+value+': '+errors.slice(-1500))));
    stdout.on('line',line=>{
      const prefix='register-fixture-ready ';
      if(line.startsWith(prefix))resolveReady(JSON.parse(line.slice(prefix.length)));
    });
  });
  expect(new URL(fixture.url).hostname).toBe('127.0.0.1');
});

test.afterAll(async()=>{
  if(!server||server.exitCode!==null)return;
  const exiting=once(server,'exit');
  server.kill('SIGTERM');
  const [code]=await exiting;
  expect(code).toBe(0);
});

test('signed-in phone recovers the actual persisted receipt after a dropped final cash response',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  await context.addCookies([{name:fixture.cookieName,value:fixture.session,url:origin,httpOnly:true,secure:true,sameSite:'Lax'}]);
  let cashAttempts=0,closeAttempts=0,closeReads=0,dropped=false,finalKey='',receiptId='',shiftLookupAttempts=0,misreadNextHeld=false,showStaleHeld=false;
  const tippedHolds:{path:string;body:unknown}[]=[];
  await page.route('**/*',async route=>{
    const request=route.request(), url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:`
      <!doctype html><html data-tenant="${fixture.tenant}"><meta name="viewport" content="width=device-width, initial-scale=1">
      <body style="margin:12px;background:#161a24;color:#fff;font:16px system-ui"><div id="root"></div></body></html>`});
    if(!url.pathname.startsWith('/api/modules/food-truck-ops/'))return route.abort();
    const response=await route.fetch({url:fixture.url+url.pathname.replace(/^\/api\//,'/v1/')+url.search,maxRedirects:0});
    if(url.pathname.endsWith('/receipt-lookup')&&url.searchParams.get('receiptId')===receiptId){
      shiftLookupAttempts++;
      if(shiftLookupAttempts===1){
        const wire=await response.json();
        return route.fulfill({response,json:{...wire,receipt:{...wire.receipt,drawerId:'synthetic-mismatch'}}});
      }
    }
    if(showStaleHeld&&request.method()==='PUT'&&/\/drawers\/[^/]+\/orders\/[^/]+$/.test(url.pathname)){
      const wire=await response.json();
      if(wire.quote?.lines?.[0]?.name==='Sweet tea'){
        tippedHolds.push({path:url.pathname,body:request.postDataJSON()});
        if(tippedHolds.length===1){expect(response.status()).toBe(201);return route.abort('failed');}
        expect(response.status()).toBe(200);
        showStaleHeld=false;
        return route.fulfill({response,json:{...wire,remainingCents:wire.remainingCents+100}});
      }
    }
    if(misreadNextHeld&&request.method()==='GET'&&/\/drawers\/[^/]+\/orders\/[^/]+$/.test(url.pathname)){
      misreadNextHeld=false;
      const wire=await response.json();
      return route.fulfill({response,json:{...wire,id:'synthetic-wrong-drawer-order'}});
    }
    if(url.pathname.endsWith('/cash')) {
      cashAttempts++;
      const command=request.postDataJSON() as {operationId:string;expectedVersion:number};
      if(command.expectedVersion===2) {
        expect(response.status()).toBe(200);
        const value=await response.json();
        expect(value.changeCents).toBe(133);
        if(!dropped){dropped=true;finalKey=command.operationId;receiptId=value.receiptId;return route.abort();}
        expect(command.operationId).toBe(finalKey);
        expect(value.receiptId).toBe(receiptId);
      }
    }
    if(url.pathname.endsWith('/close')&&request.method()==='PUT') {
      closeAttempts++;
      expect(request.postDataJSON()).toEqual({countedCents:3550});
      expect(response.status()).toBe(201);
      return route.abort();
    }
    if(url.pathname.endsWith('/close')&&request.method()==='GET'){
      closeReads++;
      expect(response.status()).toBe(200);
    }
    return route.fulfill({response});
  });
  async function openRegister() {
    await page.goto(origin);
    await page.addScriptTag({content:bundle});
    await page.getByRole('button',{name:'Open register'}).click();
  }
  await openRegister();
  await page.getByRole('textbox',{name:'Opening cash',exact:true}).fill('50.00');
  await page.getByRole('button',{name:'Open drawer'}).click();
  await page.getByRole('button',{name:/Taco combo/}).click();
  await page.getByRole('checkbox',{name:/^Beans(?:\s|$)/}).check();
  await page.getByRole('button',{name:'Add to ticket'}).click();
  await page.getByRole('button',{name:'Hold ticket'}).click();
  await expect(page.getByRole('button',{name:/Resume.*5.67/})).toBeVisible();
  await page.getByRole('button',{name:'Edit station menu'}).click();
  const editor=page.getByRole('form',{name:'Station menu editor'});
  await editor.getByLabel('Menu name').fill('Afternoon menu');
  await editor.getByRole('textbox',{name:'Variant price',exact:true}).fill('6.00');
  await editor.getByLabel('Marker style').selectOption('letter');
  await editor.getByLabel('Marker letter').selectOption('T');
  await editor.getByRole('button',{name:'Add menu item'}).click();
  await editor.getByText('Item 2',{exact:true}).click();
  const second=editor.locator('details').filter({has:page.getByText('Item 2',{exact:true})});
  await second.getByRole('textbox',{name:'Variant price',exact:true}).fill('2.00');
  await second.getByLabel('Pin as favorite').check();
  await second.getByLabel('Marker style').selectOption('number');
  await second.getByLabel('Marker number').selectOption('7');
  await second.getByLabel('Item name').fill('Sweet tea');
  await editor.getByRole('button',{name:'Add menu item'}).click();
  await editor.getByText('Item 3',{exact:true}).click();
  const third=editor.locator('details').filter({has:page.getByText('Item 3',{exact:true})});
  await third.getByRole('textbox',{name:'Variant price',exact:true}).fill('1.00');
  await third.getByLabel('Marker style').selectOption('icon');
  await third.getByLabel('Marker icon').selectOption('meal');
  await third.getByLabel('Item name').fill('Plain biscuit');
  await editor.getByRole('button',{name:'Move Sweet tea earlier'}).click();
  const draftItem=(name:string)=>editor.locator('summary').and(editor.getByText(name,{exact:true})).locator('..');
  await editor.getByText('Program quick-pick layout',{exact:true}).first().click();
  const layout=editor.getByRole('region',{name:'Program quick-pick layout'});
  await layout.getByLabel('Menu item to program').selectOption({label:'Taco combo - T'});
  await layout.getByLabel('Program marker').selectOption('number:7');
  await expect(layout.getByText('Swap: Taco combo gets 7; Sweet tea gets T.')).toBeVisible();
  await layout.getByRole('button',{name:'Swap draft quick picks'}).click();
  await expect(draftItem('Taco combo').getByLabel('Marker number')).toHaveValue('7');
  await expect(draftItem('Sweet tea').getByLabel('Marker letter')).toHaveValue('T');
  await layout.getByLabel('Program marker').selectOption('letter:T');
  await layout.getByRole('button',{name:'Swap draft quick picks'}).click();
  await layout.getByLabel('Menu item to program').selectOption({label:'Plain biscuit - Meal'});
  await layout.getByLabel('Program marker').selectOption('icon:drink');
  await layout.getByRole('button',{name:'Apply draft quick pick'}).click();
  await expect(draftItem('Plain biscuit').getByLabel('Marker icon')).toHaveValue('drink');
  await layout.getByLabel('Program marker').selectOption('icon:meal');
  await layout.getByRole('button',{name:'Apply draft quick pick'}).click();
  await layout.getByText('Program several quick picks together',{exact:true}).click();
  const series=layout.getByRole('region',{name:'Program several quick picks together'});
  await series.getByRole('button',{name:'Sweet tea · 7',exact:true}).click();
  await series.getByRole('button',{name:'Plain biscuit · Meal',exact:true}).click();
  await series.getByLabel('First available marker').selectOption('7');
  await expect(series.getByRole('group',{name:'Reviewed batch marker assignments'})).toContainText('8Plain biscuit');
  await series.getByRole('button',{name:'Apply reviewed marker series to draft'}).click();
  await expect(draftItem('Plain biscuit').getByLabel('Marker number')).toHaveValue('8');
  await layout.getByLabel('Menu item to program').selectOption({label:'Plain biscuit - 8'});
  await layout.getByLabel('Program marker').selectOption('icon:meal');
  await layout.getByRole('button',{name:'Apply draft quick pick'}).click();
  await editor.getByText('Program quick-pick layout',{exact:true}).first().click();

  await expect(draftItem('Taco combo').getByLabel('Marker letter')).toHaveValue('T');
  await expect(draftItem('Sweet tea').getByLabel('Marker number')).toHaveValue('7');
  await expect(draftItem('Plain biscuit').getByLabel('Marker icon')).toHaveValue('meal');
  type MenuItem={name:string;quickPickBadge?:{kind:string;value:string|number}};
  type MenuVersion={id:string;stationId:string;definition:{items:MenuItem[]}};
  const marks=(items:MenuItem[])=>Object.fromEntries(items.map(row=>[row.name,row.quickPickBadge]));
  const expectedMarks={'Taco combo':{kind:'letter',value:'T'},'Sweet tea':{kind:'number',value:7},
    'Plain biscuit':{kind:'icon',value:'meal'}};
  const published=page.waitForResponse(res=>res.request().method()==='PUT'&&
    /\/register\/stations\/[^/]+\/menus\/[^/]+$/.test(new URL(res.url()).pathname));
  await editor.getByRole('button',{name:'Publish menu'}).click();
  const publishResponse=await published;
  expect(publishResponse.status()).toBe(201);
  expect(marks((publishResponse.request().postDataJSON() as {items:MenuItem[]}).items)).toEqual(expectedMarks);
  const saved=await publishResponse.json() as MenuVersion;
  expect(marks(saved.definition.items)).toEqual(expectedMarks);
  const readActive=()=>page.evaluate(async({tenant,station})=>{
    const res=await fetch('/api/modules/food-truck-ops/register/stations/'+encodeURIComponent(station)+'/menus/active',
      {credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenant}});
    return {status:res.status,value:await res.json() as MenuVersion};
  },{tenant:fixture.tenant,station:saved.stationId});
  const liveRead=await readActive();
  expect(liveRead.status).toBe(200);expect(liveRead.value.id).toBe(saved.id);
  expect(marks(liveRead.value.definition.items)).toEqual(expectedMarks);
  await expect(editor.getByText('Active menu published. Existing tickets keep their original price.')).toBeVisible();
  await expect(page.getByRole('heading',{name:'Afternoon menu'})).toBeVisible();
  await expect(page.getByRole('group',{name:'Menu tiles'}).getByRole('button').first()).toHaveAccessibleName(/Sweet tea.*2.00/);
  await expect(page.getByRole('button',{name:/Taco combo.*6.00/}).locator('[data-quick-pick-mark="T"]')).toBeVisible();
  await expect(page.getByRole('button',{name:/Sweet tea.*2.00/}).locator('[data-quick-pick-mark="7"]')).toBeVisible();
  await expect(page.getByRole('button',{name:/Meal.*Plain biscuit.*1.00/}).locator('[data-quick-pick-mark="Meal"] svg')).toBeVisible();
  await page.getByRole('searchbox',{name:'Find a menu item'}).fill('7');
  await expect(page.getByRole('button',{name:/Taco combo.*6.00/})).toHaveCount(0);
  await expect(page.getByRole('button',{name:/Sweet tea.*2.00/})).toBeVisible();
  const quickSearch=page.getByRole('searchbox',{name:'Find a menu item'});
  await quickSearch.press('Enter');
  const keyboardDraft=page.getByRole('region',{name:'Ticket draft'});
  await expect(keyboardDraft.getByText('Sweet tea',{exact:true})).toBeVisible({timeout:2500});
  await expect(quickSearch).toBeEmpty();
  await keyboardDraft.getByRole('button',{name:'Remove Sweet tea 1'}).click();
  await quickSearch.fill('t');
  await quickSearch.press('Enter');
  await expect(page.getByRole('checkbox',{name:/^Beans(?:\s|$)/})).toBeVisible();
  await expect(keyboardDraft).toHaveCount(0);
  await expect(page.getByRole('heading',{name:'Taco combo',exact:true})).toBeFocused();
  await page.getByRole('button',{name:'Cancel',exact:true}).click();
  await quickSearch.fill('Meal');
  await quickSearch.press('Enter');
  await expect(keyboardDraft).toHaveCount(0);
  await quickSearch.clear();
  await page.getByText('Item availability',{exact:true}).click();
  const availability=page.getByRole('region',{name:'Item availability'});
  await availability.getByLabel('Counted units for Sweet tea').fill('0');
  await availability.getByRole('button',{name:'Record count for Sweet tea'}).click();
  await expect(availability.getByText('Physical count recorded. Checkout limits did not change.')).toBeVisible();
  await expect(availability.getByText(/^Counted 0 at /)).toBeVisible();
  await expect(page.getByRole('group',{name:'Menu tiles'}).getByRole('button',{name:/Sweet tea/})).toBeEnabled();
  await availability.getByRole('button',{name:'Mark sold out: Sweet tea'}).click();
  await expect(page.getByRole('group',{name:'Menu tiles'}).getByRole('button',{name:/Sweet tea/})).toBeDisabled();
  await quickSearch.fill('7');
  await quickSearch.press('Enter');
  await expect(page.getByRole('status').filter({hasText:'Sweet tea is sold out. Nothing was added.'})).toBeVisible();
  await expect(keyboardDraft).toHaveCount(0);
  await availability.getByRole('button',{name:'Restock Sweet tea'}).click();
  await expect(page.getByRole('group',{name:'Menu tiles'}).getByRole('button',{name:/Sweet tea/})).toBeEnabled();
  await quickSearch.clear();
  await page.getByText('Item availability',{exact:true}).click();
  await expect(page.getByRole('button',{name:/Resume.*5.67/})).toBeVisible();
  await openRegister();
  await expect(page.getByRole('heading',{name:'Afternoon menu'})).toBeVisible();
  const afterReload=await readActive();
  expect(afterReload.status).toBe(200);expect(afterReload.value.id).toBe(saved.id);
  expect(marks(afterReload.value.definition.items)).toEqual(expectedMarks);
  await expect(page.getByRole('button',{name:/Quick pick T.*Taco combo.*6.00/})).toBeVisible();
  await page.getByRole('button',{name:'Edit station menu'}).click();
  // Multi-item details reopen collapsed; let the browser expose the saved controls.
  for(const [item,label,value] of [['Taco combo','Marker letter','T'],['Sweet tea','Marker number','7'],['Plain biscuit','Marker icon','meal']]){
    const box=draftItem(item);
    await box.locator(':scope > summary').click();
    await expect(box.getByLabel(label)).toHaveValue(value);
  }
  await page.getByRole('button',{name:/Resume.*5.67/}).click();
  await page.getByLabel('Cash received').fill('2.00');
  await page.getByRole('button',{name:'Record cash'}).click();
  await expect(page.getByText('Balance due $3.67')).toBeVisible();
  await page.getByLabel('Cash received').fill('5.00');
  await page.getByRole('button',{name:'Record cash'}).click();
  await expect(page.getByRole('button',{name:'Check original cash result'})).toBeEnabled();
  await openRegister();
  await expect(page.getByLabel('Cash received')).toHaveCount(0);
  await page.getByRole('button',{name:'Check original cash result'}).click();
  await expect(page.getByText('Change due $1.33',{exact:true})).toBeVisible();
  const original=page.getByRole('article',{name:'Receipt'});
  await expect(original.getByText('Receipt '+receiptId,{exact:true})).toBeVisible();
  await expect(original.getByText(/Applied/)).toHaveCount(2);
  expect(cashAttempts).toBe(2);
  await original.getByRole('button',{name:'Review selections for a new order'}).click();
  const repeatOrder=original.getByRole('region',{name:'Repeat original receipt selections'});
  await expect(repeatOrder.getByText('Estimated current total $6.75 with no tip or discount.')).toBeVisible();
  await repeatOrder.getByRole('button',{name:'Start new ticket with these choices'}).click();
  const repeatDraft=page.getByRole('region',{name:'Ticket draft'});
  await expect(repeatDraft.getByText('Taco combo',{exact:true})).toBeVisible();
  await expect(repeatDraft.getByText(/Beans/)).toBeVisible();
  await expect(repeatDraft.getByLabel('Optional cash tip (dollars)')).toBeEmpty();
  await expect(repeatDraft.getByLabel('Ticket note')).toBeEmpty();
  await expect(repeatDraft.getByLabel('Order type')).toHaveValue('walk-up');
  await repeatDraft.getByRole('button',{name:'Remove Taco combo 1'}).click();
  expect(cashAttempts).toBe(2);
  await page.getByText('Cash movements',{exact:true}).click();
  await page.getByLabel('Movement type').selectOption('drop');
  await page.getByLabel('Movement amount').fill('20.00');
  await page.getByLabel('Movement reason').fill('Moved to safe');
  await page.getByRole('button',{name:'Record cash movement'}).click();
  await expect(page.getByText('Cash movement recorded.')).toBeVisible();
  const simpleTile=page.getByRole('group',{name:'Menu tiles'}).getByRole('button',{name:/Sweet tea.*2.00/});
  await expect(simpleTile.locator('[data-quick-pick-mark="7"]')).toBeVisible();
  await simpleTile.click();
  await expect(page.getByRole('region',{name:'Ticket draft'}).getByText('Sweet tea',{exact:true})).toBeVisible();
  const tip=page.getByLabel('Optional cash tip (dollars)');
  const liveDraftPrice=page.getByRole('region',{name:'Current draft price review'});
  await expect(tip).toBeEmpty();
  await expect(liveDraftPrice).toContainText('Estimated total $2.16');
  await expect(liveDraftPrice).toContainText('Items $2.00 · Tax $0.16 · Requested tip $0.00');
  await tip.fill('0.501');
  await expect(liveDraftPrice).toHaveCount(0);
  await page.getByRole('button',{name:'Hold ticket'}).click();
  await expect(page.getByRole('alert').filter({hasText:'with up to two decimal places'})).toBeVisible();
  expect(tippedHolds).toHaveLength(0);
  await tip.fill('0.50');
  await expect(liveDraftPrice).toContainText('Estimated total $2.66');
  showStaleHeld=true;
  await page.getByRole('button',{name:'Hold ticket'}).click();
  await expect(page.getByRole('button',{name:'Retry holding ticket'})).toBeVisible();
  await expect(tip).toBeDisabled();
  await page.getByRole('button',{name:'Retry holding ticket'}).click();
  await expect(page.getByRole('alert').filter({hasText:'Could not verify this exact held ticket.'})).toBeVisible();
  await expect(page.getByLabel('Cash received')).toHaveCount(0);
  await page.getByRole('button',{name:'Check original hold'}).click();
  await expect(page.getByRole('region',{name:'Held tickets'}).getByRole('button',{name:/Resume Sweet tea.*2.66/})).toBeVisible();
  expect(tippedHolds).toHaveLength(2);
  expect(tippedHolds[1]).toEqual(tippedHolds[0]);
  expect(tippedHolds[0].body).toMatchObject({tipCents:50});

  const resumeTea=page.getByRole('region',{name:'Held tickets'}).getByRole('button',{name:/Resume Sweet tea/});
  const priorCashAttempts=cashAttempts;
  misreadNextHeld=true;
  await resumeTea.click();
  await expect(page.getByRole('alert').filter({hasText:'Could not verify this exact held ticket.'})).toBeVisible();
  await expect(page.getByLabel('Cash received')).toHaveCount(0);
  const exactHeld=page.waitForResponse(res=>res.request().method()==='GET'&&/\/drawers\/[^/]+\/orders\/[^/]+$/.test(new URL(res.url()).pathname));
  await resumeTea.click();
  const reopened=await exactHeld;
  expect(reopened.status()).toBe(200);
  const wire=await reopened.json();
  expect(wire.remainingCents).toBe(266);
  expect(wire.quote).toMatchObject({taxCents:16,tipCents:50,totalCents:266});
  expect(wire.id).toBe(new URL(reopened.url()).pathname.split('/').at(-1));
  await expect(page.getByLabel('Cash received')).toBeVisible();
  await expect(page.getByText('This ticket changed. Check the current balance before taking cash.')).toHaveCount(0);
  await expect(page.getByText('Balance due $2.66')).toBeVisible();
  await expect(page.getByText('Original cash tip $0.50 · Original tax $0.16')).toBeVisible();
  expect(cashAttempts).toBe(priorCashAttempts);
  await page.getByText('Void unpaid ticket',{exact:true}).click();
  await page.getByLabel('Void reason').fill('Synthetic void for shift audit');
  await page.getByRole('button',{name:'Confirm void'}).click();
  await expect(page.getByText('Unpaid ticket voided.',{exact:true})).toBeVisible();
  await page.getByLabel('Counted cash').fill('35.50');
  await expect(page.getByText('Expected $35.67',{exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Close drawer'}).click();
  const recoverClose=page.getByRole('button',{name:'Check saved drawer close'});
  await expect(recoverClose).toBeEnabled();
  await expect(page.getByRole('button',{name:/Taco combo/})).toHaveCount(0);
  await recoverClose.click();
  await expect(page.getByText('Expected $35.67',{exact:true})).toBeVisible();
  expect(closeAttempts).toBe(1);
  expect(closeReads).toBe(1);
  await expect(page.getByText('Short $0.17',{exact:true})).toBeVisible();
  await expect(original).toHaveCount(0);
  await page.getByText('Original receipts',{exact:true}).click();
  await page.getByRole('button',{name:'Find recent receipts'}).click();
  await expect(page.getByRole('button',{name:/Receipt .* \$5\.67/})).toHaveCount(1);
  await page.getByRole('button',{name:/Receipt .* \$5\.67/}).click();
  await expect(original.getByText('Receipt '+receiptId,{exact:true})).toBeVisible();
  await openRegister();
  await page.getByText('Shift history and receipt lookup',{exact:true}).click();
  const history=page.getByRole('region',{name:'Shift history and receipt lookup'});
  await history.getByRole('button',{name:'Load closed shifts'}).click();
  await history.getByText('Station daily cash close',{exact:true}).click();
  const dayClose=history.getByRole('region',{name:'Station daily cash close'});
  await dayClose.getByRole('button',{name:'Compare sealed drawers'}).click();
  await expect(dayClose.getByRole('heading',{name:'Verified sealed drawers (1)'})).toBeVisible();
  await expect(dayClose.getByText('Expected cash $35.67 · Cashier counted $35.50 · Difference −$0.17')).toBeVisible();
  await expect(dayClose.getByRole('heading',{name:'Still open, not counted (0)'})).toBeVisible();
  await expect(history.getByText('Counted $35.50 · Expected $35.67 · Short $0.17',{exact:true})).toBeVisible();
  await history.getByText('Unpaid void review',{exact:true}).click();
  const voidReview=history.getByRole('region',{name:'Unpaid void review'});
  await voidReview.getByRole('button',{name:'Load unpaid voids'}).click();
  await expect(voidReview.getByText('Original reason: Synthetic void for shift audit',{exact:true})).toBeVisible();
  await expect(voidReview.getByText('Awaiting independent manager review.')).toBeVisible();
  await expect(voidReview.getByRole('button',{name:'Seal void review'})).toHaveCount(0);
  await history.getByText('Blind-close discrepancy',{exact:true}).first().click();
  const discrepancy=history.getByRole('region',{name:'Blind-close discrepancy'});
  const auditResponse=page.waitForResponse(response=>new URL(response.url()).pathname.endsWith('/discrepancy') && response.request().method()==='GET');
  await discrepancy.getByRole('button',{name:'Load discrepancy review'}).click();
  const auditResult=await auditResponse;
  expect(auditResult.status(),(await auditResult.text()).slice(0,500)).toBe(200);
  await expect(discrepancy.getByText(/Original cashier: /)).toBeVisible();
  await expect(discrepancy.getByText('−$0.17',{exact:true})).toBeVisible();
  const discrepancyForm=discrepancy.getByRole('form',{name:'Document discrepancy'});
  await discrepancyForm.getByLabel('Documented outcome').selectOption('followup_required');
  await discrepancyForm.getByLabel('Internal source reference').fill('PHONE-TILL-LOG');
  await discrepancyForm.getByLabel('Review reason').fill('Compared signed count sheet and register record');
  await discrepancyForm.getByRole('checkbox').check();
  await discrepancyForm.getByRole('button',{name:'Save discrepancy audit'}).click();
  await expect(discrepancy.getByText('Audit entry saved. The sealed drawer variance is unchanged.',{exact:true})).toBeVisible();
  await expect(discrepancy.getByText('Review 1 · Follow-up required',{exact:true})).toBeVisible();
  await expect(discrepancy.getByText('Internal reference PHONE-TILL-LOG',{exact:true})).toBeVisible();
  await expect(history.getByText('Counted $35.50 · Expected $35.67 · Short $0.17',{exact:true})).toBeVisible();
  await expect(discrepancy.getByRole('link')).toHaveCount(0);
  const closeDownload=page.waitForEvent('download');
  await history.getByRole('button',{name:'Download drawer close CSV'}).click();
  const closingCsv=await closeDownload;
  const path=await closingCsv.path();
  const [headers,row]=String(await readFile(path,'utf8')).trim().split('\r\n').map(line=>line.split(','));
  expect(headers).toEqual(['station_id','drawer_id','opened_at_utc','closed_at_utc','opening_float_cents',
    'applied_cash_cents','cash_movement_net_cents','cash_refunded_cents','expected_cents','counted_cents','variance_cents']);
  expect(row).toHaveLength(headers.length);
  expect(closingCsv.suggestedFilename()).toBe('drawer-close-'+row[1]+'.csv');
  expect(row.slice(4)).toEqual(['5000','567','-2000','0','3567','3550','-17']);
  await history.getByText('Safe-drop handoff',{exact:true}).click();
  const handoff=history.getByRole('region',{name:'Safe-drop handoff'});
  await handoff.getByRole('button',{name:'Load recorded safe drops'}).click();
  await expect(handoff.getByText(/^Recorded drop \$20\.00/)).toBeVisible();
  await expect(handoff.getByText('Awaiting independent manager receipt.')).toBeVisible();
  await expect(handoff.getByRole('button',{name:'Record independent receipt'})).toHaveCount(0);
  await history.getByRole('button',{name:'View cash movement audit'}).click({timeout:3000});
  const audit=history.getByRole('region',{name:'Cash movement audit'});
  await expect(audit.getByText('Safe drop · $20.00',{exact:true})).toBeVisible();
  await expect(audit.getByText('Moved to safe',{exact:true})).toBeVisible();
  await expect(audit.getByText(/^By .+ · /)).toBeVisible();
  await expect(history.getByLabel('Receipt or order ID')).toBeEmpty();
  await history.getByRole('button',{name:'View original receipts',exact:true}).click();
  const shiftReceipts=history.getByRole('region',{name:'Original receipts for this closed shift'});
  await expect(shiftReceipts.getByRole('button',{name:/^Receipt /})).toHaveCount(1);
  const copiedRef='Receipt '+receiptId.slice(-6).toUpperCase()+' · $5.67';
  const jump=shiftReceipts.getByRole('button',{name:copiedRef,exact:false});
  const selectedOriginal=history.getByRole('article',{name:'Original receipt details'});
  await jump.click();
  await expect(history.getByRole('alert').filter({hasText:'The receipt does not match this closed drawer.'})).toBeVisible();
  await expect(selectedOriginal).toHaveCount(0);
  await jump.click();
  await expect(selectedOriginal.getByRole('heading',{name:'Original receipt '+receiptId})).toBeFocused();
  await expect(selectedOriginal.getByText('Read-only original from this closed shift. No cash or receipt records are changed.')).toBeVisible();
  await expect(selectedOriginal.getByRole('button',{name:/Record cash refund|Confirm cash refund/})).toHaveCount(0);
  await expect(history.getByLabel('Receipt or order ID')).toBeEmpty();
  const refundAtLookup=history.getByRole('status',{name:'Cash refund status at lookup'});
  await expect(refundAtLookup.getByText('No cash refund recorded at lookup.')).toBeVisible();
  await expect(history.getByRole('button',{name:'Download original receipt'})).toBeVisible();
  await page.getByRole('button',{name:'Set up a register station'}).click();
  const setup=page.getByRole('form',{name:'Station setup'});
  await setup.getByLabel('Station name').fill('Festival window');
  await expect(setup.getByLabel('Assigned cashier').locator('option')).toHaveCount(2);
  await setup.getByLabel('Assigned cashier').selectOption({index:1});
  await setup.getByRole('button',{name:'Create station'}).click();
  await expect(page.getByText(/Station Festival window created\. Open the new station/)).toBeVisible();
  await expect(page.getByLabel('Register station').locator('option',{hasText:'Festival window'})).toHaveCount(1);
  const newStation=page.getByLabel('Register station');
  await expect(newStation.locator('option:checked')).toHaveText('Festival window');
  await expect(page.getByRole('region',{name:'Manager station setup and menu'})).toBeFocused();
  await page.getByText('Correct a new station label',{exact:true}).click();
  const labelDesk=page.getByRole('region',{name:'Review and correct station label'});
  await labelDesk.getByRole('button',{name:'Review current station label'}).click();
  await labelDesk.getByLabel('Corrected station name').fill('Festival service window');
  await labelDesk.getByRole('checkbox',{name:/I reviewed this exact station/}).check();
  await labelDesk.getByRole('button',{name:'Record reviewed station label correction'}).click();
  await expect(newStation.locator('option:checked')).toHaveText('Festival service window');
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
