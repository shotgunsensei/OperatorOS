import { expect,test } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';

const origin='http://127.0.0.1:47706',tenant='discount-tenant',drawer='fixture-drawer',order='order-341920';
const base='/api/modules/food-truck-ops/register/drawers/'+drawer;
let javascript:string;
test.beforeAll(async()=>{
 const result=await build({stdin:{resolveDir:resolve(import.meta.dirname,'..'),loader:'tsx',contents:`
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import Desk from './src/components/industry/FoodTruckDiscountDesk';
  localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
  createRoot(document.getElementById('root')!).render(<Desk tenant="${tenant}" drawer="${drawer}"
    onApplied={saved=>document.body.setAttribute('data-applied-order',saved.orderId)}/>);
 `},format:'iife',platform:'browser',jsx:'automatic',bundle:true,write:false,outfile:'food-discount-fixture.js',
 tsconfig:resolve(import.meta.dirname,'../tsconfig.json'),define:{'process.env.NODE_ENV':'"test"','process.env':'{}'}});
 javascript=result.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
});

for(const kind of ['discount','comp'] as const)test('390px Food Truck holds an uncertain '+kind+' until the original approval is verified',async({page})=>{
 const writes:{path:string;payload:unknown}[]=[];
 await page.setViewportSize({width:390,height:844});
 await page.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  expect(request.headers()['x-tenant-id']).toBe(tenant);
  if(url.pathname===base+'/discount-candidates')return route.fulfill({json:{tickets:[{
   orderId:order,version:3,subtotalCents:1000,taxCents:80,totalCents:1080,limitCents:500,
   compLines:[{index:0,name:'Soda',variantName:null,amountCents:300}],
  }],nextCursor:null}});
  expect(request.method()).toBe('PUT');
  expect(url.pathname).toContain(base+'/orders/'+order+'/discount/');
  const approvalId=url.pathname.split('/').at(-1);
  const command=request.postDataJSON();
  writes.push({path:url.pathname,payload:command});
  expect(command).toEqual({expectedVersion:3,reason:'Manager checked the ticket',...(kind==='comp'?{compLineIndex:0}:{amountCents:200})});
  const cents=kind==='comp'?300:200;
  const lines=[{name:'Soda',quantity:1,lineCents:300},{name:'Wrap',quantity:1,lineCents:700}];
  const receipt={id:approvalId,orderId:order,expectedVersion:3,version:4,reason:command.reason,amountCents:cents,
   actorId:'operator',approvedAt:'2026-12-18T20:00:00Z',originalQuote:{totalCents:1080,taxCents:80,tipCents:0,lines},
   discountedQuote:{totalCents:Math.round((1000-cents)*1.08),taxCents:(1000-cents)*0.08,tipCents:0,lines,
   discountCents:cents,...(kind==='comp'?{compLineIndex:0}:{})}};
  const wrong=kind==='comp'?{...receipt,discountedQuote:{...receipt.discountedQuote,compLineIndex:1}}:{...receipt,orderId:'other-order'};
  return route.fulfill({status:writes.length===1?201:200,json:writes.length===1?wrong:receipt});
 });
 await page.goto(origin);await page.addScriptTag({content:javascript});
 await page.getByText('Manager discounts',{exact:true}).click();
 const desk=page.getByRole('region',{name:'Manager discounts'});
 await desk.getByRole('button',{name:'Find eligible unpaid tickets'}).click();
 await desk.getByLabel('Unpaid ticket').selectOption(order);
 if(kind==='comp'){
  await desk.getByLabel('Approval type').selectOption('comp');
  await desk.getByLabel('Comp item').selectOption('0');
 }else await desk.getByLabel('Discount amount').fill('2.00');
 await desk.getByLabel('Approval reason').fill('Manager checked the ticket');
 await desk.getByRole('button',{name:kind==='comp'?'Approve item comp':'Approve discount',exact:true}).click();
 await expect(desk.getByRole('alert')).toContainText('Could not verify this exact discount approval.',{timeout:2500});
 await expect(desk.getByRole('status')).toHaveCount(0);
 await expect(page.locator('body[data-applied-order]')).toHaveCount(0);
 await expect(desk.getByRole('button',{name:'Refresh unpaid tickets'})).toBeDisabled();
 await desk.getByRole('button',{name:'Retry original discount approval'}).click();
 await expect(desk.getByRole('status')).toContainText(kind==='comp'?'Comp approved: $3.00':'Discount approved: $2.00');
 await expect(page.locator('body')).toHaveAttribute('data-applied-order',order);
 expect(writes).toHaveLength(2);
 expect(writes[1]).toEqual(writes[0]);
});
