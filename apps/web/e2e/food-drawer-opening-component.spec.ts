import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';
import {registerMenuDefinition} from '@operatoros/sdk/food-register-pricing';

test('390px opening cash recovers the exact original drawer after a lost response and reload',async({page})=>{
 const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41995';
 const tenant='synthetic-opening',station='station-a',cashier='cashier-a',prefix='/api/modules/food-truck-ops/register/';
 const definition=registerMenuDefinition.parse({label:'Test menu',items:[{id:'tea',name:'Sweet tea',allergyNotes:'',variants:[{id:'regular',name:'Regular',priceCents:200}],modifierGroups:[]}],favoriteItemIds:[],taxBasisPoints:0,effectiveAt:null});
 const commands:{id:string;floatCents:number}[]=[];let saved:any=null;
 const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
   import React from 'react';import {createRoot} from 'react-dom/client';
   import Register from './src/components/industry/FoodTruckRegister';
   localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
   createRoot(document.getElementById('root')!).render(<Register tenantId={${JSON.stringify(tenant)}} canWrite={true} canManage={false}/>);
 `},bundle:true,write:false,outfile:'food-opening.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')}});
 await page.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
  if(!url.pathname.startsWith(prefix))return route.abort();
  expect(req.headers()['x-tenant-id']).toBe(tenant);
  const path=url.pathname.slice(prefix.length);
  if(path==='stations'&&req.method()==='GET')return route.fulfill({json:{stations:[
    {id:station,label:'Main truck',cashierId:cashier,assignedToYou:true,activeDrawer:saved},
    {id:'station-b',label:'Second truck',cashierId:cashier,assignedToYou:true,activeDrawer:null}],nextCursor:null}});
  if(path==='stations/'+station+'/menus/active'&&req.method()==='GET')return route.fulfill({json:{id:'menu-one',availability:[],definition}});
  if(path.startsWith('stations/'+station+'/drawers/')&&req.method()==='PUT'){
   const id=path.split('/').at(-1)!,floatCents=req.postDataJSON().floatCents;
   commands.push({id,floatCents});
   if(commands.length===1)return route.fulfill({status:503,json:{error:'Synthetic network failure'}});
   saved={id,stationId:station,cashierId:cashier,floatCents,openedAt:'2026-12-23T13:15:00Z',closedAt:null};
   return route.fulfill({status:201,json:{...saved,id:'wrong-drawer'}});
  }
  if(saved&&path==='drawers/'+saved.id+'/orders'&&req.method()==='GET')return route.fulfill({json:{orders:[],nextCursor:null}});
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('textbox',{name:'Opening cash',exact:true}).fill('45.25');
 await page.getByRole('button',{name:'Open drawer',exact:true}).click();
 await expect(page.getByText('Original opening $45.25 is still unconfirmed.',{exact:false})).toBeVisible();
 await expect(page.getByLabel('Register station')).toBeDisabled();
 await expect(page.getByRole('textbox',{name:'Opening cash',exact:true})).toHaveAttribute('readonly','');
 await page.getByRole('button',{name:'Check saved opening'}).click();
 await expect(page.getByRole('textbox',{name:'Opening cash',exact:true})).toHaveValue('45.25');
 await page.getByRole('button',{name:'Retry original opening'}).click();
 await expect(page.getByRole('alert')).toContainText('Could not verify the exact original opening');
 expect(commands).toHaveLength(2);expect(commands[1]).toEqual(commands[0]);
 await page.reload();await page.addScriptTag({content:built.outputFiles[0].text});
 await expect(page.getByRole('region',{name:'Original drawer opening recovery'})).toBeVisible();
 await expect(page.getByLabel('Register station')).toBeDisabled();
 await expect(page.getByRole('searchbox',{name:'Find a menu item'})).toHaveCount(0);
 await page.getByRole('button',{name:'Resume verified opening'}).click();
 await expect(page.getByRole('searchbox',{name:'Find a menu item'})).toBeVisible();
 expect(commands).toHaveLength(2);
 expect(await page.evaluate(tenant=>sessionStorage.getItem('operatoros:register-opening:'+JSON.stringify(tenant)),tenant)).toBeNull();
});
