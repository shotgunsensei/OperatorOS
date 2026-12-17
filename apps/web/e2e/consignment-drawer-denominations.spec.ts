import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('cashier counts denominations without seeing expected cash and only the existing counted amount is submitted',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentCashShift';",
  "localStorage.setItem('activeTenantId','shop-fixture');createRoot(document.getElementById('root')).render(<C tenantId='shop-fixture' canEdit={true} setActive={()=>{}}/>);",
 ].join('\n')},write:false,bundle:true,outfile:'cash-denominations.js',platform:'browser',format:'iife',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const js=built.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
 const css=built.outputFiles.find(f=>f.path.endsWith('.css'))?.text;
 const today=new Date().toISOString().slice(0,10);
 let closes=0;
 await page.route('**/*',async route=>{
  const url=new URL(route.request().url());if(url.origin!=='https://desk.invalid')return route.abort();
  if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  if(url.pathname.endsWith('/cash-shift'))return route.fulfill({json:{active:{id:'shop-shift',openingCents:1000,shiftOn:today},lastClose:null}});
  if(!url.pathname.endsWith('/cash-shift/shop-shift/close'))return route.abort();
  closes++;
  expect(route.request().postDataJSON()).toEqual({countedCents:4226,note:'Synthetic exact count.',verified:true});
  return route.fulfill({status:201,json:{id:'saved',shiftId:'shop-shift',shiftOn:today,openingCents:1000,receiptCount:1,
   recordedCashCents:3220,expectedCents:4220,countedCents:4226,varianceCents:6,note:'Synthetic exact count.'}});
 });
 await page.goto('https://desk.invalid/fixture');if(css)await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await page.getByText('My cash drawer shift',{exact:true}).click();
 const form=page.getByRole('form',{name:'Blind close cash shift'});
 await form.getByText('Count bills and coins',{exact:true}).click();
 await form.getByLabel('$20 bills',{exact:true}).fill('2');
 await form.getByLabel('$1 bills',{exact:true}).fill('1');
 await form.getByLabel('$1 coins',{exact:true}).fill('1');
 await form.getByLabel('25¢ coins',{exact:true}).fill('1');
 const pennies=form.getByLabel('1¢ coins',{exact:true});
 await pennies.fill('1');await pennies.press('Enter');
 await expect(form.getByRole('status')).toHaveText('Physical count total: $42.26');
 await expect(form.getByLabel('Independently counted drawer (USD)')).toHaveValue('');
 await expect(page.getByText(/^Expected:/)).toHaveCount(0);
 await form.getByRole('button',{name:'Use physically counted total'}).click();
 await expect(form.getByLabel('Independently counted drawer (USD)')).toHaveValue('42.26');
 expect(closes).toBe(0);
 await form.getByLabel('Count note').fill('Synthetic exact count.');
 await form.getByRole('checkbox').check();await form.getByRole('button',{name:'Seal blind cash count'}).click();
 await expect(page.getByRole('region',{name:'Last sealed cash close'})).toContainText('Variance: $0.06');
 expect(closes).toBe(1);
});
