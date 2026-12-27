import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

test.use({hasTouch:true});
test('390px manager combines planned portions, sees unknown counts, and rechecks without writes',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42641',tenant='prep-synthetic',station='station',menu='menu';
  const base='/api/modules/food-truck-ops/register/stations/'+station;
  const items=[{id:'tea',name:'Tea'},{id:'soup',name:'Soup'}].map(item=>({...item,allergyNotes:'',variants:[{id:'regular',name:'Regular',priceCents:300}],modifierGroups:[]}));
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';import Stock from './src/components/industry/FoodTruckStock';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Stock tenant={${JSON.stringify(tenant)}} station={${JSON.stringify(station)}}/>);
  `},bundle:true,write:false,outfile:'prep-plan.js',format:'iife',platform:'browser',jsx:'automatic',loader:{'.css':'empty'},
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')}});
  let checks=0;
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===base+'/menus/active'&&req.method()==='GET')return route.fulfill({json:{id:menu,availability:[],definition:{label:'Lunch menu',items,favoriteItemIds:[],taxBasisPoints:0,effectiveAt:null}}});
    if(url.pathname===base+'/stock/menus/'+menu+'/prep-plan'&&req.method()==='POST'){
      checks++;const {lines}=req.postDataJSON();expect(lines).toEqual([{itemId:'tea',variantId:'regular',quantity:4},{itemId:'soup',variantId:'regular',quantity:2}]);
      if(checks===3)return route.fulfill({status:409,json:{code:'REGISTER_RECIPE_MENU_CHANGED',error:'The active menu changed. Reopen it before publishing a recipe.'}});
      return route.fulfill({json:{stationId:station,menuId:menu,observedAt:'2026-12-27T12:00:00Z',status:checks===1?'balance_unknown':'recorded_balances',
        lines:lines.map((line:{itemId:string},i:number)=>({...line,name:items[i].name,variantName:'Regular',recipeId:'recipe'+i,recipeRevision:1,status:'covered'})),
        ingredients:[{ingredientId:'flour',name:'Flour',unit:'g',required:400,onHand:checks===1?250:500,revision:checks===1?1:2,shortage:checks===1?150:0},
          {ingredientId:'water',name:'Water',unit:'mL',required:80,onHand:checks===1?null:0,revision:checks===1?0:1,shortage:checks===1?null:80}]}});
    }
    throw new Error('Unexpected request '+req.method()+' '+url.pathname);
  });
  await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByText('Stock and recipes',{exact:true}).tap();
  const desk=page.getByRole('region',{name:'Ingredient prep plan'});
  await desk.getByRole('button',{name:'Open current prep menu'}).tap();
  for(const [name,quantity] of [['Tea · Regular','4'],['Soup · Regular','2']]){
    await desk.getByLabel('Item and size to prep').selectOption({label:name});
    await expect(desk.getByLabel('Planned portions')).toBeEmpty();
    await desk.getByLabel('Planned portions').fill(quantity);
    await desk.getByRole('button',{name:'Add prep line'}).tap();
  }
  await desk.getByRole('button',{name:'Calculate ingredient needs'}).tap();
  await expect(desk.getByText('Recorded shortfall 150 g')).toBeVisible();await expect(desk.getByText('Shortage unknown · physical count needed')).toBeVisible();
  await expect(desk.getByText(/no guarantee of stock on hand now/i)).toBeVisible();
  expect(checks).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  await desk.getByRole('button',{name:'Recheck ingredient balances'}).tap();
  await expect(desk.getByText('Recorded shortfall 80 mL')).toBeVisible();await expect(desk.getByText('No shortfall on recorded balance')).toBeVisible();
  await desk.getByRole('button',{name:'Recheck ingredient balances'}).tap();
  await expect(desk.getByRole('alert')).toContainText('active menu changed');await expect(desk.getByRole('region',{name:'Prep ingredient results'})).toHaveCount(0);
  expect(checks).toBe(3);
});
