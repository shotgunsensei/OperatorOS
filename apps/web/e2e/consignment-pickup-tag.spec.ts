import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('pickup counter finds exact held custody across pages without opening a stale duplicate',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentPickupDesk';",
  "const data={noticeSentOn:'2026-11-10',pickupDueOn:'2026-11-30',noticeReference:'SYN-NOTICE'};const row=(id,sku,status,version=1)=>({id,kind:'stock_item',tenantId:'shop-fixture',title:id,status,version,data:{...data,sku,handoffOn:'2026-12-01'}});function App(){const [version,set]=React.useState(1);const padding=Array.from({length:27},(_,i)=>row('a'+i,'PAD-'+i,'withdrawn'));const ops={records:[...padding,row('z-late','LATE','withdrawn',version),row('completed','DONE','picked_up'),row('unexpected-a','DUP','withdrawn'),row('unexpected-b','DUP','sold')]};return <><button onClick={()=>set(2)}>Change exact custody version</button><C tenantId='shop-fixture' ops={ops} canEdit={true} onOpen={()=>{}}/></>;}createRoot(document.getElementById('root')).render(<App/>);",
 ].join('\n')},write:false,bundle:true,outfile:'pickup-tag.js',platform:'browser',format:'iife',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const js=built.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
 const css=built.outputFiles.find(f=>f.path.endsWith('.css'))?.text;
 await page.route('**/*',route=>route.request().url()==='https://desk.invalid/fixture'?
   route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'}):route.abort());
 await page.goto('https://desk.invalid/fixture');if(css)await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 const queue=page.getByRole('region',{name:'Internal pickup queue'});
 const finder=queue.getByRole('form',{name:'Find exact pickup tag'});
 const tag=finder.getByRole('textbox',{name:'Scan or enter a pickup tag'});
 const lookup=async(value:string)=>{await tag.fill(value);await tag.press('Enter');};
 await expect(queue.getByText(/LATE · z-late/)).toHaveCount(0);
 await lookup('late');await expect(queue.getByText(/LATE · z-late/)).toBeVisible();
 await expect(queue.getByRole('form',{name:'Review pickup LATE'})).toBeVisible();
 await page.getByRole('button',{name:'Change exact custody version'}).click();
 await expect(queue.getByRole('status')).toContainText('The original record changed');
 await expect(queue.getByRole('form',{name:'Review pickup LATE'})).toHaveCount(0);
 await lookup('DUP');await expect(queue.getByRole('status')).toContainText('More than one loaded item');
 await expect(queue.getByRole('button',{name:'Open original custody record'})).toHaveCount(0);
 await lookup('DONE');await expect(queue.getByText(/Pickup recorded · DONE · completed/)).toBeVisible();
 await tag.fill('PENDING');await expect(queue.getByText(/Pickup recorded · DONE/)).toHaveCount(0);
 await finder.getByRole('button',{name:'Clear pickup tag lookup'}).click();await expect(tag).toBeFocused();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
