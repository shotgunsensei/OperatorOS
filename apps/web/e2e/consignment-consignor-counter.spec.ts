import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px returning consignor counter opens exact current native intake or manager batch and refuses stale owner',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const party={id:'c1',tenantId:'fixture',kind:'consignor',version:2,status:'active',title:'Alex',data:{reference:'REF-001'}};
 const stale={...party,id:'c2',title:'Alex',status:'inactive',data:{reference:'REF-002'}};
 const other={...party,id:'c3',tenantId:'other',data:{reference:'REF-003'}};
 const agreement={id:'a1',tenantId:'fixture',kind:'consignor_agreement',version:1,status:'recorded',title:'Terms',data:{consignorId:'c1',effectiveOn:'2026-01-01',consignorShareBps:6000}};
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentConsignorCounter';localStorage.setItem('activeTenantId','fixture');function App(){const [records,setRecords]=useState(${JSON.stringify([party,stale,other,agreement])});return <><button onClick={()=>setRecords(old=>old.map(r=>r.id==='c1'?{...r,version:r.version+1}:r))}>Change current owner version</button><C tenantId='fixture' records={records} ready={true} canEdit={true} manager={true} onOpen={(r,a)=>{window.opened=[r.id,a]}}/></>}createRoot(document.getElementById('root')).render(<App/>);`},write:false,bundle:true,outfile:'owner.js',platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 await page.route('**/*',route=>new URL(route.request().url()).pathname==='/fixture'?route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'}):route.abort());
 await page.goto('https://desk.invalid/fixture');await page.addScriptTag({content:built.outputFiles.find(f=>f.path.endsWith('.js'))!.text});const input=page.getByLabel('Find consignor reference or name');await input.fill('REF-002');await input.press('Enter');await expect(page.getByRole('button',{name:'Receive another item for this consignor'})).toBeDisabled();
 await input.fill('REF-003');await expect(page.getByText('No matching current consignors.')).toBeVisible();await input.fill('REF-001');await input.press('Enter');await expect(page.getByText('Recorded current split 60%',{exact:false})).toBeVisible();
 await page.getByRole('button',{name:'Receive another item for this consignor'}).click();expect(await page.evaluate(()=>Reflect.get(window,'opened'))).toEqual(['c1','receive']);
 await page.getByRole('button',{name:'Change current owner version'}).click();await expect(page.getByRole('alert')).toContainText('changed');await input.press('Enter');await page.getByRole('button',{name:'Prepare managed intake batch for this consignor'}).click();expect(await page.evaluate(()=>Reflect.get(window,'opened'))).toEqual(['c1','batch']);
});
