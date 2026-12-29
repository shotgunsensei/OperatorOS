import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { build } from 'esbuild';
import type { FoodPickupAllocationDesk } from '../src/lib/auth';

test('a saved pickup slot stays acknowledged while stale ticket actions are unavailable', async ({page}) => {
  const web = resolve(import.meta.dirname, '..');
  const require = createRequire(resolve(web, 'package.json'));
  const origin = 'http://127.0.0.1:41973', tenant = 'synthetic-food-pickup-tenant';
  const routeBase = '/api/modules/food-truck-ops/register/stops/stop/stations/station/pickup-plan/allocations';
  const drawer = 'fixture-drawer', order = 'fixture-order', actorId='11111111-1111-4111-8111-111111111111';
  const desk: FoodPickupAllocationDesk = {
    planRevision: 1, canAllocate: true, truncated: false, choices: [{start:'17:00',end:'17:15',limit:4}],
    tickets: [{drawerId:drawer,orderId:order,version:1,availableForMenu:true,assignedElsewhere:false,revision:0,allocation:null}],
  };
  const saved = {revision:1,planRevision:1,action:'allocate' as const,localStart:'17:00',
    slotStart:'2090-10-22T17:00:00.000Z',slotEnd:'2090-10-22T17:15:00.000Z',recordedAt:'2090-10-22T15:00:00.000Z'};
  let reads = 0, writes = 0, allowRefresh = false;
  const bundle = await build({
    stdin:{resolveDir:web,loader:'tsx',contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import Allocations from './src/components/industry/FoodTruckPickupAllocations';
      localStorage.setItem('activeTenantId', ${JSON.stringify(tenant)});
      createRoot(document.getElementById('root')!).render(<Allocations tenant={${JSON.stringify(tenant)}} stop="stop" station="station"/>);
    `},bundle:true,write:false,outfile:'pickup-refresh.js',platform:'browser',format:'iife',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
    alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  });
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/') return route.fulfill({contentType:'text/html',
      body:'<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div></body></html>'});
    if (!url.pathname.startsWith(routeBase) || request.headers()['x-tenant-id'] !== tenant) return route.abort();
    if (url.pathname === routeBase && request.method() === 'GET') {
      reads++;
      if (writes && !allowRefresh) return route.fulfill({status:503,json:{error:'Synthetic refresh unavailable'}});
      return route.fulfill({json:desk});
    }
    if(request.method()==='GET'&&url.pathname.startsWith(routeBase+'/'+drawer+'/'+order+'/')){
      return route.fulfill({json:{tenantId:tenant,stopId:'stop',stationId:'station',drawerId:drawer,orderId:order,operationId:url.pathname.split('/').at(-1),actorId,
        state:writes?'recorded':'not_recorded',input:writes?{action:'allocate',revision:0,orderVersion:1,planRevision:1,slotStart:'17:00'}:null,value:writes?saved:null}});
    }
    if (request.method() === 'PUT' && url.pathname.startsWith(routeBase+'/'+drawer+'/'+order+'/')) {
      writes++;
      expect(request.postDataJSON()).toEqual({action:'allocate',revision:0,orderVersion:1,planRevision:1,slotStart:'17:00',expectedActorId:actorId});
      desk.tickets[0] = {...desk.tickets[0]!,revision:1,version:2,allocation:saved};
      return route.abort();
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  const area = page.getByRole('region',{name:'Assign held pickup ticket'});
  await area.getByRole('button',{name:'Load held pickup tickets'}).click();
  await area.getByLabel('Held pickup ticket').selectOption(drawer+':'+order);
  await area.getByRole('combobox',{name:'Pickup slot',exact:true}).selectOption('17:00');
  await area.getByRole('button',{name:'Assign pickup slot',exact:true}).click();
  await expect(area.getByRole('button',{name:'Retry original pickup slot action'})).toBeVisible();
  await page.reload();
  await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  await area.getByRole('button',{name:'Retry original pickup slot action'}).click();
  await expect(area.getByRole('status')).toContainText('Internal slot recorded.');
  await expect(area.getByRole('status')).toContainText('Original pickup slot action recovered.');
  await expect(area.getByRole('button',{name:'Assign pickup slot',exact:true})).toHaveCount(0,{timeout:2500});
  await expect(area.getByRole('button',{name:'Release pickup slot',exact:true})).toHaveCount(0);
  await expect(area.getByRole('alert')).toContainText('Load held pickup tickets again');
  allowRefresh = true;
  await area.getByRole('button',{name:'Load held pickup tickets'}).click();
  await expect(area.getByText('Recorded slot 17:00 local · Plan revision 1')).toBeVisible();
  await expect(area.getByRole('button',{name:'Move pickup slot'})).toBeEnabled();
  expect(reads).toBe(3);
  expect(writes).toBe(1);
});
