import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('390px Food Truck manager finds sold-out items and cannot use an older menu during refresh',async({page})=>{
  const origin='http://127.0.0.1:41964',tenant='food-availability-shop',station='truck-a';
  const prefix='/api/modules/food-truck-ops/register/stations/'+station;
  const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React,{useState,useEffect} from 'react';import {createRoot} from 'react-dom/client';
    import Availability from './src/components/industry/FoodTruckAvailability';
    function Fixture(){
      const [epoch,setEpoch]=useState(0);
      useEffect(()=>{const update=()=>setEpoch(n=>n+1);
        window.addEventListener('fixture-published',update);return()=>window.removeEventListener('fixture-published',update);},[]);
      return <Availability tenant="${tenant}" station="${station}" epoch={epoch} updated={()=>setEpoch(n=>n+1)} />;
    }
    localStorage.setItem('activeTenantId','${tenant}');
    createRoot(document.getElementById('root')!).render(<Fixture/>);
  `},bundle:true,write:false,outfile:'availability-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  const items=[{id:'tea',name:'Iced sweet tea'},{id:'soda',name:'Cherry soda'},{id:'taco',name:'Sweet chili taco'},{id:'coffee',name:'Café frío'}];
  const writes:unknown[]=[];
  const batches:{id:string;body:unknown}[]=[];
  let addedAvailability:{itemId:string;revision:number;soldOut:boolean}[]=[];
  let reads=0,soldOut=true,unblock:()=>void=()=>{};
  const newEdition=new Promise<void>(done=>{unblock=done;});
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===prefix+'/menus/active'&&req.method()==='GET'){
      const read=++reads;
      if(read===2)await newEdition;
      return route.fulfill({json:{id:read===1?'old-menu':'new-menu',definition:{items},
        availability:[{itemId:'tea',soldOut,revision:soldOut?(read===1?2:4):5},...addedAvailability]}});
    }
    if(url.pathname.startsWith(prefix+'/availability-batches/')&&req.method()==='PUT'){
      const id=url.pathname.split('/').at(-1)!,body=req.postDataJSON();batches.push({id,body});
      if(batches.length===1){addedAvailability=body.entries.map((r:{itemId:string;revision:number;soldOut:boolean})=>({...r,revision:r.revision+1}));return route.abort();}
      return route.fulfill({status:200,json:{commandId:id,stationId:station,input:body,items:addedAvailability}});
    }
    if(url.pathname===prefix+'/availability/tea'&&req.method()==='PUT'){
      writes.push(req.postDataJSON());soldOut=false;
      // Simulate an ambiguous reply after the write landed; replay returns the original receipt.
      return route.fulfill({json:{itemId:writes.length===1?'soda':'tea',soldOut,revision:5}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:built.outputFiles[0].text});
  await page.getByText('Item availability',{exact:true}).click();
  const desk=page.getByRole('region',{name:'Item availability'});
  const find=desk.getByRole('searchbox',{name:'Find menu item'});
  await find.fill('sweet',{timeout:3000});
  const restock=desk.getByRole('button',{name:'Restock Iced sweet tea',exact:true});
  await expect(restock).toBeVisible();
  await expect(desk.getByRole('button',{name:'Mark sold out: Sweet chili taco'})).toBeVisible();
  await expect(desk.getByRole('button',{name:'Mark sold out: Cherry soda'})).toHaveCount(0);
  const cafe=desk.getByRole('button',{name:'Mark sold out: Café frío',exact:true});
  await find.fill('FRIO cafe');
  await expect(cafe).toBeVisible();
  await expect(restock).toHaveCount(0);
  expect(writes).toEqual([]);
  await find.fill('sweet');
  const sold=desk.getByRole('button',{name:'Show sold-out items only'});
  await sold.click();
  await expect(sold).toHaveAttribute('aria-pressed','true');
  await expect(desk.getByRole('button',{name:'Mark sold out: Sweet chili taco'})).toHaveCount(0);
  await find.fill('taco');
  await expect(desk.getByText('No sold-out items match this search.')).toBeVisible();
  await desk.getByRole('button',{name:'Clear menu item search'}).click();
  await expect(find).toBeFocused();
  await desk.getByLabel('Counted units for Iced sweet tea').fill('12');
  await page.evaluate(()=>window.dispatchEvent(new Event('fixture-published')));
  try{
    await expect(desk.getByRole('status')).toContainText('Loading availability…');
    await expect(restock).toHaveCount(0);
    await expect(desk.getByRole('button',{name:'Record count for Iced sweet tea'})).toHaveCount(0);
    expect(writes).toEqual([]);
  }finally{unblock();}
  await expect(restock).toBeVisible();
  await expect(desk.getByLabel('Counted units for Iced sweet tea')).toHaveValue('');
  await restock.click();
  await expect(desk.getByRole('alert')).toContainText('The result is unconfirmed.');
  await expect(desk.getByText('Restocked for new tickets.')).toHaveCount(0);
  await expect(restock).toBeDisabled();
  expect(writes).toHaveLength(1);
  await desk.getByRole('button',{name:'Retry availability change'}).click();
  await expect(desk.getByText('Restocked for new tickets.')).toBeVisible();
  await expect(desk.getByText('No items are currently marked sold out.')).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[0]).toEqual({expectedMenuId:'new-menu',revision:4,soldOut:false,commandId:expect.stringMatching(/^[a-f0-9-]{36}$/)});
  expect(writes[1]).toEqual(writes[0]);
  await desk.getByText('Batch sold-out and restock controls',{exact:true}).click();
  const batch=desk.getByRole('region',{name:'Batch sold-out and restock controls'});
  await batch.getByLabel('Mark sold out Cherry soda',{exact:true}).check();
  await batch.getByLabel('Mark sold out Sweet chili taco',{exact:true}).check();
  await batch.getByLabel(/I reviewed every selected availability change/).check();
  await batch.getByRole('button',{name:'Record reviewed availability batch'}).click();
  await expect(batch.getByRole('button',{name:'Retry original availability batch'})).toBeVisible();
  await batch.getByRole('button',{name:'Retry original availability batch'}).click();
  await expect(batch).toContainText('2 menu availability changes saved together.');
  expect(batches).toHaveLength(2);expect(batches[1]).toEqual(batches[0]);
  await expect(desk.getByRole('button',{name:'Restock Cherry soda',exact:true})).toBeVisible();
  await expect(desk.getByRole('button',{name:'Restock Sweet chili taco',exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px Food Truck count checks the exact saved zero without recording a second count',async({page})=>{
  const origin='http://127.0.0.1:41964',tenant='food-count-fixture',station='truck-a';
  const prefix='/api/modules/food-truck-ops/register/stations/'+station;
  const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Availability from './src/components/industry/FoodTruckAvailability';
    localStorage.setItem('activeTenantId','${tenant}');
    createRoot(document.getElementById('root')!).render(<Availability tenant="${tenant}" station="${station}" epoch={0} updated={()=>{}}/>);
  `},bundle:true,write:false,outfile:'availability-count-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  const writes:unknown[]=[];
  let reads=0;
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===prefix+'/menus/active'&&req.method()==='GET'){
      reads++;
      return route.fulfill({json:{id:'current-menu',definition:{items:[{id:'tea',name:'Iced sweet tea'}]},
        availability:[{itemId:'tea',soldOut:false,revision:writes.length?3:2,countedUnits:writes.length&&reads>=3?0:5,countedAt:'2026-12-17T10:00:00.000Z'}]}});
    }
    if(url.pathname===prefix+'/availability/tea'&&req.method()==='PUT'){
      writes.push(req.postDataJSON());
      return route.fulfill({json:{itemId:'tea',soldOut:false,revision:3}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:built.outputFiles[0].text});
  await page.getByText('Item availability',{exact:true}).click();
  const desk=page.getByRole('region',{name:'Item availability'});
  await desk.getByLabel('Counted units for Iced sweet tea').fill('0');
  await desk.getByRole('button',{name:'Record count for Iced sweet tea'}).click();
  await expect(desk.getByRole('alert')).toContainText('Could not verify this exact physical count',{timeout:3500});
  await expect(desk.getByText('Physical count recorded. Checkout limits did not change.')).toHaveCount(0);
  await expect(desk.getByRole('button',{name:'Record count for Iced sweet tea'})).toBeDisabled();
  expect(writes).toHaveLength(1);
  await desk.getByRole('button',{name:'Check saved physical count',exact:true}).click();
  await expect(desk.getByRole('status')).toContainText('Verified the retained physical count. Checkout limits did not change.');
  await expect(desk.getByText(/Counted 0 at/)).toBeVisible();
  await expect(desk.getByText('Iced sweet tea · Not marked sold out',{exact:true})).toBeVisible();
  expect(writes).toEqual([{expectedMenuId:'current-menu',revision:2,soldOut:false,countedUnits:0,commandId:expect.stringMatching(/^[a-f0-9-]{36}$/)}]);
  expect(reads).toBe(3);
});

test('390px Food Truck lookup withholds a receipt for the wrong station or requested order',async({page})=>{
  const origin='http://127.0.0.1:41964',tenant='food-lookup-fixture',station='truck-a';
  const prefix='/api/modules/food-truck-ops/register/stations';
  const receiptId='aa123456-1111-4111-8111-123456789abc',orderId='ab123456-1111-4111-8111-123456789abc';
  const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Register from './src/components/industry/FoodTruckRegister';
    localStorage.setItem('activeTenantId','${tenant}');
    createRoot(document.getElementById('root')!).render(<Register tenantId="${tenant}" canWrite={false} canManage={false}/>);
  `},bundle:true,write:false,outfile:'receipt-lookup-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  const lookups:string[]=[],writes:string[]=[];
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
    // Decorative same-origin brand assets are not tenant API calls. Their
    // loading must not prevent evaluation of exact-station receipt evidence.
    if (req.method()==='GET' && ['/app-brand/food-truck-ops-hero.webp','/app-brand/food-truck-ops-mark.svg'].includes(url.pathname)) return route.abort();
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(req.method()!=='GET')writes.push(req.method());
    if(url.pathname===prefix)return route.fulfill({json:{stations:[{id:station,label:'Lunch truck',assignedToYou:false}]}});
    if(url.pathname===prefix+'/'+station+'/receipt-lookup'){
      lookups.push(url.search);
      return route.fulfill({json:{receipt:{id:receiptId,stationId:lookups.length===1?'truck-b':station,
        orderId:lookups.length===2?receiptId:orderId,drawerId:receiptId,totalCents:725,issuedAt:'2026-12-18T10:00:00Z',
        channel:'walk-up',quote:{subtotalCents:725,discountCents:0,taxableCents:725,taxBasisPoints:0,taxCents:0,tipCents:0,totalCents:725,
          lines:[{name:'Synthetic item',quantity:1,lineCents:725,unitCents:725,baseCents:725,modifiers:[]}]},
        ...(lookups.length===3?{}:{tenders:[{kind:'cash',receivedCents:1000,appliedCents:725,changeCents:275,postedAt:'2026-12-18T10:00:00Z'}]})},cashRefund:null}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:built.outputFiles[0].text});
  await page.getByText('Shift history and receipt lookup',{exact:true}).click();
  const desk=page.getByRole('region',{name:'Shift history and receipt lookup'});
  const ref=desk.getByLabel('Receipt or order ID');
  const find=desk.getByRole('button',{name:'Find original receipt'});
  const detail=desk.getByRole('article',{name:'Original receipt details'});
  await ref.fill(receiptId);
  await find.click();
  await expect(desk.getByRole('alert')).toContainText('The receipt does not match this station or reference.');
  await expect(detail).toHaveCount(0);
  await desk.getByLabel('Reference type').selectOption('orderId');
  await ref.fill(orderId.toUpperCase());
  await find.click();
  await expect(desk.getByRole('alert')).toContainText('The receipt does not match this station or reference.');
  await expect(detail).toHaveCount(0);
  await find.click();
  await expect(desk.getByRole('alert')).toContainText('The original paid receipt could not be verified.');
  await expect(detail).toHaveCount(0);
  await find.click();
  await expect(detail.getByText('Original total $7.25',{exact:true})).toBeVisible();
  await expect(detail.getByRole('heading',{name:'Original receipt '+receiptId})).toBeFocused();
  await expect(desk.getByRole('alert')).toHaveCount(0);
  expect(lookups).toEqual(['?receiptId='+receiptId+'&cashRefund=1',
    '?orderId='+orderId+'&cashRefund=1','?orderId='+orderId+'&cashRefund=1','?orderId='+orderId+'&cashRefund=1']);
  expect(writes).toEqual([]);
});
