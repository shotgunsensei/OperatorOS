import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

for(const partial of [false,true])test(partial?'390px invalid partial cash math retains the original command':'390px unrelated receipt cannot release the original cash command',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41996';
  const tenant='synthetic-cash-proof',station='station',drawer='drawer';
  const order='00000000-0000-4000-8000-000000000011',receipt='00000000-0000-4000-8000-000000000012';
  const prefix='/api/modules/food-truck-ops/register/';
  const pathOrder='drawers/'+drawer+'/orders/'+order;
  const writes:{operationId:string}[]=[];let readbacks=0;
  let receiptReads=0;
  const quote={totalCents:500,taxCents:0,tipCents:0,lines:[{name:'Sweet tea',quantity:1,lineCents:500}]};
  const held={id:order,version:1,remainingCents:500,channel:'walk-up',voidedAt:null,drawerId:drawer,stationId:station,quote};
  const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Register from './src/components/industry/FoodTruckRegister';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Register tenantId={${JSON.stringify(tenant)}} canWrite={true} canManage={false}/>);
  `},bundle:true,write:false,outfile:'food-cash-exact.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    if(!url.pathname.startsWith(prefix))return route.abort();
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    const path=url.pathname.slice(prefix.length),method=req.method();
    if(path==='stations'&&method==='GET')return route.fulfill({json:{stations:[
      {id:station,label:'Test truck',assignedToYou:true,activeDrawer:{id:drawer,floatCents:1000}}],nextCursor:null}});
    if(path==='stations/'+station+'/menus/active'&&method==='GET')return route.fulfill({json:{id:'menu',
      availability:[],definition:{label:'Test menu',items:[],favoriteItemIds:[]}}});
    if(path==='drawers/'+drawer+'/orders'&&method==='GET')return route.fulfill({json:{orders:[held],nextCursor:null}});
    if(path===pathOrder&&method==='GET')return route.fulfill({json:partial&&writes.length?{...held,version:2,remainingCents:300}:held});
    if(path===pathOrder+'/cash'&&method==='POST'){
      const command=req.postDataJSON();
      writes.push(command);
      return route.fulfill({json:{operationId:command.operationId,drawerId:drawer,orderId:order,version:2,receivedCents:partial?200:600,
        appliedCents:partial?200:500,remainingCents:partial?(writes.length===1?1:300):0,changeCents:partial?0:100,receiptId:partial?null:receipt}});
    }
    if(path===pathOrder+'/cash/'+writes[0]?.operationId&&method==='GET'){
      readbacks++;
      const operationId=writes[0].operationId;
      return route.fulfill({json:{state:'recorded',stationId:station,drawerId:drawer,orderId:order,operationId,
        result:{operationId,drawerId:drawer,orderId:order,version:2,receivedCents:partial?200:600,
          appliedCents:partial?200:500,remainingCents:partial?300:0,changeCents:partial?0:100,receiptId:partial?null:receipt}}});
    }
    if(path==='drawers/'+drawer+'/receipts/'+receipt&&method==='GET'){
      receiptReads++;
      return route.fulfill({json:{id:receipt,orderId:receiptReads===1?'unrelated-order':order,drawerId:drawer,stationId:station,
        totalCents:500,channel:'walk-up',quote,issuedAt:'2026-12-16T13:00:00Z',tenders:[{receivedCents:600,appliedCents:500,changeCents:100}]}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
  await page.getByRole('button',{name:'Resume Sweet tea · $5.00'}).click();
  await page.getByLabel('Cash received').fill(partial?'2.00':'6.00');
  await page.getByRole('button',{name:'Record cash',exact:true}).click();
  await expect(page.getByText('Cash result unconfirmed. Do not take the cash again.')).toBeVisible({timeout:3500});
  await expect(page.getByRole('article',{name:'Receipt'})).toHaveCount(0);
  await expect(page.getByLabel('Cash received')).toHaveCount(0);
  await expect(page.getByRole('form',{name:'Blind cash count'})).toHaveCount(0);
  expect(writes).toHaveLength(1);
  await page.getByRole('button',{name:'Check original cash result'}).click();
  if(partial){
    await expect(page.getByRole('heading',{name:'Balance due $3.00'})).toBeVisible();
    await expect(page.getByRole('article',{name:'Receipt'})).toHaveCount(0);
  }else{
    await expect(page.getByRole('article',{name:'Receipt'})).toContainText('Cash $6.00 · Applied $5.00 · Change $1.00');
    await expect(page.getByText('Change due $1.00',{exact:true})).toBeVisible();
  }
  expect(writes).toHaveLength(1);
  expect(readbacks).toBe(1);
  expect(receiptReads).toBe(partial?0:2);
});
