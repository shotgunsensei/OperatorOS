import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),origin='https://food-stop-contribution.invalid';
test('manager drills into exact reviewed stop receipt and documented item refund, with ingredient cost evidence',async({page,context,request})=>{
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
  import React from 'react';import {createRoot} from 'react-dom/client';import Trace from './src/components/industry/FoodTruckStopItemTrace';import Pair from './src/components/industry/FoodTruckStationPair';
  import {setActiveTenantId} from '@/lib/auth';const {tenant,stop}=document.documentElement.dataset;setActiveTenantId(tenant);
  createRoot(document.getElementById('root')).render(<><Trace tenant={tenant} stop={stop}/><Pair tenant={tenant}/></>);
 `},bundle:true,write:false,outfile:'food-stop-contribution.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')}});
 const server=spawn(process.execPath,['--import','tsx','test/fixtures/serve-food-register-browser.ts','--pickup-disposition'],{cwd:resolve(web,'../api'),
  env:{...process.env,OPERATOROS_FOOD_CASH_REFUND_SPLIT_ENABLED:'1'},stdio:['ignore','pipe','pipe']});
 try{
  const f=await new Promise<{url:string;tenant:string;station:string;menu:string;session:string;managerSession:string;foreignSession:string;foreignTenant:string;cookieName:string;completedReleaseSteps:number;cashierId:string}>((ready,reject)=>{
   let errors='';server.stderr?.on('data',d=>errors+=String(d));server.once('error',reject);server.once('exit',code=>reject(Error('Fixture exited '+code+': '+errors.slice(-1500))));
   createInterface({input:server.stdout!}).on('line',l=>{if(l.startsWith('register-fixture-ready '))ready(JSON.parse(l.slice('register-fixture-ready '.length)));});
  });
  expect(new URL(f.url).hostname).toBe('127.0.0.1');expect(f.completedReleaseSteps).toBeGreaterThanOrEqual(138);
  const base='/v1/modules/food-truck-ops',root=base+'/register',station=root+'/stations/'+f.station,stock=station+'/stock';
  const call=async(method:string,path:string,data?:object,session=f.managerSession,tenant=f.tenant)=>{const r=await request.fetch(f.url+path,{method,data,headers:{cookie:f.cookieName+'='+session,'x-tenant-id':tenant}});return {status:r.status(),wire:await r.json()};};
  const tea=randomUUID(),cups=randomUUID();for(const [id,name,unit,qty] of [[tea,'Tea leaf','g',100],[cups,'Drink cup','each',10]] as const){
   expect((await call('PUT',stock+'/ingredients/'+id,{name,unit,lowStockAt:null})).status).toBe(201);expect((await call('PUT',stock+'/ingredients/'+id+'/movements/'+randomUUID(),{kind:'count',quantity:qty,revision:0,reason:'Initial stock'})).status).toBe(201);
  }
  expect((await call('PUT',stock+'/menus/'+f.menu+'/recipes/'+randomUUID(),{baseRecipeId:null,itemId:'tea',variantId:'regular',batchYield:1,ingredients:[{ingredientId:tea,quantity:25},{ingredientId:cups,quantity:1}]})).status).toBe(201);
  const drawer=randomUUID(),d=root+'/drawers/'+drawer;expect((await call('PUT',station+'/drawers/'+drawer,{floatCents:5000},f.session)).status).toBe(201);
  const teaLine={itemId:'tea',variantId:'regular',quantity:1,modifierIds:[]};
  async function sell(lines:object[],amount:number){const order=randomUUID(),path=d+'/orders/'+order;
   expect((await call('PUT',path,{expectedMenuId:f.menu,channel:'walk-up',note:'',tipCents:0,lines},f.session)).status).toBe(201);
   const paid=await call('POST',path+'/cash',{operationId:randomUUID(),expectedVersion:1,receivedCents:amount},f.session);expect(paid.status).toBe(200);return {order,receipt:paid.wire.receiptId as string};}
  const single=await sell([teaLine],300),mixed=await sell([teaLine,{itemId:'taco',variantId:'regular',quantity:1,modifierIds:['beans']}],800);
  const day=new Date().toISOString().slice(0,10),cost=stock+'/drawers/'+drawer+'/receipts/'+single.receipt+'/cost-evidence/';
  const costBundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';import Cost from './src/components/industry/FoodTruckReceiptCost';
    import {setActiveTenantId} from '@/lib/auth';setActiveTenantId(${JSON.stringify(f.tenant)});
    createRoot(document.getElementById('root')).render(<Cost tenant={${JSON.stringify(f.tenant)}} station={${JSON.stringify(f.station)}} drawer={${JSON.stringify(drawer)}} receipt={${JSON.stringify(single.receipt)}}/>);
  `},bundle:true,write:false,outfile:'food-cost-batch.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')}});
  await context.addCookies([{name:f.cookieName,value:f.managerSession,url:origin,httpOnly:true,secure:true,sameSite:'Lax'}]);await page.setViewportSize({width:390,height:844});
  await page.route('**/*',async route=>{const u=new URL(route.request().url());if(u.origin!==origin)return route.abort();
   if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>'});
   if(!u.pathname.startsWith('/api/modules/food-truck-ops/'))return route.abort();return route.fulfill({response:await route.fetch({url:f.url+u.pathname.replace(/^\/api\//,'/v1/')+u.search,maxRedirects:0})});});
  await page.goto(origin);await page.addScriptTag({content:costBundle.outputFiles[0].text});
  await page.getByRole('button',{name:'Load recipe estimate'}).click();
  await page.getByText('Attach multiple ingredient purchase records',{exact:true}).click();
  const costDesk=page.getByRole('region',{name:'Attach multiple ingredient purchase records'});
  for(const [name,unit,source,cents,quantity] of [['Tea leaf','g','TEA-PURCHASE-01','400','100'],['Drink cup','each','CUP-PURCHASE-01','50','5']]){
    await costDesk.getByLabel(new RegExp(name+': used')).check();
    await costDesk.getByLabel('Purchase date for '+name).fill(day);await costDesk.getByLabel('Purchase source for '+name).fill(source);
    await costDesk.getByLabel('Net cents for '+name).fill(cents);await costDesk.getByLabel('Purchased '+unit+' for '+name).fill(quantity);
    await costDesk.getByLabel(new RegExp('I checked the original source for '+name)).check();
  }
  let originalBatch:unknown;
  await page.route('**/cost-evidence-batches/*',async route=>{const out=await route.fetch({url:f.url+new URL(route.request().url()).pathname.replace(/^\/api\//,'/v1/'),maxRedirects:0});
    expect(out.status()).toBe(201);originalBatch=await out.json();await route.abort();},{times:1});
  await costDesk.getByRole('button',{name:'Record reviewed purchase evidence batch'}).click();
  await expect(costDesk.getByRole('button',{name:'Retry original purchase evidence batch'})).toBeVisible();
  const replay=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/cost-evidence-batches/'));
  await costDesk.getByRole('button',{name:'Retry original purchase evidence batch'}).click();
  const recovered=await replay;expect(recovered.status()).toBe(200);expect(await recovered.json()).toEqual(originalBatch);
  await expect(page.getByText('Estimated ingredient cost $1.10',{exact:true})).toBeVisible();
  expect((await call('GET',cost.replace(/\/$/,''))).wire.estimatedCents).toBe('110');
  await page.unroute('**/*');
  for(const [r,amount,items,tax] of [[single,55,50,5],[mixed,50,50,0]] as const){const refund=randomUUID();
   expect((await call('PUT',d+'/receipts/'+r.receipt+'/cash-refunds/'+refund,{amountCents:amount,reason:'Synthetic documented refund'})).status).toBe(201);
   const split=station+'/drawers/'+drawer+'/receipts/'+r.receipt+'/cash-refunds/'+refund+'/split-evidence/'+randomUUID();
   expect((await call('PUT',split,{expectedRefundCents:amount,itemsCents:items,taxCents:tax,tipCents:0,sourceDate:day,sourceRef:'RETURN-001',evidenceConfirmed:true})).status).toBe(201);
  }
  expect((await call('PUT',d+'/close',{countedCents:5894},f.session)).wire).toMatchObject({expectedCents:5894,varianceCents:0});
  const data={date:day,startTime:'10:00',location:'Synthetic stop',lead:'Fixture employee',brief:'',ordersServed:null,closeout:''};
  async function closedStop(title:string){const record=await call('POST',base+'/industry-operations',{kind:'service_event',title,data});expect(record.status).toBe(201);const p=base+'/industry-operations/'+record.wire.id;
   expect((await call('PATCH',p,{expectedVersion:1,status:'prepping'})).status).toBe(200);
   const prep=await call('POST',base+'/industry-operations',{kind:'prep_item',title:'Fixture prep',data:{eventId:record.wire.id,quantity:1,unit:'batch',assignedTo:'Fixture staff',handoff:''}});expect(prep.status).toBe(201);
   expect((await call('PATCH',base+'/industry-operations/'+prep.wire.id,{expectedVersion:1,status:'ready'})).status).toBe(200);
   expect((await call('PATCH',p,{expectedVersion:2,status:'serving'})).status).toBe(200);
   expect((await call('PATCH',p,{expectedVersion:3,status:'closed',data:{...data,ordersServed:2,closeout:'Verified close'}})).status).toBe(200);return record.wire.id as string;}
  const stop=await closedStop('Contribution test stop'),other=await closedStop('Unlinked stop');
  expect((await call('POST',base+'/industry-operations',{kind:'event_actuals',title:'Direct cost actuals',data:{eventId:stop,salesCents:null,foodCents:110,laborCents:0,feesCents:0}})).status).toBe(201);
  const ledger=root+'/stop-ledgers/'+stop;expect((await call('PUT',ledger+'/drawers/'+drawer+'/'+randomUUID(),{action:'link',revision:0,reason:'Exact closed drawer'})).status).toBe(201);
  const report=(await call('GET',ledger)).wire;expect(report).toMatchObject({state:'needs_review',cash:{grossCents:999,refundCents:105,varianceDrawers:0}});
  const key={stationId:f.station,menuId:f.menu,itemId:'tea',variantId:'regular'},query='?'+new URLSearchParams(key),detail=ledger+'/item-trace/evidence/';
  const before=await call('GET',detail+single.receipt+query);expect(before.status,JSON.stringify(before.wire)).toBe(200);expect(before.wire.item.contributionCents).toBeNull();
  expect((await call('PUT',ledger+'/reviews/'+randomUUID(),{basisDigest:report.basisDigest,allCashDrawers:true,reason:'Physical cash and direct costs reviewed'})).status).toBe(201);
  const otherStation=randomUUID(),otherMenu=randomUUID(),otherDrawer=randomUUID(),otherStationPath=root+'/stations/'+otherStation,otherDrawerPath=root+'/drawers/'+otherDrawer;
  expect((await call('PUT',otherStationPath,{label:'Second truck',cashierId:f.cashierId})).status).toBe(201);
  expect((await call('PUT',otherStationPath+'/menus/'+otherMenu,{label:'Second truck menu',effectiveAt:null,favoriteItemIds:['tea'],taxBasisPoints:0,items:[{id:'tea',name:'Synthetic tea',allergyNotes:'',variants:[{id:'regular',name:'Regular',priceCents:200}],modifierGroups:[]}]})).status).toBe(201);
  expect((await call('PUT',otherStationPath+'/drawers/'+otherDrawer,{floatCents:1000},f.session)).status).toBe(201);
  const otherOrder=otherDrawerPath+'/orders/'+randomUUID();expect((await call('PUT',otherOrder,{expectedMenuId:otherMenu,channel:'walk-up',note:'',tipCents:50,lines:[teaLine]},f.session)).status).toBe(201);expect((await call('POST',otherOrder+'/cash',{operationId:randomUUID(),expectedVersion:1,receivedCents:250},f.session)).status).toBe(200);expect((await call('PUT',otherDrawerPath+'/close',{countedCents:1250},f.session)).status).toBe(201);
  const rightStop=await closedStop('Second truck reviewed stop'),rightLedger=root+'/stop-ledgers/'+rightStop;expect((await call('PUT',rightLedger+'/drawers/'+otherDrawer+'/'+randomUUID(),{action:'link',revision:0,reason:'Exact second truck drawer'})).status).toBe(201);
  const rightActuals={eventId:rightStop,salesCents:null,foodCents:100,laborCents:50,feesCents:null};const rightCost=await call('POST',base+'/industry-operations',{kind:'event_actuals',title:'Second truck recorded costs',data:rightActuals});expect(rightCost.status).toBe(201);
  const paired=root+'/station-pair-comparison?'+new URLSearchParams({left:f.station,right:otherStation,from:day,through:day,leftStops:stop,rightStops:rightStop});let pair=await call('GET',paired);expect(pair.status).toBe(200);expect(pair.wire).toMatchObject({state:'withheld',left:{totals:null},right:{totals:null}});expect((await call('GET',rightLedger)).wire.state).toBe('direct_costs_missing');
  expect((await call('PATCH',base+'/industry-operations/'+rightCost.wire.id,{expectedVersion:rightCost.wire.version,data:{...rightActuals,feesCents:10}})).status).toBe(200);
  const rightReport=(await call('GET',rightLedger)).wire;expect(rightReport.state).toBe('needs_review');expect((await call('PUT',rightLedger+'/reviews/'+randomUUID(),{basisDigest:rightReport.basisDigest,allCashDrawers:true,reason:'Second native drawer and costs reviewed'})).status).toBe(201);
  pair=await call('GET',paired);expect(pair.status).toBe(200);expect(pair.wire).toMatchObject({state:'reviewed',left:{totals:{grossCents:'999',refundCents:'105',netAfterRefundsCents:'894',originalItemSalesCents:'925',originalTaxCents:'74',originalTipCents:'0',refundItemCents:'100',refundTaxCents:'5',refundTipCents:'0',beforeTaxAndTipsCents:'825',taxCents:'69',foodCents:'110',laborCents:'0',feesCents:'0',reviewedContributionCents:'715'}},right:{totals:{grossCents:'250',refundCents:'0',tipCents:'50',foodCents:'100',laborCents:'50',feesCents:'10',reviewedContributionCents:'40'}}});expect((await call('GET',paired,undefined,f.session)).status).toBe(403);
  const verified=await call('GET',detail+single.receipt+query);expect(verified.status,JSON.stringify(verified.wire)).toBe(200);
  expect(verified.wire).toMatchObject({stopId:stop,key,reviewed:true,receipt:{id:single.receipt,totalCents:216,tenders:[{receivedCents:300,appliedCents:216,changeCents:84}]},
   item:{originalCents:'200',itemRefundCents:50,netCents:'150',ingredientCents:'110',contributionCents:'40',components:expect.arrayContaining([
    expect.objectContaining({ingredientId:tea,quantity:25,costCents:'100',sourceRef:'TEA-PURCHASE-01'}),expect.objectContaining({ingredientId:cups,quantity:1,costCents:'10',sourceRef:'CUP-PURCHASE-01'})])}});
  expect((await call('GET',detail+mixed.receipt+query)).wire.item).toMatchObject({itemRefundCents:null,netCents:null,contributionCents:null});
  expect((await call('GET',root+'/stop-ledgers/'+other+'/item-trace/evidence/'+single.receipt+query)).status).toBe(404);
  expect((await call('GET',detail+single.receipt+'?'+new URLSearchParams({...key,itemId:'taco'}))).status).toBe(404);
  expect((await call('GET',detail+single.receipt+query,undefined,f.session)).status).toBe(403);
  expect((await call('GET',detail+single.receipt+query,undefined,f.foreignSession,f.foreignTenant)).status).toBe(404);
  await context.addCookies([{name:f.cookieName,value:f.managerSession,url:origin,httpOnly:true,secure:true,sameSite:'Lax'}]);await page.setViewportSize({width:390,height:844});
  await page.route('**/*',async route=>{const u=new URL(route.request().url());if(u.origin!==origin)return route.abort();
   if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html data-tenant="${f.tenant}" data-stop="${stop}"><meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>`});
   if(!u.pathname.startsWith('/api/modules/food-truck-ops/'))return route.abort();return route.fulfill({response:await route.fetch({url:f.url+u.pathname.replace(/^\/api\//,'/v1/')+u.search,maxRedirects:0})});});
  await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});await page.getByRole('button',{name:'Load item trace'}).click();
  const item=page.getByRole('article').filter({has:page.getByRole('heading',{name:/Synthetic tea/})});await item.getByRole('button',{name:'Inspect original receipt evidence'}).click();
  const panel=page.getByRole('region',{name:'Open original receipt '+single.receipt});await panel.getByRole('button',{name:'Open original receipt and costs'}).click();
  const exact=panel.getByRole('article',{name:'Verified stop receipt and costs'});await expect(exact).toContainText('Original total $2.16');await expect(exact).toContainText('TEA-PURCHASE-01');await expect(exact).toContainText('Original ingredient use: 25 g; allocated cost $1.00');
  await expect(exact.getByText('$0.40',{exact:true})).toBeVisible();
  const download=page.waitForEvent('download');await exact.getByRole('button',{name:'Download original receipt'}).click();expect((await download).suggestedFilename()).toBe('receipt-'+single.receipt+'.txt');
  await page.locator('summary').filter({hasText:'Compare two stations'}).click();const pairDesk=page.getByRole('region',{name:'Compare two stations'});await pairDesk.getByRole('button',{name:'Load truck stations'}).click();await pairDesk.getByRole('combobox',{name:'Station 1',exact:true}).selectOption(f.station);await pairDesk.getByRole('combobox',{name:'Station 2',exact:true}).selectOption(otherStation);await pairDesk.getByLabel('From local date').fill(day);await pairDesk.getByLabel('Through local date').fill(day);await pairDesk.getByRole('button',{name:'Find closed stops for both stations'}).click();await pairDesk.getByLabel(/Contribution test stop/).check();await pairDesk.getByLabel(/Second truck reviewed stop/).check();await pairDesk.getByRole('button',{name:'Compare selected stations'}).click();await expect(pairDesk.getByRole('article',{name:'Side window comparison'})).toContainText('$7.15');await expect(pairDesk.getByRole('article',{name:'Side window comparison'})).toContainText('$1.05');await expect(pairDesk.getByRole('article',{name:'Second truck comparison'})).toContainText('$0.40');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
 }finally{if(server.exitCode===null){const done=once(server,'exit');server.kill('SIGTERM');await done;}}
});
