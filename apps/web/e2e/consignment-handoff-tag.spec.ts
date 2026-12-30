import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('exact batch tag focuses original finding and a refreshed revision resets the draft on a phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentIntakeReview';",
  "const batch={id:'batch',version:1,tenantId:'fixture',data:{receiptRows:JSON.stringify([{id:'a',sku:'A-1'},{id:'b',sku:'A-10'}]),itemCount:2}};function Demo(){const [version,set]=React.useState(1);const records=['a','b'].map((id,i)=>({id,version:i?1:version,kind:'stock_item',status:'received',data:{batchIntakeId:'batch',sku:i?'A-10':'A-1'}}));const ops={records,create:async record=>{window.handoffWrites=(window.handoffWrites??0)+1;window.handoffRecord=record;return record;},reload:()=>{}};return <><button onClick={()=>set(2)}>Simulate refreshed item</button><C ops={ops} batch={batch} canEdit={true}/></>;}createRoot(document.getElementById('root')).render(<Demo/>);",
 ].join('\n')},write:false,bundle:true,outfile:'handoff-scan.js',platform:'browser',format:'iife',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const js=built.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
 const css=built.outputFiles.find(f=>f.path.endsWith('.css'))?.text;
 await page.route('**/*',route=>route.request().url()==='https://desk.invalid/fixture'?
   route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'}):route.abort());
 await page.goto('https://desk.invalid/fixture');if(css)await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await page.getByText('Review physical intake handoff',{exact:true}).click();
 const scanner=page.getByRole('form',{name:'Scan a received batch tag'});
 const handoff=page.getByRole('form',{name:'Review physical intake handoff'});
 const field=scanner.getByRole('textbox',{name:'Scan an original handoff tag'});
 await field.fill('A-');await field.press('Enter');
 await expect(scanner.getByRole('status')).toContainText('No exact tag');
 await field.fill('a-1');await field.press('Enter');
 const finding=handoff.getByRole('combobox',{name:'A-1',exact:true});
 await expect(finding).toBeFocused();await expect(finding).toHaveValue('');
 await expect(handoff.getByRole('combobox',{name:'A-10',exact:true})).toHaveValue('');
 await scanner.getByRole('button',{name:'Present and matched',exact:true}).click();await expect(finding).toHaveValue('present');await expect(field).toBeFocused();await expect(handoff.getByText(/^1 of 2 findings selected\./)).toBeVisible();
 await field.fill('A-1');await field.press('Enter');await scanner.getByRole('button',{name:'Damaged',exact:true}).click();await expect(finding).toHaveValue('present');await expect(scanner.getByRole('status')).toContainText('already has a finding');
 await handoff.getByLabel('Handoff evidence reference').fill('SYNTHETIC-1');
 await page.getByRole('button',{name:'Simulate refreshed item'}).click();
 await expect(finding).toHaveValue('');
 await expect(handoff.getByLabel('Handoff evidence reference')).toHaveValue('');
 await scanner.getByRole('button',{name:'Ready for next handoff tag'}).click();
 await expect(field).toBeFocused();
 await field.fill('A-1');await field.press('Enter');await scanner.getByRole('button',{name:'Present and matched',exact:true}).click();
 await field.fill('A-10');await field.press('Enter');await scanner.getByRole('button',{name:'Damaged',exact:true}).click();await expect(handoff.getByText(/^2 of 2 findings selected\./)).toBeVisible();await expect(field).toBeFocused();
 await handoff.getByLabel('Handoff evidence reference').fill('SYNTHETIC-2');expect(await page.evaluate(()=> (window as Window & {handoffWrites?:number}).handoffWrites??0)).toBe(0);
 await handoff.getByRole('checkbox').check();await handoff.getByRole('button',{name:'Seal intake handoff'}).click();expect(await page.evaluate(()=> (window as Window & {handoffWrites?:number}).handoffWrites)).toBe(1);
 const recorded=await page.evaluate(()=> (window as Window & {handoffRecord?:{data:{observationsA:string;reference:string;verified:boolean}}}).handoffRecord);
 expect(recorded?.data).toMatchObject({reference:'SYNTHETIC-2',verified:true});expect(JSON.parse(recorded!.data.observationsA)).toEqual([{id:'a',version:2,result:'present'},{id:'b',version:1,result:'damaged'}]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
