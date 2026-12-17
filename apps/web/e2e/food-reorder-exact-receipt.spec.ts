import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
let script='';
test.beforeAll(async()=>{
 const build=(req('esbuild') as typeof import('esbuild')).build;
 const result=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
  import React from 'react';import {createRoot} from 'react-dom/client';
  import Desk from './src/components/industry/FoodTruckReorderWorksheet';
  localStorage.setItem('activeTenantId','reorder-tenant');
  createRoot(document.getElementById('root')).render(<Desk tenant="reorder-tenant" station="test-station" ingredient="test-stock"/>);
 `},format:'iife',platform:'browser',jsx:'automatic',bundle:true,write:false,outfile:'food-reorder-receipt.js',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 script=result.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
});
const base='/api/modules/food-truck-ops/register/stations/test-station/stock/ingredients/test-stock/reorder-worksheets';
const orig='http://127.0.0.1:47702';
const countedAt='2027-01-09T15:00:00.000Z',createdAt='2027-01-09T15:15:00.000Z',reviewedAt='2027-01-09T15:30:00.000Z';
for(const outcome of ['recover-exact','withhold-mismatch'] as const)
test('Food Truck reorder receipt never confirms a different review ('+outcome+')',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const expected={stockRevision:4,targetQuantity:20,sourceRef:'FIXTURE-01',note:'Internal stock planning only.'};
 const reviewedReason='Checked the count and exact source.';
 const wrongReview='99999999-aaaa-4bbb-8ccc-000000000000';
 type Row=typeof expected & {worksheetId:string;status:'draft'|'reviewed';reviewId:string|null;reviewedAt:string|null;reviewReason:string|null;
   ingredientLabel:string;unit:string;physicalCountId:string;countedAt:string;countedQuantity:number;onHand:number;lowStockAt:number;reorderQuantity:number;createdAt:string};
 let row:Row|null=null,reads=0;
 const puts:string[]=[];
 await page.route('**/*',async route=>{
  const r=route.request(),url=new URL(r.url());
  if(url.origin!==orig)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  expect(r.headers()['x-tenant-id']).toBe('reorder-tenant');
  if(r.method()==='GET'){
   expect(url.pathname).toBe(base);
   reads++;
   return route.fulfill({json:{current:{unit:'each',name:'Synthetic cups',onHand:4,lowStockAt:5,revision:4},
    eligible:true,basis:{id:'physical-count-1',countedAt,countedQuantity:7},more:false,worksheets:row?[row]:[]}});
  }
  expect(r.method()).toBe('PUT');
  expect(url.pathname.startsWith(base+'/')).toBe(true);
  puts.push(url.pathname);
  if(!row){
   expect(r.postDataJSON()).toEqual(expected);
   row={...expected,worksheetId:url.pathname.slice(base.length+1),ingredientLabel:'Synthetic cups',unit:'each',
    physicalCountId:'physical-count-1',countedAt,countedQuantity:7,onHand:4,lowStockAt:5,reorderQuantity:16,createdAt,
    reviewedAt:null,reviewReason:null,reviewId:null,status:'draft'};
   return route.fulfill({status:201,json:outcome==='recover-exact'?{...row,worksheetId:'unrelated-worksheet',reorderQuantity:61}:row});
  }
  const reviewId=url.pathname.split('/').at(-1);
  expect(url.pathname).toBe(base+'/'+row.worksheetId+'/reviews/'+reviewId);
  expect(r.postDataJSON()).toEqual({reason:reviewedReason,reviewed:true});
  row={...row,status:'reviewed',reviewedAt,reviewReason:reviewedReason,reviewId:outcome==='recover-exact'?reviewId!:wrongReview};
  return route.fulfill({status:201,json:{...row,reviewId:wrongReview}});
 });
 await page.goto(orig);await page.addScriptTag({content:script});
 await page.getByText('Private reorder worksheet',{exact:true}).first().click();
 const desk=page.getByRole('region',{name:'Private reorder worksheet'});
 await desk.getByRole('button',{name:'Load reorder worksheets'}).click();
 const buildForm=desk.getByRole('form',{name:'Build reorder worksheet'});
 await buildForm.getByLabel('Target quantity (each)').fill('20');
 await buildForm.getByLabel('Internal source reference').fill(expected.sourceRef);
 await buildForm.getByLabel('Private planning note').fill(expected.note);
 await buildForm.getByRole('button',{name:'Save reorder worksheet'}).click();
 await expect(desk.getByText('Private worksheet saved. No stock was changed.')).toBeVisible();
 await expect(desk.getByText('16 each planned · 4 on hand → target 20 · threshold 5')).toBeVisible();
 const review=desk.getByRole('form',{name:'Mark reorder worksheet reviewed'});
 await review.getByLabel('Review note').fill(reviewedReason);
 await review.getByRole('checkbox').check();
 await review.getByRole('button',{name:'Mark worksheet reviewed'}).click();
 if(outcome==='recover-exact'){
  await expect(desk.getByText('Marked reviewed. No purchase was placed or sent.')).toBeVisible();
  await expect(desk.getByRole('heading',{name:'Reviewed worksheet'})).toBeVisible();
 }else{
  await expect(desk.getByRole('alert')).toContainText('The exact worksheet receipt could not be verified');
  await expect(desk.getByText('Marked reviewed. No purchase was placed or sent.')).toHaveCount(0);
  await expect(desk.getByRole('button',{name:'Retry original worksheet action'})).toBeVisible();
 }
 expect(puts).toHaveLength(2);
 expect(reads).toBe(3);
});
