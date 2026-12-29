import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';
test('phone shift workboard opens only exact assigned station, lane and manager close review',async({page})=>{
 const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:42689',tenant='synthetic-tenant',truck='11111111-1111-4111-8111-111111111111',prep='22222222-2222-4222-8222-222222222222';
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  'import React from "react";import {createRoot} from "react-dom/client";import Workboard from "./src/components/industry/FoodTruckShiftWorkboard";import {setActiveTenantId} from "@/lib/auth";setActiveTenantId('+JSON.stringify(tenant)+');createRoot(document.getElementById("root")!).render(<Workboard tenant='+JSON.stringify(tenant)+' canManage={true} onRegister={(id,history)=>document.body.dataset.next=id+":"+history} onKitchen={lane=>document.body.dataset.next=lane.stationId+":"+lane.lane}/>);'},bundle:true,write:false,outfile:'workboard.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},alias:{'@':resolve(web,'src')}});
 await page.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
  expect(req.method()).toBe('GET');expect(req.headers()['x-tenant-id']).toBe(tenant);
  if(url.pathname.endsWith('/stations'))return route.fulfill({json:{stations:[{id:truck,label:'Truck 1',assignedToYou:true,activeDrawer:{id:'open',floatCents:1000,closedAt:null}}],nextCursor:null}});
  if(url.pathname.endsWith('/stations/kitchen'))return route.fulfill({json:{lanes:[{stationId:prep,label:'Truck 2',lane:'hot'}],nextCursor:null}});
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByText('Shift workboard — register, kitchen and close',{exact:true}).click();
 await page.getByRole('button',{name:'Load my work stations'}).click();
 const board=page.getByRole('region',{name:'Shift workboard'}),one=board.getByRole('article').filter({hasText:'Truck 1'}),two=board.getByRole('article').filter({hasText:'Truck 2'});
 await expect(one).toContainText('Drawer open');await one.getByRole('button',{name:'Resume exact register'}).click();await expect(page.locator('body')).toHaveAttribute('data-next',truck+':false');
 await one.getByRole('button',{name:'Review this station’s closed shifts'}).click();await expect(page.locator('body')).toHaveAttribute('data-next',truck+':true');
 await expect(two.getByRole('button',{name:/register/i})).toHaveCount(0);await two.getByRole('button',{name:'Open hot prep for this truck'}).click();await expect(page.locator('body')).toHaveAttribute('data-next',prep+':hot');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
