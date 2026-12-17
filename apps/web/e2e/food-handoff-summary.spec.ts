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
