import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..');
const require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('390px internal safe-drop overview rejects stale or changed sealed drawer totals',async({page})=>{
  const origin='http://127.0.0.1:41963',tenant='synthetic-food-handoff',sealedAt='2026-12-14T12:30:12.994Z';
  const prefix='/api/modules/food-truck-ops/register/stations/synthetic-station/history/synthetic-drawer';
  const verified={drawerId:'synthetic-drawer',sealedAt,recordedDrops:2,receivedDrops:1,waitingDrops:1,
    recordedCents:6400,receivedCents:2500,waitingCents:3900};
  let reads=0,writes=0;
  const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
    import SafeDrops from './src/components/industry/FoodTruckSafeDrops';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    function Harness(){
      const [revision,setRevision]=useState(0);
      return <><button type="button" onClick={()=>setRevision(r=>r+1)}>Receipt attempt fixture</button>
        <SafeDrops tenant=${JSON.stringify(tenant)} station="synthetic-station" drawer="synthetic-drawer"
          summarySealedAt=${JSON.stringify(sealedAt)} summaryRevision={revision}/></>;
    }
    createRoot(document.getElementById('root')!).render(<Harness/>);
  `},bundle:true,write:false,outfile:'food-safe-drop-summary.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',handler=>{
    const req=handler.request(),url=new URL(req.url());
    if(url.origin!==origin)return handler.abort();
    if(url.pathname==='/')return handler.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    if(req.method()!=='GET'){writes++;return handler.abort();}
    if(url.pathname!==prefix+'/safe-drops/handoff-summary')return handler.abort();
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    reads++;
    if(reads===2)return handler.fulfill({status:200,json:{...verified,sealedAt:'2026-12-14T12:45:12.994Z'}});
    if(reads===4)return handler.fulfill({status:403,json:{code:'REGISTER_MANAGER_REQUIRED'}});
    return handler.fulfill({status:200,json:verified});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:built.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
  await page.getByText('Safe-drop handoff',{exact:true}).click();
  const overview=page.getByRole('region',{name:'Drawer handoff totals'});
  const totals=overview.getByLabel('Verified safe-drop amounts');
  const check=overview.getByRole('button',{name:'Check handoff totals',exact:true});
  await check.click();
  await expect(totals).toContainText('$64.00');
  await expect(totals).toContainText('$25.00');
  await expect(totals).toContainText('$39.00');
  await check.click();
  await expect(overview.getByRole('alert')).toContainText('verify the complete handoff');
  await expect(totals).toHaveCount(0);
  await check.click();
  await expect(totals).toBeVisible();
  await page.getByRole('button',{name:'Receipt attempt fixture',exact:true}).click();
  await expect(totals).toHaveCount(0);
  await check.click();
  await expect(overview.getByRole('alert')).toBeVisible();
  await expect(totals).toHaveCount(0);
  expect(reads).toBe(4);
  expect(writes).toBe(0);
});

test('390px manager checks the exact safe drop after a mismatched receipt without repeating the write',async({page})=>{
  const origin='http://127.0.0.1:41964',tenant='synthetic-food-handoff';
  const prefix='/api/modules/food-truck-ops/register/stations/synthetic-station/history/synthetic-drawer/safe-drops';
  const drop={id:'11111111-1111-4111-8111-111111111111',amountCents:3900,movedAt:'2026-12-14T12:20:12.994Z',evidence:null,canAccept:true};
  const writes:string[]=[];
  let exactReads=0;
  const built=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import SafeDrops from './src/components/industry/FoodTruckSafeDrops';
    localStorage.setItem('activeTenantId',${JSON.stringify(tenant)});
    createRoot(document.getElementById('root')!).render(<SafeDrops tenant=${JSON.stringify(tenant)} station="synthetic-station" drawer="synthetic-drawer"/>);
  `},bundle:true,write:false,outfile:'food-safe-drop-check.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))}});
  await page.route('**/*',handler=>{
    const req=handler.request(),url=new URL(req.url());
    if(url.origin!==origin)return handler.abort();
    if(url.pathname==='/')return handler.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
    expect(req.headers()['x-tenant-id']).toBe(tenant);
    if(req.method()==='PUT'){
      writes.push(url.pathname);
      expect(url.pathname).toMatch(new RegExp(prefix+'/'+drop.id+'/[a-f0-9-]{36}$'));
      expect(req.postDataJSON()).toEqual({sourceRef:'SHIFT-039',amountCents:3900,movedAt:drop.movedAt,independentlyReceived:true,expectedActorId:'synthetic-manager'});
      return handler.fulfill({status:201,json:{sourceRef:'OTHER-RECEIPT',acceptedAt:'2026-12-14T13:01:00.000Z'}});
    }
    if(url.pathname===prefix)return handler.fulfill({json:{drops:[drop],nextCursor:null}});
    expect(url.pathname).toMatch(new RegExp(prefix+'/'+drop.id+'/[a-f0-9-]{36}$'));
    exactReads++;
    const evidence={sourceRef:'SHIFT-039',acceptedAt:'2026-12-14T13:01:00.000Z'};
    const basis={actorId:'synthetic-manager',stationId:'synthetic-station',drawerId:'synthetic-drawer',movementId:drop.id,commandId:url.pathname.split('/').at(-1),amountCents:drop.amountCents,movedAt:drop.movedAt};
    return handler.fulfill({json:exactReads===1?{...basis,state:'absent',evidence:null}:exactReads===2?{...basis,movementId:'other',state:'matched',evidence}:exactReads===3?{...basis,actorId:'other-manager',state:'matched',evidence}:{...basis,state:'matched',evidence}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.addScriptTag({content:built.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
  await page.getByText('Safe-drop handoff',{exact:true}).click();
  const handoff=page.getByRole('region',{name:'Safe-drop handoff'});
  await handoff.getByRole('button',{name:'Load recorded safe drops'}).click();
  await handoff.getByLabel('Internal handoff reference').fill('SHIFT-039');
  await handoff.getByRole('checkbox').check();
  await handoff.getByRole('button',{name:'Record independent receipt'}).click();
  await expect(handoff.getByRole('alert')).toContainText('Could not verify the original receipt');
  await expect(handoff.getByText('Independent receipt recorded: OTHER-RECEIPT')).toHaveCount(0);
  await page.reload();
  await page.addScriptTag({content:built.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
  await page.getByText('Safe-drop handoff',{exact:true}).click();
  const check=handoff.getByRole('button',{name:'Check original handoff receipt'});
  await check.click();
  await expect(handoff.getByRole('alert')).toContainText('no longer matches');
  await expect(handoff.getByRole('button',{name:'Retry same handoff receipt'})).toHaveCount(0);
  await check.click();
  await expect(handoff.getByRole('alert')).toContainText('belongs to another manager');
  await expect(handoff.getByRole('button',{name:'Retry same handoff receipt'})).toHaveCount(0);
  await check.click();
  await expect(handoff.getByText('Independent receipt recorded: SHIFT-039')).toBeVisible();
  await expect(check).toHaveCount(0);
  expect(exactReads).toBe(4);
  expect(writes).toHaveLength(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
