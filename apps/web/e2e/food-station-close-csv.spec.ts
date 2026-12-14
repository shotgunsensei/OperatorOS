import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';
import {readFile} from 'node:fs/promises';

test('390px manager downloads exact sealed cash then changed evidence withholds a replacement',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41996';
  const station='00000000-0000-4000-8000-000000000001',tenant='synthetic-close-desk',day='2027-01-02';
  const amounts={opening:'1000',cash:'500',movements:'-100',refunds:'50',expected:'1350',counted:'1349',variance:'-1'};
  const report={stationId:station,start:day+'T00:00:00.000Z',end:'2027-01-03T00:00:00.000Z',observedAt:'2027-01-02T20:30:00.000Z',
    status:'sealed_only',totals:amounts,sealed:[{drawerId:'00000000-0000-4000-8000-000000000002',
      openedAt:'2027-01-02T11:00:00.000Z',closedAt:'2027-01-02T20:00:00.000Z',...amounts}],
    open:[{drawerId:'00000000-0000-4000-8000-000000000003',openedAt:'2027-01-02T20:15:00.000Z',isCarryIn:false}],unverified:[]};
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Desk from './src/components/industry/FoodTruckStationDayClose';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Desk tenant={${JSON.stringify(tenant)}} station={${JSON.stringify(station)}}/>);
  `},bundle:true,write:false,outfile:'food-close-fixture.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  let checks=0;
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    if(url.pathname.includes('/'+station+'/')&&url.searchParams.get('day')===day){
      expect(req.method()).toBe('GET');
      expect(req.headers()['x-tenant-id']).toBe(tenant);
      checks++;
      return route.fulfill({json:checks===1?report:{...report,totals:{...amounts,variance:'0'}}});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});
  await page.getByText('Station daily cash close',{exact:true}).click();
  const desk=page.getByRole('region',{name:'Station daily cash close'});
  await desk.getByLabel('Close date (UTC)').fill(day);
  await desk.getByRole('button',{name:'Compare sealed drawers'}).click();
  const download=desk.getByRole('button',{name:'Download verified station cash CSV'});
  await expect(download).toBeVisible();
  const pending=page.waitForEvent('download');await download.click();const file=await pending;
  expect(file.suggestedFilename()).toBe('station-cash-close-'+day+'.csv');
  const path=await file.path();expect(path).not.toBeNull();
  const csv=await readFile(path!,'utf8');
  expect(csv.split('\r\n')[1]).toMatch(/,1,1000,500,-100,50,1350,1349,-1$/);
  expect(csv).not.toContain(report.open[0].drawerId);
  await desk.getByRole('button',{name:'Compare sealed drawers'}).click();
  await expect(desk.getByText(/CSV unavailable/)).toBeVisible();
  await expect(download).toHaveCount(0);
  expect(checks).toBe(2);
});
