import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

test('390px manager loads only paid stock exceptions and uses an exact mode-scoped next page',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41993',tenant='synthetic-ingredient-exception',station='station';
  const path='/api/modules/food-truck-ops/register/stations/'+station+'/stock/sale-usage';
  const success={receiptId:'deducted-sale',recordedAt:'2027-01-02T16:00:00.000Z',status:'deducted'};
  const gap={receiptId:'count-needed',recordedAt:'2027-01-02T14:00:00.000Z',status:'unsupported_modifiers'};
  const older={receiptId:'recipe-missing',recordedAt:'2027-01-01T16:00:00.000Z',status:'missing_recipe'};
  const checks: string[]=[];
  const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Stock from './src/components/industry/FoodTruckStock';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Stock tenant={${JSON.stringify(tenant)}} station={${JSON.stringify(station)}}/>);
  `},bundle:true,write:false,outfile:'food-stock-exceptions.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    if(url.pathname===path.replace('/sale-usage','/ingredients')){
      expect(req.method()).toBe('GET');
      expect(req.headers()['x-tenant-id']).toBe(tenant);
      checks.push('fresh ingredients');
      return route.fulfill({json:{ingredients:[{id:'i1',name:'Fresh tea',unit:'mL',revision:2,onHand:20,lowStockAt:null}],nextCursor:null}});
    }
    if(url.pathname!==path)return route.abort();
    expect(req.method()).toBe('GET');
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    checks.push(url.search);
    if(!url.search)return route.fulfill({json:{entries:[success],nextCursor:null}});
    if(url.search==='?outcome=exceptions')return route.fulfill({json:{entries:[gap],nextCursor:gap.receiptId}});
    if(url.search==='?after=count-needed&outcome=exceptions')return route.fulfill({json:{entries:[older],nextCursor:null}});
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByText('Stock and recipes',{exact:true}).click();
  const desk=page.getByRole('region',{name:'Cash sale ingredient usage'});
  await desk.getByRole('button',{name:'View cash sale usage'}).click();
  await expect(desk.getByText('Recipe ingredients deducted',{exact:true})).toBeVisible();
  await desk.getByRole('button',{name:'Ingredient exceptions',exact:true}).click();
  await expect(desk.getByText('Receipt count-needed',{exact:false})).toBeVisible();
  await expect(desk.getByText('Recipe ingredients deducted',{exact:true})).toHaveCount(0);
  await expect(desk.getByText(/do not charge the customer again/i)).toBeVisible();
  await desk.getByRole('button',{name:'Review a physical spot count',exact:true}).click();
  const count=page.getByRole('region',{name:'Physical count run'});
  await expect(count.getByText(/No ingredients are preselected/i)).toBeVisible();
  await expect(page.getByText('Physical count run',{exact:true})).toBeFocused();
  const tea=count.getByRole('checkbox',{name:'Count Fresh tea · mL'});
  await expect(tea).not.toBeChecked();
  await expect(count.getByLabel('Private count reason')).toBeEmpty();
  await expect(count.getByRole('button',{name:'Start count run'})).toBeDisabled();
  await tea.check();
  await expect(desk.getByRole('button',{name:'Review a physical spot count',exact:true})).toBeDisabled();
  await desk.getByRole('button',{name:'Older exceptions',exact:true}).click();
  await expect(desk.getByText('Receipt recipe-missing',{exact:false})).toBeVisible();
  await expect(desk.getByText('Receipt count-needed',{exact:false})).toBeVisible();
  await desk.getByRole('button',{name:'Show all paid receipts'}).click();
  await expect(desk.getByText('Recipe ingredients deducted',{exact:true})).toBeVisible();
  await expect(desk.getByText('Receipt recipe-missing',{exact:false})).toHaveCount(0);
  expect(checks).toEqual(['','?outcome=exceptions','fresh ingredients','?after=count-needed&outcome=exceptions','']);
});
