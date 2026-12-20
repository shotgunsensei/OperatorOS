import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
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
 if(outcome==='recover-exact'){
  await buildForm.getByText('Estimate whole supplier packs',{exact:true}).click({timeout:2000});
  const pack=buildForm.getByLabel('Units per supplier pack (each)');
  await pack.fill('0');
  await expect(buildForm.getByText(/supplier packs to reach/)).toHaveCount(0);
  await pack.fill('6');
  await expect(buildForm.getByText('3 supplier packs to reach the target.')).toBeVisible();
  await expect(buildForm.getByText(/18 each in whole packs.*2 each above target/)).toBeVisible();
  const quote=buildForm.getByLabel('Quoted price per pack (USD, optional)');
  await quote.fill('12.35');
  await expect(buildForm.getByText('Estimated pack subtotal: $37.05',{exact:true})).toBeVisible();
  await quote.press('Enter');
  await expect(buildForm).toBeVisible();
  await pack.fill('8');
  await expect(buildForm.getByText('2 supplier packs to reach the target.')).toBeVisible();
  await expect(buildForm.getByText(/16 each in whole packs.*0 each above target/)).toBeVisible();
  await expect(buildForm.getByText('Estimated pack subtotal: $24.70',{exact:true})).toBeVisible();
  await buildForm.getByText('Compare a second pack quote',{exact:true}).click();
  await buildForm.getByLabel('Second option units per pack (each)').fill('10');
  const second=buildForm.getByLabel('Second option price per pack (USD)');
  await second.fill('10.01');
  await expect(buildForm.getByText('Second option subtotal is $4.68 lower.',{exact:true})).toBeVisible();
  await expect(buildForm.getByText(/Second option: 2 packs.*4 each above target.*20.02/)).toBeVisible();
  await second.press('Enter');
  expect(puts).toHaveLength(0);
  await second.fill('12.35');
  await expect(buildForm.getByText('Both options have the same subtotal.',{exact:true})).toBeVisible();
  await quote.fill('12.345');
  await expect(buildForm.getByText(/Estimated pack subtotal/)).toHaveCount(0);
  await expect(buildForm.getByText('Both options have the same subtotal.',{exact:true})).toHaveCount(0);
  await expect(buildForm.getByLabel('Target quantity (each)')).toHaveValue('20');
  await pack.press('Enter');
  await expect(buildForm).toBeVisible();
  expect(puts).toHaveLength(0);
  expect(reads).toBe(1);
 }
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

for(const outcome of ['current','changed-stock','changed-review','changed-workspace'] as const)
test('390px downloads only the exact current reviewed reorder plan ('+outcome+')',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const row={worksheetId:'private-worksheet-id',status:'reviewed',reviewId:'private-review-id',reviewedAt,
   reviewReason:'PRIVATE manager review',ingredientLabel:'Synthetic cups',unit:'each',physicalCountId:'private-count-id',
   countedAt,countedQuantity:7,stockRevision:4,onHand:4,lowStockAt:5,targetQuantity:20,reorderQuantity:16,
   sourceRef:'PRIVATE source',note:'PRIVATE planning note',createdAt};
 let reads=0,writes=0,downloads=0;
 const media:string[]=[];
 page.on('download',()=>downloads++);
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==orig)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  if(url.pathname.startsWith('/media/operatoros/workflows/food-truck-ops/')){
   media.push(url.pathname);
   return route.fulfill({path:resolve(web,'public',url.pathname.slice(1)),contentType:'image/webp'});
  }
  expect(url.pathname).toBe(base);
  expect(req.headers()['x-tenant-id']).toBe('reorder-tenant');
  if(req.method()!=='GET'){writes++;return route.fulfill({status:500});}
  reads++;
  const refresh=reads===2;
  if(refresh&&outcome==='changed-workspace')await page.evaluate(()=>localStorage.setItem('activeTenantId','different-tenant'));
  const changed=refresh&&outcome==='changed-stock';
  const refreshed=refresh&&outcome==='changed-review'?{...row,reviewId:'different-review'}:row;
  return route.fulfill({json:{current:{unit:'each',name:'Synthetic cups',onHand:changed?5:4,lowStockAt:5,revision:changed?5:4},
    eligible:true,basis:{id:'private-count-id',countedAt,countedQuantity:7},more:false,worksheets:[refreshed]}});
 });
 await page.goto(orig);await page.addScriptTag({content:script});
 await page.getByText('Private reorder worksheet',{exact:true}).first().click();
 const desk=page.getByRole('region',{name:'Private reorder worksheet'});
 await desk.getByRole('button',{name:'Load reorder worksheets'}).click();
 const action=desk.getByRole('button',{name:'Download reviewed reorder plan'});
 await expect(action).toBeVisible({timeout:1500});
 expect(reads).toBe(1);expect(downloads).toBe(0);
 if(outcome==='current'){
  const form=desk.getByRole('form',{name:'Build reorder worksheet'});
  await form.getByLabel('Internal source reference').fill('new-supplier-reference');
  await form.getByLabel('Private planning note').fill('Keep this new planning note.');
  await form.getByRole('button',{name:'Copy prior reviewed target (20 each)'}).click();
  await expect(form.getByLabel('Target quantity (each)')).toHaveValue('20');
  await expect(form.getByLabel('Target quantity (each)')).toBeFocused();
  await expect(form.getByLabel('Internal source reference')).toHaveValue('new-supplier-reference');
  await expect(form.getByLabel('Private planning note')).toHaveValue('Keep this new planning note.');
  await expect(form.getByText('Planned amount 16 each')).toBeVisible();
  expect(reads).toBe(1);expect(writes).toBe(0);
  const help=desk.locator('details').filter({has:page.locator('summary',{hasText:'Show me how to read the reorder plan'})});
  const summary=help.locator('summary');
  await expect(summary).toBeVisible();
  expect(await action.evaluate((button,summary)=>!!(button.compareDocumentPosition(summary)&Node.DOCUMENT_POSITION_FOLLOWING),(await summary.elementHandle())!)).toBe(true);
  await expect(help.locator('img')).toHaveCount(0);
  expect(media).toHaveLength(0);
  await action.focus();
  await page.keyboard.press('Tab');
  await expect(summary).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(help).toHaveJSProperty('open',true);
  await expect(help).toContainText('Counted 7 at the last physical count');
  await expect(help).toContainText('does not place an order, send anything, or change inventory');
  await help.locator('img').last().scrollIntoViewIfNeeded();
  await expect.poll(()=>help.locator('img').evaluateAll(images=>images.every(img=>(img as HTMLImageElement).naturalWidth>0))).toBe(true);
  expect(media).toHaveLength(2);
  expect(await help.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  await action.click({trial:true});
  await expect(summary).toBeFocused();
  await page.keyboard.press('Space');
  await expect(help).toHaveJSProperty('open',false);
  expect(reads).toBe(1);expect(writes).toBe(0);expect(downloads).toBe(0);

  const [download]=await Promise.all([page.waitForEvent('download'),action.click()]);
  expect(download.suggestedFilename()).toBe('reviewed-reorder-plan.txt');
  const file=await readFile((await download.path())!,'utf-8');
  expect(file).toContain('Synthetic cups');
  expect(file).toContain('Latest physical count: 7 each');
  expect(file).toContain('Current on hand: 4 each');
  expect(file).toContain('Target: 20 each');
  expect(file).toContain('Planned replenishment: 16 each');
  expect(file).toContain('Not a purchase order');
  expect(file).not.toMatch(/PRIVATE|private-(worksheet|review|count)-id/);
 }else{
  await action.click();
  await expect(desk.getByRole('alert')).toContainText('No file was downloaded.');
  expect(downloads).toBe(0);
 }
 expect(reads).toBe(2);expect(writes).toBe(0);
 expect(await desk.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});
