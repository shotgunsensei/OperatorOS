import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px cashier resumes only reviewed current own unpaid stock holds across browsers without mutation',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const holdUntil=new Date(Date.now()+900000).toISOString();
 const row=(id:string,sku:string,kind='stock_item',tenantId='fixture',mine=true)=>({id,tenantId,kind,version:4,status:'held',title:id,data:{sku,askingPriceCents:1500,heldByMe:mine,holdUntil}});
 const records=[row('Coat','TAG-A'),row('Lamp','TAG-B'),row('Other cashier','TAG-C','stock_item','fixture',false),row('Other shop','TAG-D','stock_item','other'),row('Owned','TAG-E','owned_stock_item'),row('Ambiguous','TAG-F'),row('Duplicate','TAG-F','owned_stock_item')];
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentResumeHolds';localStorage.setItem('activeTenantId','fixture');function App(){const [records,setRecords]=useState(${JSON.stringify(records)});return <><button onClick={()=>setRecords(old=>old.map(r=>r.id==='Lamp'?{...r,version:r.version+1}:r))}>Simulate changed native hold</button><C tenantId='fixture' records={records} canEdit={true} onResume={ids=>{window.ids=ids}}/></>}createRoot(document.getElementById('root')).render(<App/>);`},write:false,bundle:true,outfile:'resume.js',platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 let requestCount=0;
 await page.route('**/*',route=>{if(new URL(route.request().url()).pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});requestCount++;return route.abort()});
 await page.goto('https://desk.invalid/fixture');await page.addScriptTag({content:built.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByText('Resume my existing unpaid holds (2)').click();await expect(page.getByText('Other cashier')).toHaveCount(0);await expect(page.getByText('Other shop')).toHaveCount(0);await expect(page.getByText('Owned')).toHaveCount(0);await expect(page.getByText('Ambiguous')).toHaveCount(0);
 await page.getByLabel('TAG-A · Coat', {exact:false}).check();await page.getByLabel('TAG-B · Lamp',{exact:false}).check();
 const review=page.getByLabel('I checked the physical items',{exact:false}),resume=page.getByRole('button',{name:'Resume reviewed unpaid holds'});
 await expect(resume).toBeDisabled();await review.check();await page.getByRole('button',{name:'Simulate changed native hold'}).click();await expect(resume).toBeDisabled();await expect(page.getByRole('alert')).toContainText('changed or expired');await page.getByRole('button',{name:'Remove TAG-B'}).click();await review.check();await resume.click();
 expect(await page.evaluate(()=>Reflect.get(window,'ids'))).toEqual(['Coat']);expect(requestCount).toBe(0);
});
