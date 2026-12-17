import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('pending condition requires original tagged item inspection on phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentIntakeFloorResolution';",
  "const review={id:'handoff',version:1}, line={id:'item',sku:'TAG-A',result:'present'}; function App(){const [receipt,setReceipt]=React.useState(null);const stock={id:'item',kind:'stock_item',status:'received',version:1,data:{sku:'TAG-A',batchCondition:'needs_review'}};const ops={records:receipt?[stock,receipt]:[stock],create:async (payload)=>{ const res=await fetch('/fixture-api',{method:'POST',body:JSON.stringify(payload)});setReceipt(await res.json());},reload:()=>{}};return <C ops={ops} review={review} line={line} canEdit={true}/>;}createRoot(document.getElementById('root')).render(<App/>);",
 ].join('\n')},write:false,bundle:true,outfile:'intake-condition.js',platform:'browser',format:'iife',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const js=built.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
 const css=built.outputFiles.find(f=>f.path.endsWith('.css'))?.text;
 await page.route('**/*',async route=>{
  const url=new URL(route.request().url());if(url.origin!=='https://desk.invalid')return route.abort();
  if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  if(url.pathname!=='/fixture-api')return route.abort();
  expect(route.request().postDataJSON()).toMatchObject({kind:'intake_floor_resolution',data:{handoffId:'handoff',handoffVersion:1,stockId:'item',
     stockVersion:1,expectedFinding:'condition_review',reference:'SYNTH-COND-INSPECTION',verified:true}});
  return route.fulfill({json:{kind:'intake_floor_resolution',data:{handoffId:'handoff',stockId:'item',expectedFinding:'condition_review',
    reference:'SYNTH-COND-INSPECTION',recordedOn:'2026-12-13'}}});
 });
 await page.goto('https://desk.invalid/fixture');if(css)await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await page.getByText('Review condition of TAG-A for the floor',{exact:true}).click();
 await expect(page.getByText(/condition was not approved/)).toBeVisible();
 await page.getByLabel('Floor resolution reference').fill('SYNTH-COND-INSPECTION');
 await page.getByLabel('What was physically verified').fill('Inspected the original item and verified physical condition.');
 await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Seal finding and place on floor'}).click();
 await expect(page.getByText(/Floor release recorded for TAG-A/)).toContainText('SYNTH-COND-INSPECTION');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
