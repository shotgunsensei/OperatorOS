import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

test('390px held ticket lookup searches the complete drawer and never resumes from a filter',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41996';
  const tenant='synthetic-held-search',station='station',drawer='drawer';
  const ordersPath='/api/modules/food-truck-ops/register/drawers/'+drawer+'/orders';
  const order=(id:string,...names:string[])=>({id,stationId:station,drawerId:drawer,menuId:'menu',channel:'walk-up',
    voidedAt:null,remainingCents:475,version:1,quote:{lines:names.map(name=>({name,...(name==='Apple sip'?{variantName:'Grande',modifiers:[{name:'Café shot',cents:100}]}:{})}))}});
  const first=order('00000001-1111-4111-8111-abcdefab1234','Synthetic soup','Apple sip');
  const second=order('00000002-1111-4111-8111-abcdefab1234','Iced tea');
  const third=order('00000003-1111-4111-8111-abcdefab5678','Synthetic wrap');
  const requests:string[]=[];let heldReads=0,resumeReads=0,fail=false;
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Register from './src/components/industry/FoodTruckRegister';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Register tenantId={${JSON.stringify(tenant)}} canWrite={true} canManage={false}/>);
  `},bundle:true,write:false,outfile:'food-held-lookup.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    requests.push(req.method()+' '+url.pathname);
    const prefix='/api/modules/food-truck-ops/register/';
    if(url.pathname===prefix+'stations')return route.fulfill({json:{stations:[{id:station,label:'Test truck',assignedToYou:true,activeDrawer:{id:drawer,floatCents:1000}}],nextCursor:null}});
    if(url.pathname===prefix+'stations/'+station+'/menus/active')return route.fulfill({json:{id:'menu',availability:[],definition:{label:'Test menu',items:[],favoriteItemIds:[]}}});
    if(url.pathname===ordersPath+'/'+third.id){
      resumeReads++;
      return route.fulfill({json:resumeReads===1?{...third,drawerId:'unrelated-drawer'}:{...third,remainingCents:0,version:2}});
    }
    if(url.pathname===ordersPath){
      heldReads++;
      if(fail)return route.fulfill({status:503,json:{error:'Unavailable'}});
      return route.fulfill({json:url.searchParams.has('after')?{orders:[second,third],nextCursor:null}:{orders:[first],nextCursor:first.id}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const held=page.getByRole('region',{name:'Held tickets'}), find=held.getByRole('searchbox',{name:'Find held ticket'});
  const close=page.getByRole('button',{name:'Close drawer',exact:true});
  await expect(held.getByRole('button',{name:/Resume /})).toHaveCount(3);
  const initial=[...requests];
  await find.fill('Apple sip');await expect(held.getByRole('button',{name:/Resume Synthetic soup/})).toBeVisible();
  await expect(held.getByRole('button',{name:/Resume /})).toHaveCount(1);
  await find.fill('grande cafe apple');
  await expect(held.getByRole('button',{name:/Resume Synthetic soup/})).toBeVisible();
  await find.fill('soup cafe');
  await expect(held.getByText('No held ticket matches this search.')).toBeVisible();
  await held.getByRole('button',{name:'Clear held ticket search'}).click();
  await expect(find).toBeFocused();
  await expect(held.getByRole('button',{name:/Resume /})).toHaveCount(3);
  await find.fill('#AB1234');await expect(held.getByText(/matches more than one held ticket/)).toBeVisible();
  await expect(held.getByRole('button',{name:/Resume /})).toHaveCount(0);
  await expect(close).toBeDisabled();
  await find.fill('#'+second.id);await expect(held.getByRole('button',{name:/Resume Iced tea/})).toBeVisible();
  await expect(held.getByRole('button',{name:/Resume /})).toHaveCount(1);
  await find.fill('#ab5678');await expect(held.getByRole('button',{name:/Resume Synthetic wrap/})).toBeVisible();
  await find.press('Enter');
  await find.fill('#5678');await expect(held.getByText(/Enter all six characters/)).toBeVisible();
  await find.fill('No meal');await expect(held.getByText(/No held ticket matches this search/)).toBeVisible();
  await expect(close).toBeDisabled();
  expect(requests).toEqual(initial);expect(heldReads).toBe(2);
  await find.fill('#ab5678');
  await held.getByRole('button',{name:/Resume Synthetic wrap/}).click();
  await expect(page.getByText(/Could not verify this exact held ticket/)).toBeVisible();
  await expect(page.getByLabel('Cash received')).toHaveCount(0);
  await held.getByRole('button',{name:/Resume Synthetic wrap/}).click();
  await expect(page.getByText('This ticket is no longer payable. No cash was recorded.',{exact:true})).toBeVisible();
  await expect(held.getByRole('button',{name:/Resume /})).toHaveCount(0);
  expect(requests).toEqual([...initial,'GET '+ordersPath+'/'+third.id,'GET '+ordersPath+'/'+third.id]);
  await expect(close).toBeDisabled();

  fail=true;
  await page.getByRole('button',{name:'Refresh held tickets',exact:true}).click();
  await expect(held.getByText('Could not verify this drawer’s held tickets.',{exact:true})).toBeVisible();
  await expect(held.getByRole('button',{name:/Resume /})).toHaveCount(0);
  await expect(held.getByRole('searchbox')).toHaveCount(0);
  await expect(close).toBeDisabled();
  expect(requests.every(request=>request.startsWith('GET '))).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
