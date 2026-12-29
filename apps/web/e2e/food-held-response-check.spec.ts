import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

test('390px lost hold response confirms only the exact original ticket without another write',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41996';
  const tenant='synthetic-original-hold',station='station',drawer='drawer';
  const prefix='/api/modules/food-truck-ops/register/';
  const menuItem=(id:string,name:string,number:number)=>({id,name,quickPickBadge:{kind:'number',value:number},
    allergyNotes:'',variants:[{id:'regular',name:'Regular',priceCents:200}],modifierGroups:[]});
  const tea=menuItem('tea','Sweet tea',7),chips=menuItem('chips','Chips',8);let chipsSoldOut=false;
  const menuId='00000000-0000-4000-8000-000000000013';
  const writes:string[]=[],reads:string[]=[];
  const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Register from './src/components/industry/FoodTruckRegister';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Register tenantId={${JSON.stringify(tenant)}} canWrite={true} canManage={false}/>);
  `},bundle:true,write:false,outfile:'food-quick-repeat.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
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
    if(path==='stations/'+station+'/menus/active'&&method==='GET')return route.fulfill({json:{id:menuId,
      availability:chipsSoldOut?[{itemId:'chips',soldOut:true}]:[],definition:{label:'Test menu',items:[tea,chips],favoriteItemIds:[],taxBasisPoints:0,effectiveAt:null}}});
    if(path==='drawers/'+drawer+'/orders'&&method==='GET'){
      // A fresh browser reads the still-held original from the native list,
      // rather than keeping it only in the previous React component state.
      const original=reads.length>=4?{id:writes[0].split('/').at(-1),drawerId:drawer,stationId:station,menuId,remainingCents:225,
        version:1,channel:'pickup',note:'Use scratch label',voidedAt:null,
        quote:{totalCents:225,subtotalCents:200,discountCents:0,taxableCents:200,taxBasisPoints:0,taxCents:0,tipCents:25,
          lines:[{itemId:'tea',variantId:'regular',name:'Sweet tea',variantName:'Regular',allergyNotes:'',quantity:1,baseCents:200,unitCents:200,lineCents:200,modifiers:[]}]}}:null;
      return route.fulfill({json:{orders:original?[original]:[],nextCursor:null}});
    }
    if(path.startsWith('drawers/'+drawer+'/orders/')&&method==='PUT'){
      writes.push(path);
      expect(req.postDataJSON()).toEqual({expectedMenuId:menuId,channel:'pickup',note:writes.length===1?'  Use scratch label  ':'Next order',tipCents:25,
        lines:[{itemId:'tea',variantId:'regular',quantity:1,modifierIds:[]}]});
      if(writes.length===1)return route.abort();
      return route.fulfill({status:201,json:{id:path.split('/').at(-1),drawerId:drawer,stationId:station,menuId,
        remainingCents:226,version:1,channel:'pickup',note:'Next order',voidedAt:null,
        quote:{totalCents:226,subtotalCents:200,discountCents:0,taxableCents:200,taxBasisPoints:0,taxCents:1,tipCents:25,
          lines:[{itemId:'tea',variantId:'regular',name:'Sweet tea',variantName:'Regular',allergyNotes:'',quantity:1,baseCents:200,unitCents:200,lineCents:200,modifiers:[]}]}}});
    }
    if(path.startsWith('drawers/'+drawer+'/orders/')&&method==='GET'){
      reads.push(path);
      if(reads.length===1)return route.fulfill({status:404,json:{code:'REGISTER_ORDER_NOT_FOUND',error:'Not found'}});
      return route.fulfill({json:{id:path.split('/').at(-1),drawerId:drawer,stationId:reads.length===2?'wrong-station':station,
        menuId,remainingCents:reads.length===5?0:225,version:reads.length===5?2:1,channel:'pickup',
        note:reads.length===5?'Next order':'Use scratch label',voidedAt:null,
        quote:{totalCents:225,subtotalCents:200,discountCents:0,taxableCents:200,taxBasisPoints:0,taxCents:0,tipCents:25,lines:[{itemId:reads.length===3?'wrong-item':'tea',variantId:'regular',name:'Sweet tea',variantName:'Regular',allergyNotes:'',quantity:1,baseCents:200,unitCents:200,lineCents:200,modifiers:[]}]}}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
  const meals=page.getByRole('group',{name:'Menu tiles'});
  await meals.getByRole('button',{name:/Sweet tea/}).click();
  const draft=page.getByRole('region',{name:'Ticket draft'});
  await draft.getByLabel('Order type').selectOption('pickup');
  await draft.getByLabel('Ticket note').fill('  Use scratch label  ');
  await draft.getByLabel('Optional cash tip (dollars)').fill('0.25');
  await draft.getByRole('button',{name:'Hold ticket',exact:true}).click();
  let check=draft.getByRole('button',{name:'Check original hold',exact:true});
  await expect(check).toBeVisible({timeout:2500});
  await expect(draft.getByRole('button',{name:'Retry holding ticket',exact:true})).toBeVisible();
  await check.click();
  await expect(page.getByRole('alert')).toContainText('Not confirmed yet');
  await expect(draft.getByLabel('Ticket note')).toHaveValue('  Use scratch label  ');
  await page.reload();await page.addScriptTag({content:built.outputFiles[0].text});
  const recovery=page.getByRole('region',{name:'Original held ticket recovery'});
  await expect(recovery).toBeVisible();check=recovery.getByRole('button',{name:'Check original hold',exact:true});
  await check.click();
  await expect(page.getByRole('alert')).toContainText('Could not verify this exact held ticket');
  expect(writes).toHaveLength(1);
  await page.screenshot({path:test.info().outputPath('hold-unconfirmed-390px.png')});
  await check.click();
  await expect(page.getByRole('alert')).toContainText('Could not verify this exact held ticket');
  await check.click();
  await expect(page.getByText('Original ticket confirmed in Held tickets. No cash was recorded.')).toBeVisible();
  await expect(draft).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Resume Sweet tea · $2.25'})).toBeVisible();
  await expect(page.getByLabel('Cash received')).toHaveCount(0);
  expect(writes).toHaveLength(1);
  expect(reads).toEqual(Array(4).fill(writes[0]));
  await meals.getByRole('button',{name:/Sweet tea/}).click();
  await draft.getByLabel('Order type').selectOption('pickup');
  await draft.getByLabel('Ticket note').fill('Do not retain this unsent note');
  await draft.getByLabel('Optional cash tip (dollars)').fill('0.25');
  await expect.poll(()=>page.evaluate(()=>[...Array(sessionStorage.length).keys()].some(i=>sessionStorage.key(i)?.startsWith('food-register-unsent-draft:')&&sessionStorage.getItem(sessionStorage.key(i)!)?.includes('0.25')))).toBe(true);
  await page.reload();await page.addScriptTag({content:built.outputFiles[0].text});
  const restored=page.getByRole('region',{name:'Saved unsent cart'});await expect(restored).toBeVisible();
  await restored.getByRole('button',{name:'Restore exact unsent cart'}).click();
  await expect(draft.getByLabel('Optional cash tip (dollars)')).toHaveValue('0.25');
  await expect(draft.getByLabel('Ticket note')).toHaveValue('');
  await draft.getByLabel('Ticket note').fill('Next order');
  await draft.getByRole('button',{name:'Hold ticket',exact:true}).click();
  check=draft.getByRole('button',{name:'Check original hold',exact:true});await check.click();
  await expect(page.getByText('The original ticket is no longer payable. Checking it did not record cash.')).toBeVisible();
  await expect(draft).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Resume Sweet tea · $2.25'})).toHaveCount(1);
  await expect(page.getByLabel('Cash received')).toHaveCount(0);
  expect(writes).toHaveLength(2);
  expect(reads).toEqual([...Array(4).fill(writes[0]),writes[1]]);
  // A mixed unsent cart need not be started over simply because one item sold out.
  await meals.getByRole('button',{name:/Sweet tea/}).click();
  await meals.getByRole('button',{name:/Chips/}).click();
  await draft.getByLabel('Optional cash tip (dollars)').fill('0.50');
  await expect.poll(()=>page.evaluate(()=>[...Array(sessionStorage.length).keys()].some(i=>sessionStorage.key(i)?.startsWith('food-register-unsent-draft:')&&sessionStorage.getItem(sessionStorage.key(i)!)?.includes('0.50')))).toBe(true);
  chipsSoldOut=true;await page.reload();await page.addScriptTag({content:built.outputFiles[0].text});
  const subset=page.getByRole('region',{name:'Review available saved cart lines'});
  await expect(subset.getByText(/Sweet tea.*Keep/)).toBeVisible();await expect(subset.getByText(/Chips.*Unavailable; remove/)).toBeVisible();
  const keep=subset.getByRole('button',{name:'Restore available original lines'});
  await expect(keep).toBeDisabled();await subset.getByRole('checkbox',{name:'I reviewed every retained and removed original line.'}).check();await keep.click();
  await expect(draft.getByRole('button',{name:'Remove Sweet tea 1'})).toBeVisible();
  await expect(draft.getByRole('button',{name:/Remove Chips/})).toHaveCount(0);
  await expect(draft.getByLabel('Optional cash tip (dollars)')).toHaveValue('');
  expect(writes).toHaveLength(2);
  await page.reload();await page.addScriptTag({content:built.outputFiles[0].text});
  await expect(restored.getByText(/1 original item lines/)).toBeVisible();
  await restored.getByRole('button',{name:'Restore exact unsent cart'}).click();
  await expect(draft.getByRole('button',{name:'Remove Sweet tea 1'})).toBeVisible();expect(writes).toHaveLength(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
