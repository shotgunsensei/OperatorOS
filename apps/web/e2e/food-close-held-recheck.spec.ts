import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

test('390px drawer close refusal checks exact held tickets without submitting another count',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41996';
  const tenant='synthetic-close-recheck',station='station',drawer='drawer';
  const prefix='/api/modules/food-truck-ops/register/';
  const order={id:'order-other-till',remainingCents:475,version:1,quote:{lines:[{name:'Synthetic soup'}]}};
  const writes:{path:string;body:unknown}[]=[];
  const reads:(string|null)[]=[];
  let phase:'initial'|'blocked'|'unknown'|'resolved'='initial';
  const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Register from './src/components/industry/FoodTruckRegister';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Register tenantId={${JSON.stringify(tenant)}} canWrite={true} canManage={false}/>);
  `},bundle:true,write:false,outfile:'food-close-recheck.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    const path=url.pathname.slice(prefix.length), method=req.method();
    if(!url.pathname.startsWith(prefix))return route.abort();
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(method!=='GET')writes.push({path,body:req.postDataJSON()});
    if(path==='stations'&&method==='GET')return route.fulfill({json:{stations:[
      {id:station,label:'Test truck',assignedToYou:true,activeDrawer:{id:drawer,floatCents:1000}}],nextCursor:null}});
    if(path==='stations/'+station+'/menus/active'&&method==='GET')return route.fulfill({json:{
      id:'menu',availability:[],definition:{label:'Test menu',items:[],favoriteItemIds:[]}}});
    if(path==='drawers/'+drawer+'/orders'&&method==='GET'){
      const after=url.searchParams.get('after');reads.push(after);
      if(phase==='blocked')return route.fulfill({json:after===null?{orders:[],nextCursor:order.id}:{orders:[order],nextCursor:null}});
      if(phase==='unknown')return route.fulfill({status:503,json:{code:'REGISTER_RETRY',error:'Unavailable'}});
      return route.fulfill({json:{orders:[],nextCursor:null}});
    }
    if(path==='drawers/'+drawer+'/close'&&method==='PUT'){
      if(phase==='initial'){phase='blocked';return route.fulfill({status:409,json:{
        code:'REGISTER_DRAWER_ORDERS_PENDING',error:'Resolve the unfinished tickets before closing the drawer.'}});}
      if(phase==='resolved')return route.fulfill({status:201,json:{drawerId:drawer,closedAt:'2026-12-14T00:00:00Z',openingFloatCents:1000,appliedCashCents:0,movementNetCents:0,
        refundedCashCents:0,countedCents:1000,expectedCents:1000,varianceCents:0}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);
  await page.addScriptTag({content:built.outputFiles[0].text});
  const held=page.getByRole('region',{name:'Held tickets'});
  const blind=page.getByRole('form',{name:'Blind cash count'});
  const close=blind.getByRole('button',{name:'Close drawer',exact:true});
  const count=blind.getByLabel('Counted cash');
  await expect(held.getByText('No held tickets.',{exact:true})).toBeVisible();
  await count.fill('10.00');
  await close.click();
  await expect(held.getByRole('button',{name:'Resume Synthetic soup · $4.75',exact:true})).toBeVisible();
  await expect(held.getByRole('heading',{name:'Held tickets',exact:true})).toBeFocused();
  await expect(close).toBeDisabled();
  await expect(count).toHaveValue('10.00');
  await expect(count).not.toHaveAttribute('readonly');
  expect(reads).toEqual([null,null,order.id]);
  expect(writes).toEqual([{path:'drawers/'+drawer+'/close',body:{countedCents:1000}}]);
  await expect(page.getByText('Expected $10.00',{exact:true})).toHaveCount(0);

  phase='unknown';
  await blind.getByRole('button',{name:'Refresh held tickets',exact:true}).click();
  await expect(held.getByText('Could not verify this drawer’s held tickets.',{exact:true})).toBeVisible();
  await expect(held.getByText('No held tickets.',{exact:true})).toHaveCount(0);
  await expect(held.getByRole('button',{name:/Resume/})).toHaveCount(0);
  await expect(close).toBeDisabled();
  expect(writes).toHaveLength(1);

  phase='resolved';
  await blind.getByRole('button',{name:'Refresh held tickets',exact:true}).click();
  await expect(held.getByText('No held tickets.',{exact:true})).toBeVisible();
  await expect(close).toBeEnabled();
  expect(writes).toHaveLength(1);
  await expect(page.getByText('Expected $10.00',{exact:true})).toHaveCount(0);
  await close.click();
  await expect(page.getByRole('heading',{name:'Drawer closed',exact:true})).toBeVisible();
  await expect(page.getByText('Expected $10.00',{exact:true})).toBeVisible();
  expect(writes).toEqual(Array.from({length:2},()=>({path:'drawers/'+drawer+'/close',body:{countedCents:1000}})));
  expect(reads).toEqual([null,null,order.id,null,null]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px counter verifies the original unpaid void after response loss, reload and wrong drawer read before closing',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41997';
  const tenant='synthetic-unpaid-void',station='station',drawer='drawer';
  const prefix='/api/modules/food-truck-ops/register/';
  const order={id:'524dd8b2-375d-4fb4-898e-e5133829858b',stationId:station,drawerId:drawer,version:1,remainingCents:475,
    channel:'walk-up',voidedAt:null,quote:{totalCents:475,tipCents:0,taxCents:0,lines:[{name:'Synthetic soup',quantity:1,lineCents:475}]}};
  const voidedAt='2026-12-14T12:20:00.000Z',reason='Customer cancelled';
  const writes:{path:string;body:unknown}[]=[];
  let committed=false,readMode:'unavailable'|'foreign'|'current'='unavailable',checks=0;
  const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Register from './src/components/industry/FoodTruckRegister';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Register tenantId={${JSON.stringify(tenant)}} canWrite={true} canManage={false}/>);
  `},bundle:true,write:false,outfile:'food-original-void.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    if(!url.pathname.startsWith(prefix))return route.abort();
    const path=url.pathname.slice(prefix.length),method=req.method();
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(method!=='GET')writes.push({path,body:req.postDataJSON()});
    if(path==='stations'&&method==='GET')return route.fulfill({json:{stations:[
      {id:station,label:'Test truck',assignedToYou:true,activeDrawer:{id:drawer,floatCents:1000}}],nextCursor:null}});
    if(path==='stations/'+station+'/menus/active'&&method==='GET')return route.fulfill({json:{
      id:'menu',availability:[],definition:{label:'Test menu',items:[],favoriteItemIds:[]}}});
    const orderPath='drawers/'+drawer+'/orders/'+order.id;
    if(path==='drawers/'+drawer+'/orders'&&method==='GET')return route.fulfill({json:{orders:committed?[]:[order],nextCursor:null}});
    if(path===orderPath&&method==='GET'){
      if(!committed)return route.fulfill({json:order});
      checks++;
      if(readMode==='unavailable')return route.fulfill({status:503,json:{code:'REGISTER_RETRY',error:'Unavailable'}});
      return route.fulfill({json:{...order,version:2,voidedAt,drawerId:readMode==='foreign'?'different-drawer':drawer}});
    }
    if(path===orderPath+'/void'&&method==='PUT'){
      expect(req.postDataJSON()).toEqual({expectedVersion:1,reason});
      committed=true;
      // The command committed but the browser never received its response.
      return route.abort();
    }
    if(path==='drawers/'+drawer+'/close'&&method==='PUT')return route.fulfill({status:201,json:{drawerId:drawer,closedAt:voidedAt,openingFloatCents:1000,appliedCashCents:0,movementNetCents:0,
      refundedCashCents:0,countedCents:1000,expectedCents:1000,varianceCents:0}});
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);
  await page.addScriptTag({content:built.outputFiles[0].text});
  const held=page.getByRole('region',{name:'Held tickets'});
  const blind=page.getByRole('form',{name:'Blind cash count'});
  const close=blind.getByRole('button',{name:'Close drawer',exact:true});
  await held.getByRole('button',{name:/Resume Synthetic soup/}).click();
  const ticket=page.getByRole('region',{name:'Open ticket'});
  await expect(ticket.getByRole('button',{name:'Record cash',exact:true})).toBeVisible();
  await ticket.getByText('Void unpaid ticket',{exact:true}).click();
  await ticket.getByLabel('Void reason').fill(reason);
  await ticket.getByRole('button',{name:'Confirm void',exact:true}).click();

  const recovery=page.getByRole('region',{name:'Original unpaid void recovery'});
  const check=recovery.getByRole('button',{name:'Check saved void status'});
  await expect(recovery).toBeVisible();
  await expect(ticket).toHaveCount(0);
  await expect(close).toBeDisabled();
  await expect(page.getByText('Unpaid ticket voided.',{exact:true})).toHaveCount(0);
  await check.click();
  await expect(page.getByRole('alert')).toContainText('Unavailable');
  expect(checks).toBe(1);
  expect(writes).toHaveLength(1);
  const markerKey='operatoros:register-void:'+JSON.stringify([tenant,station,drawer]);
  const marker=await page.evaluate(key=>sessionStorage.getItem(key),markerKey);
  expect(marker).toBeTruthy();expect(marker!).not.toContain(reason);

  await page.reload();await page.addScriptTag({content:built.outputFiles[0].text});
  await expect(recovery).toBeVisible();
  // A blank *held list* after reload is not sufficient proof of this original void.
  await expect(held.getByText('No held tickets.',{exact:true})).toBeVisible();
  await expect(close).toBeDisabled();
  readMode='foreign';await check.click();
  await expect(page.getByRole('alert')).toContainText('Could not verify the original void');
  await expect(close).toBeDisabled();
  readMode='current';await check.click();
  await expect(recovery).toHaveCount(0);
  await expect(page.getByText('Original ticket confirmed voided. No cash was recorded by this check.',{exact:true})).toBeVisible();
  await expect(held.getByText('No held tickets.',{exact:true})).toBeVisible();
  await expect(close).toBeEnabled();
  expect(checks).toBe(3);
  expect(writes).toEqual([{path:'drawers/'+drawer+'/orders/'+order.id+'/void',body:{expectedVersion:1,reason}}]);
  expect(await page.evaluate(key=>sessionStorage.getItem(key),markerKey)).toBeNull();
  await blind.getByLabel('Counted cash').fill('10.00');
  await close.click();
  await expect(page.getByText('Expected $10.00',{exact:true})).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
