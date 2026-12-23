import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
let fixture:string;
test.beforeAll(async()=>{
 const {build}=req('esbuild') as typeof import('esbuild');
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
 import React from 'react';import {createRoot} from 'react-dom/client';
 import Editor from './src/components/industry/FoodTruckMenuEditor';
 localStorage.setItem('activeTenantId','fixture-truck');
 function Fixture(){
  const [refresh,set]=React.useState(0);
  return <><span>Register refreshes: {refresh}</span><Editor tenant="fixture-truck" station="fixture-station" updated={()=>set(n=>n+1)}/></>;
 }
 createRoot(document.getElementById('root')).render(<Fixture/>);
 `},bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',outfile:'food-menu-confirmation.js',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
 nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 fixture=bundle.outputFiles[0].text;
});
for(const mismatch of ['price','station','schedule'] as const)
test('390px Food Truck menu confirms only the original draft after mismatched '+mismatch+' receipt',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const original={label:'Lunch menu',taxBasisPoints:0,effectiveAt:null,favoriteItemIds:['tea'],
   items:[{id:'tea',name:'Iced tea',allergyNotes:'',variants:[{id:'cup',name:'Cup',priceCents:325}],modifierGroups:[]}]};
 const time='2026-12-18T07:00:00.000Z';
 const stationId='fixture-station';
 const writes:Array<{url:string;body:string|null}>=[];
 let reviews=0;
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url()),p=url.pathname;
  if(p==='/')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>'});
  if(!p.includes('/stations/'+stationId+'/menus/'))return route.abort();
  expect(req.headers()['x-tenant-id']).toBe('fixture-truck');
  if(p.endsWith('/active'))return route.fulfill({json:{id:'original-1',stationId,definition:original,effectiveAt:time,publishedAt:time,availability:[]}});
  if(p.endsWith('/modifier-review')){
   reviews++;
   return route.fulfill({json:{draftId:p.split('/').at(-2),base:'original-1',digest:'a'.repeat(64),canPublishReviewed:true,changeCount:0,changes:[]}});
  }
  expect(req.method()).toBe('PUT');
  writes.push({url:req.url(),body:req.postData()});
  const exact=req.postDataJSON();
  if(writes.length===1&&mismatch==='price')exact.items[0].variants[0].priceCents++;
  // JSONB object key order may differ, including in nested definitions.
  const sorted=JSON.parse(JSON.stringify(exact,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?
    Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b))):v));
  const effectiveAt=writes.length===1&&mismatch==='schedule'?new Date(Date.parse(exact.effectiveAt)+60_000).toISOString():exact.effectiveAt??time;
  return route.fulfill({status:writes.length===1?201:200,json:{id:p.split('/').at(-1),
    stationId:writes.length===1&&mismatch==='station'?'different-station':stationId,definition:sorted,effectiveAt,publishedAt:time}});
 });
 await page.goto('https://menu-confirmation.invalid/');await page.addScriptTag({content:fixture});
 await page.getByRole('button',{name:'Edit station menu'}).click();
 await page.getByLabel('Menu name').fill('Lunch revised');
 if(mismatch==='schedule')await page.getByLabel(/Start time/).fill('2090-12-18T11:00');
 await page.getByRole('button',{name:mismatch==='schedule'?'Schedule menu':'Publish menu',exact:true}).click();
 await expect(page.getByRole('alert')).toContainText('The exact menu revision could not be confirmed.',{timeout:2500});
 await expect(page.getByText(/Active menu published|Scheduled for/)).toHaveCount(0);
 await expect(page.getByText('Register refreshes: 0')).toBeVisible();
 await expect(page.getByLabel('Menu name')).toBeDisabled();
 await page.getByRole('button',{name:'Retry publishing menu'}).click();
 if(mismatch==='schedule'){
  await expect(page.getByText(/Scheduled for .* The active menu is unchanged\./)).toBeVisible();
  await expect(page.getByText('Register refreshes: 0')).toBeVisible();
 }else{
  await expect(page.getByText('Active menu published. Existing tickets keep their original price.')).toBeVisible();
  await expect(page.getByText('Register refreshes: 1')).toBeVisible();
 }
 expect(reviews).toBe(1);
 expect(writes).toHaveLength(2);
 expect(writes[1]).toEqual(writes[0]);
});

test('390px copies a menu item as an independent reviewed draft',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const original={label:'Lunch menu',taxBasisPoints:0,effectiveAt:null,favoriteItemIds:['tea'],
   items:[{id:'tea',name:'Iced tea',allergyNotes:'Lemon',prepLane:'cold',variants:[{id:'cup',name:'Cup',priceCents:325}],
   modifierGroups:[{id:'flavor',name:'Flavor',minimum:1,maximum:1,options:[{id:'peach',name:'Peach',cents:25}]}]}]};
 const stamp='2026-12-18T07:00:00.000Z',stationId='fixture-station';
 const writes:any[]=[];
 await page.route('**/*',async route=>{
  const req=route.request(),p=new URL(req.url()).pathname;
  if(p==='/')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>'});
  if(!p.includes('/stations/'+stationId+'/menus/'))return route.abort();
  if(p.endsWith('/active'))return route.fulfill({json:{id:'original-1',stationId,definition:original,effectiveAt:stamp,publishedAt:stamp,availability:[]}});
  if(p.endsWith('/modifier-review'))return route.fulfill({json:{draftId:p.split('/').at(-2),base:'original-1',digest:'a'.repeat(64),canPublishReviewed:true,changeCount:0,changes:[]}});
  expect(req.method()).toBe('PUT');const definition=req.postDataJSON();writes.push(definition);
  return route.fulfill({json:{id:p.split('/').at(-1),stationId,definition,effectiveAt:stamp,publishedAt:stamp}});
 });
 await page.goto('https://menu-copy.invalid/');await page.addScriptTag({content:fixture});
 await page.getByRole('button',{name:'Edit station menu'}).click();
 await page.getByRole('button',{name:'Copy item'}).click();
 const copy=page.locator('details').filter({has:page.locator('summary',{hasText:'Iced tea copy'})});
 await expect(copy.getByLabel('Item name')).toBeFocused();
 await expect(copy.getByLabel('Variant price')).toHaveValue('3.25');
 await expect(copy.getByLabel('Allergy notes')).toHaveValue('Lemon');
 await expect(copy.getByLabel('Pin as favorite')).not.toBeChecked();
 await copy.getByLabel('Item name').fill('Peach tea');
 const renamedCopy=page.locator('details').filter({has:page.locator('summary',{hasText:'Peach tea'})});
 await expect(renamedCopy.getByLabel('Variant price')).toHaveValue('3.25');
 await renamedCopy.getByLabel('Variant price').fill('4.25');
 expect(writes).toHaveLength(0);
 await page.getByRole('button',{name:'Publish menu',exact:true}).click();
 await expect(page.getByText('Active menu published. Existing tickets keep their original price.')).toBeVisible();
 expect(writes).toHaveLength(1);
 const saved=writes[0], item=saved.items[1];
 expect(saved.favoriteItemIds).toEqual(['tea']);
 expect(saved.items[0]).toEqual(original.items[0]);
 expect(item.name).toBe('Peach tea');expect(item.id).not.toBe('tea');
 expect(item.variants[0].priceCents).toBe(425);expect(item.variants[0].id).not.toBe('cup');
 expect(item.modifierGroups[0].id).not.toBe('flavor');expect(item.modifierGroups[0].minimum).toBe(1);
 expect(item.modifierGroups[0].options[0].id).not.toBe('peach');
});
