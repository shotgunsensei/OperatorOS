import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

test.use({hasTouch:true});

test('390px cashier repeats a simple marked item directly from the draft without bypassing item choices',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41996';
  const tenant='synthetic-quick-repeat',station='station',drawer='drawer';
  const prefix='/api/modules/food-truck-ops/register/';
  const menuItem=(id:string,name:string,number:number)=>({id,name,quickPickBadge:{kind:'number',value:number},
    variants:[{id:'regular',name:'Regular',priceCents:200}],modifierGroups:[]});
  const tea=menuItem('tea','Sweet tea',7),wrap={...menuItem('wrap','Wrap',8),allergyNotes:'Contains wheat',
    modifierGroups:[{id:'side',name:'Side',minimum:1,maximum:1,options:[{id:'beans',name:'Beans',cents:0}]}]};
  const cookie={...menuItem('cookie','Cookie',9),quickPickBadge:undefined};
  let menuId='menu-one',soldOut=false,held:unknown;
  const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Register from './src/components/industry/FoodTruckRegister';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Register tenantId={${JSON.stringify(tenant)}} canWrite={true} canManage={false}/>);
  `},bundle:true,write:false,outfile:'food-quick-repeat.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  await page.clock.install();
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
      availability:soldOut?[{itemId:'tea',soldOut:true}]:[],definition:{label:'Test menu',items:[tea,wrap,cookie],favoriteItemIds:[]}}});
    if(path==='drawers/'+drawer+'/orders'&&method==='GET')return route.fulfill({json:{orders:[],nextCursor:null}});
    if(path.startsWith('drawers/'+drawer+'/orders/')&&method==='PUT'){
      held=req.postDataJSON();
      return route.fulfill({status:201,json:{id:'held',remainingCents:1000,version:1,quote:{lines:[{name:'Sweet tea'}]}}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
  const quick=page.getByRole('searchbox',{name:'Find a menu item'});
  const draft=page.getByRole('region',{name:'Ticket draft'});
  const menuTiles=page.getByRole('group',{name:'Menu tiles'});
  const view=page.getByRole('group',{name:'Register menu view'});
  const marks=view.getByRole('button',{name:'Quick picks only',exact:true});
  await expect(menuTiles.getByRole('button',{name:/Cookie/})).toBeVisible();
  await marks.click({timeout:3000});
  await expect(marks).toHaveAttribute('aria-pressed','true');
  await expect(menuTiles.getByRole('button',{name:/Cookie/})).toHaveCount(0);
  await expect(menuTiles.getByRole('button',{name:/Quick pick 7.*Sweet tea.*2.00/})).toBeVisible();
  await quick.fill('cookie');
  await expect(page.getByText('No matching quick picks. Show all items to search the full menu.')).toBeVisible();
  await view.getByRole('button',{name:'All menu items',exact:true}).click();
  await expect(quick).toHaveValue('cookie');
  await expect(menuTiles.getByRole('button',{name:/Cookie/})).toBeVisible();
  await marks.click();
  await quick.fill('7');await quick.press('Enter');
  const repeat=draft.getByRole('button',{name:'Add one more Sweet tea',exact:true});
  await expect(repeat).toBeEnabled({timeout:2500});
  await quick.fill('wrap');
  await repeat.click();
  await expect(repeat).toBeFocused();
  await expect(quick).toHaveValue('wrap');
  await expect(draft.getByRole('button',{name:/Remove Sweet tea/})).toHaveCount(2);
  await expect(repeat).toHaveCount(1);
  await page.screenshot({path:test.info().outputPath('draft-repeat-390px.png')});
  await quick.fill('wrap');
  const wrapTile=menuTiles.getByRole('button',{name:/Quick pick 8.*Wrap/});
  await wrapTile.tap();
  await expect(page.getByText('Allergy note: Contains wheat')).toBeVisible();
  await expect(quick).toHaveValue('wrap');
  await page.getByRole('button',{name:'Cancel',exact:true}).tap();
  await expect(quick).toHaveValue('wrap');
  await expect(draft.getByRole('button',{name:/Remove Wrap/})).toHaveCount(0);
  await wrapTile.tap();
  await expect(draft.getByRole('button',{name:'Hold ticket',exact:true})).toBeDisabled({timeout:2000});
  await expect(wrapTile).toBeDisabled();
  await expect(repeat).toBeDisabled();
  expect(held).toBeUndefined();
  const add=page.getByRole('button',{name:'Add to ticket',exact:true});
  await expect(add).toBeDisabled();
  const quantity=page.getByRole('spinbutton',{name:'Quantity',exact:true});
  await expect(quantity).toHaveValue('1');
  await expect(page.getByRole('button',{name:'Decrease quantity',exact:true})).toBeDisabled();
  await page.getByRole('button',{name:'Increase quantity',exact:true}).tap();
  await expect(quantity).toHaveValue('2');
  await quantity.fill('3');
  await expect(add).toHaveAccessibleDescription('Side: choose 1 more.',{timeout:3000});
  const disabledColor=await add.evaluate(button=>getComputedStyle(button).backgroundColor);
  await page.getByRole('checkbox',{name:'Beans'}).check();
  await expect(add).toBeEnabled();
  await quantity.fill('101');
  await expect(add).toBeDisabled();
  await expect(add).toHaveAccessibleDescription('Enter a whole quantity from 1 to 100.');
  await quantity.fill('3');
  await expect(add).toHaveAccessibleDescription('');
  expect(await add.evaluate(button=>getComputedStyle(button).backgroundColor)).not.toBe(disabledColor);
  await add.click();
  await expect(quick).toHaveValue('',{timeout:2500});
  await expect(menuTiles.getByRole('button',{name:/Quick pick 7.*Sweet tea/})).toBeVisible();
  await expect(draft.getByText('3 × Wrap',{exact:true})).toBeVisible();
  await expect(draft.getByRole('button',{name:'Add one more Wrap',exact:true})).toHaveCount(0);
  expect(held).toBeUndefined();
  soldOut=true;await page.clock.runFor(15_050);
  await expect(draft.getByText('Remove sold-out items before holding this ticket.')).toBeVisible();
  await expect(repeat).toBeDisabled();
  const available=view.getByRole('button',{name:'Show available items only',exact:true});
  await quick.fill('tea');
  await available.click();
  await expect(available).toHaveAttribute('aria-pressed','true');
  await expect(available).toBeFocused();
  await expect(quick).toHaveValue('tea');
  await expect(marks).toHaveAttribute('aria-pressed','true');
  await expect(menuTiles.getByRole('button',{name:/Quick pick 7.*Sweet tea/})).toHaveCount(0);
  await expect(page.getByText('No available quick picks match.')).toBeVisible();
  const resetFilters=page.getByRole('button',{name:'Reset menu filters',exact:true});
  await resetFilters.tap();
  await expect(quick).toBeFocused();
  await expect(quick).toHaveValue('');
  await expect(marks).toHaveAttribute('aria-pressed','false');
  await expect(available).toHaveAttribute('aria-pressed','false');
  await expect(menuTiles.getByRole('button',{name:/Cookie/})).toBeVisible();
  await expect(menuTiles.getByRole('button',{name:/Quick pick 7.*Sweet tea/})).toBeDisabled();
  await expect(draft.getByRole('button',{name:/Remove Sweet tea/})).toHaveCount(2);
  await expect(draft.getByRole('button',{name:/Remove Wrap/})).toHaveCount(1);
  expect(held).toBeUndefined();
  await marks.tap();await available.tap();
  await quick.fill('7');await quick.press('Enter');
  await expect(page.getByText('Sweet tea is sold out. Nothing was added.')).toBeVisible();
  await expect(draft.getByRole('button',{name:/Remove Sweet tea/})).toHaveCount(2);
  expect(held).toBeUndefined();
  soldOut=false;await page.clock.runFor(15_050);
  await expect(menuTiles.getByRole('button',{name:/Quick pick 7.*Sweet tea/})).toBeVisible();
  await expect(repeat).toBeEnabled();
  await draft.getByRole('button',{name:'Hold ticket',exact:true}).click();
  await expect(page.getByRole('button',{name:'Resume Sweet tea · $10.00'})).toBeVisible();
  expect(held).toEqual({expectedMenuId:menuId,channel:'walk-up',note:'',tipCents:0,lines:['tea','tea','wrap'].map(itemId=>({
    itemId,variantId:'regular',quantity:itemId==='wrap'?3:1,modifierIds:itemId==='wrap'?['beans']:[],
  }))});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);

  await quick.fill('tea');
  await menuTiles.getByRole('button',{name:/Quick pick 7.*Sweet tea/}).tap();
  await expect(quick).toHaveValue('');
  await expect(marks).toHaveAttribute('aria-pressed','true');
  await wrapTile.tap();
  await expect(page.getByText('Allergy note: Contains wheat')).toBeVisible();
  menuId='menu-two';await page.clock.runFor(15_050);
  await expect(draft.getByText(/The menu changed/)).toBeVisible();
  const staleChoice=page.getByRole('group',{name:'Unavailable item choice'});
  await expect(staleChoice.getByRole('status')).toHaveText('Wrap changed or is no longer available. It was not added.');
  await expect(draft.getByRole('button',{name:/Remove Wrap/})).toHaveCount(0);
  await expect(draft.getByRole('button',{name:'Hold ticket',exact:true})).toBeDisabled();
  await staleChoice.getByRole('button',{name:'Discard item choice'}).click();
  await expect(staleChoice).toHaveCount(0);
  await expect(marks).toHaveAttribute('aria-pressed','false');
  await expect(available).toHaveAttribute('aria-pressed','false');
  await expect(repeat).toBeDisabled();
  await expect(draft.getByRole('button',{name:'Hold ticket',exact:true})).toBeDisabled();
  await page.screenshot({path:test.info().outputPath('draft-repeat-stale-390px.png')});
});
