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
      if(url.searchParams.get('timezone')==='America/New_York')return route.fulfill({json:{...report,localDay:day,timezone:'America/New_York',start:day+'T05:00:00.000Z',end:'2027-01-03T05:00:00.000Z'}});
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
  await expect(desk.getByRole('region',{name:'Drawer discrepancies'})).toHaveCount(0);
  await expect(desk.getByText('Blind-close discrepancy',{exact:true})).toHaveCount(0);
  expect(checks).toBe(2);
  await desk.getByLabel('Close calendar basis').selectOption('local');
  await desk.getByRole('button',{name:'New York',exact:true}).click();
  await desk.getByLabel('Close date (business time zone)').fill(day);
  await expect(desk).toContainText('Reviewed UTC window: 2027-01-02 05:00:00 UTC to 2027-01-03 05:00:00 UTC');
  await desk.getByRole('button',{name:'Compare sealed drawers'}).click();
  await expect(desk).toContainText('Business day 2027-01-02 · America/New_York');
  const pendingLocal=page.waitForEvent('download');await download.click();const localFile=await pendingLocal;
  expect(localFile.suggestedFilename()).toBe('station-cash-close-'+day+'-America_New_York.csv');
  expect(await readFile((await localFile.path())!,'utf8')).toContain('2027-01-02T05:00:00.000Z,2027-01-03T05:00:00.000Z');
});

test('390px manager documents an offsetting sealed shortage without changing the station close',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41996';
  const station='00000000-0000-4000-8000-000000000001',tenant='synthetic-close-desk',day='2027-01-02';
  const shortage='00000000-0000-4000-8000-000000000002',overage='00000000-0000-4000-8000-000000000003';
  const openedAt=day+'T09:00:00.000Z',closedAt=day+'T10:00:00.000Z';
  const amounts={opening:'1000',cash:'500',movements:'-100',refunds:'50',expected:'1350'};
  const report={stationId:station,start:day+'T00:00:00.000Z',end:'2027-01-03T00:00:00.000Z',observedAt:day+'T20:30:00.000Z',
    status:'sealed_only',totals:{opening:'2000',cash:'1000',movements:'-200',refunds:'100',expected:'2700',counted:'2700',variance:'0'},
    sealed:[{drawerId:shortage,openedAt,closedAt,...amounts,counted:'1300',variance:'-50'},
      {drawerId:overage,openedAt,closedAt:day+'T12:00:00.000Z',...amounts,counted:'1400',variance:'50'}],open:[],unverified:[]};
  const close={closeAt:closedAt,openingFloatCents:1000,appliedCashCents:'500',movementNetCents:'-100',
    refundedCashCents:'50',expectedCents:'1350',countedCents:1300,varianceCents:'-50'};
  const basisDigest='a'.repeat(64);
  const expected={revision:0,basisDigest,outcome:'explained',reason:'Compared sealed count sheet',sourceRef:null,reviewed:true};
  const path='/api/modules/food-truck-ops/register/stations/'+station+'/history/'+shortage+'/discrepancy';
  let exact=false,posted=false;
  const writes:string[]=[];
  const saved={revision:1,basisDigest,drawerId:shortage,stationId:station,outcome:expected.outcome,reason:expected.reason,
    sourceRef:null,reviewedBy:'synthetic-manager',reviewedAt:day+'T20:45:00.000Z',frozenClose:close};
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Desk from './src/components/industry/FoodTruckStationDayClose';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Desk tenant={${JSON.stringify(tenant)}} station={${JSON.stringify(station)}}/>);
  `},bundle:true,write:false,outfile:'food-close-fixture.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname.includes('/'+station+'/')&&url.searchParams.get('day')===day&&req.method()==='GET')return route.fulfill({json:report});
    if(req.method()==='GET'&&url.pathname===path)return route.fulfill({json:{basisDigest,close:exact?close:{...close,closeAt:day+'T11:00:00.000Z'},
      operator:{id:'synthetic-cashier',name:'Synthetic cashier'},nonzero:true,canReview:true,revision:posted?1:0,reviews:posted?[saved]:[]}});
    if(req.method()==='PUT'&&url.pathname.startsWith(path+'/')){
      expect(req.postDataJSON()).toEqual(expected);
      writes.push(url.pathname);posted=true;
      return route.fulfill({status:writes.length===1?201:200,json:writes.length===1?{...saved,drawerId:overage}:saved});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});
  await page.getByText('Station daily cash close',{exact:true}).click();
  const desk=page.getByRole('region',{name:'Station daily cash close'});
  await desk.getByLabel('Close date (UTC)').fill(day);
  await desk.getByRole('button',{name:'Compare sealed drawers'}).click();
  await expect(desk.getByText('1 short drawer · $0.50 total shortage')).toBeVisible();
  await expect(desk.getByText('1 over drawer · $0.50 total overage')).toBeVisible();
  const row=desk.getByRole('article').filter({hasText:shortage});
  await row.locator('summary').filter({hasText:'Blind-close discrepancy'}).click();
  const load=row.getByRole('button',{name:'Load discrepancy review'});
  await load.click();
  await expect(row.getByRole('alert')).toContainText('no longer matches the verified station comparison');
  await expect(row.getByRole('form',{name:'Document discrepancy'})).toHaveCount(0);
  expect(writes).toHaveLength(0);
  exact=true;
  await load.click();
  const form=row.getByRole('form',{name:'Document discrepancy'});
  await form.getByLabel('Documented outcome').selectOption('explained');
  await form.getByLabel('Review reason').fill(expected.reason);
  await form.getByRole('checkbox').check();
  await form.getByRole('button',{name:'Save discrepancy audit'}).click();
  await expect(row.getByRole('alert')).toContainText('Could not confirm the original audit entry');
  await expect(row.getByText('Audit entry saved. The sealed drawer variance is unchanged.')).toHaveCount(0);
  await row.getByRole('button',{name:'Retry original discrepancy review'}).click();
  await expect(row.getByText('Audit entry saved. The sealed drawer variance is unchanged.')).toBeVisible();
  await expect(row.getByText('Review 1 · Explained')).toBeVisible();
  await expect(desk.getByText('1 short drawer · $0.50 total shortage')).toBeVisible();
  await expect(desk.getByRole('button',{name:'Download verified station cash CSV'})).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[1]).toBe(writes[0]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({path:test.info().outputPath('station-shortage-review-390px.png')});
});

test('390px closed-shift audit keeps the original command after a mismatched save response',async({page})=>{
  const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41996';
  const tenant='synthetic-audit',station='station-a',drawer='drawer-a';
  const close={closeAt:'2027-01-02T10:00:00.000Z',openingFloatCents:1000,appliedCashCents:'500',
    movementNetCents:'-100',refundedCashCents:'50',expectedCents:'1350',countedCents:1300,varianceCents:'-50'};
  const expected={basisDigest:'a'.repeat(64),revision:0,outcome:'followup_required',reason:'Recheck the sealed cash count',sourceRef:null,reviewed:true};
  const saved={drawerId:drawer,stationId:station,basisDigest:expected.basisDigest,revision:1,outcome:expected.outcome,
    reason:expected.reason,sourceRef:null,reviewedBy:'synthetic-manager',reviewedAt:'2027-01-02T10:30:00.000Z',frozenClose:close};
  const path='/api/modules/food-truck-ops/register/stations/'+station+'/history/'+drawer+'/discrepancy';
  const code=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Desk from './src/components/industry/FoodTruckShiftDiscrepancy';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<Desk tenant=${JSON.stringify(tenant)} station=${JSON.stringify(station)}
      drawer=${JSON.stringify(drawer)}/>);
  `},bundle:true,write:false,outfile:'food-discrepancy-fixture.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
    alias:{'@':resolve(web,'src')}});
  let reads=0;
  const writes:string[]=[];
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(url.pathname===path&&req.method()==='GET'){
      reads++;
      return route.fulfill({json:{basisDigest:expected.basisDigest,close,operator:{id:'cashier',name:'Cashier'},nonzero:true,
        canReview:true,revision:writes.length?1:0,reviews:writes.length?[saved]:[]}});
    }
    if(url.pathname.startsWith(path+'/')&&req.method()==='PUT'){
      expect(req.postDataJSON()).toEqual(expected);writes.push(url.pathname);
      return route.fulfill({status:writes.length===1?201:200,json:writes.length===1
        ?{...saved,frozenClose:{...close,countedCents:1400}}:saved});
    }
    return route.abort();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);await page.addScriptTag({content:code.outputFiles[0].text});
  await page.locator('summary').filter({hasText:'Blind-close discrepancy'}).click();
  const desk=page.getByRole('region',{name:'Blind-close discrepancy'});
  await desk.getByRole('button',{name:'Load discrepancy review'}).click();
  const form=desk.getByRole('form',{name:'Document discrepancy'});
  await form.getByLabel('Review reason').fill(expected.reason);
  await form.getByRole('checkbox').check();
  await form.getByRole('button',{name:'Save discrepancy audit'}).click();
  await expect(desk.getByRole('alert')).toContainText('Could not confirm the original audit entry');
  await expect(desk.getByText(/Audit entry saved/)).toHaveCount(0);
  await expect(form.getByLabel('Review reason')).toHaveValue(expected.reason);
  await expect(form.getByRole('button',{name:'Save discrepancy audit'})).toBeDisabled();
  expect(reads).toBe(1);
  await desk.getByRole('button',{name:'Retry original discrepancy review'}).click();
  await expect(desk.getByText('Audit entry saved. The sealed drawer variance is unchanged.')).toBeVisible();
  await expect(desk.getByText('Review 1 · Follow-up required')).toBeVisible();
  expect([reads,writes.length]).toEqual([2,2]);expect(writes[1]).toBe(writes[0]);
});
