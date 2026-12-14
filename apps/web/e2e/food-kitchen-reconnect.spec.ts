import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

test('390px prep board clears old actions offline and rechecks the exact lane before accepting a tap',async({page,context})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41994';
  const tenant='synthetic-prep-reconnect',station='station',routePath='/api/modules/food-truck-ops/register/stations/';
  const drawerId='drawer-old',orderId='order-old-123456',newOrder='order-new-654321';
  let version=2,connectedAgain=false,started=0;
  let unlock!:()=>void;const held=new Promise<void>(r=>{unlock=r;});
  const writes:unknown[]=[];
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Kitchen from './src/components/industry/FoodTruckKitchen';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Kitchen tenant={${JSON.stringify(tenant)}} canManage={false}/>);
  `},bundle:true,write:false,outfile:'food-kitchen-reconnect.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    if(url.pathname===routePath+'kitchen')return route.fulfill({json:{lanes:[{stationId:station,label:'Downtown truck',lane:'hot'}],nextCursor:null}});
    if(url.pathname===routePath+station+'/kitchen/hot'){
      const basis=version;
      if(connectedAgain){started++;await held;}
      return route.fulfill({json:{tickets:[{drawerId,orderId:basis===2?orderId:newOrder,queuedAt:'2027-06-10T12:00:00Z',readyAt:null,revision:basis,
        lines:[{name:basis===2?'Old bowl':'Fresh bowl',variantName:'Regular',quantity:1,allergyNotes:'',modifiers:[]}]}],next:null}});
    }
    if(url.pathname===routePath+station+'/kitchen/hot/tickets/'+drawerId+'/'+newOrder+'/action'){
      writes.push(req.postDataJSON());return route.fulfill({json:{revision:4,readyAt:'2027-06-10T12:01:00Z'}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);
  await page.addScriptTag({content:code.outputFiles[0].text});
  await page.getByLabel('Prep lane').selectOption(station+':hot');
  const queue=page.getByRole('region',{name:'Hot prep queue'});
  await expect(queue.getByText(/Old bowl/)).toBeVisible();
  await context.setOffline(true);
  await expect(queue.getByText(/Prep queue paused offline/)).toBeVisible();
  await expect(queue.getByText(/Old bowl/)).toHaveCount(0);
  await expect(queue.getByRole('button',{name:'Mark ready'})).toHaveCount(0);
  version=3;connectedAgain=true;
  await context.setOffline(false);
  try{
    await expect.poll(()=>started).toBeGreaterThan(0);
    await expect(queue.getByRole('button',{name:'Mark ready'})).toHaveCount(0);
    expect(writes).toEqual([]);
  }finally{unlock();}
  await expect(queue.getByText(/Fresh bowl/)).toBeVisible();
  await queue.getByRole('button',{name:'Mark ready'}).click();
  await expect(queue.getByText('Ticket marked ready.')).toBeVisible();
  expect(writes).toEqual([{action:'ready',revision:3,commandId:expect.any(String)}]);
});
