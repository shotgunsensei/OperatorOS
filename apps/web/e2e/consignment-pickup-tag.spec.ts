import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('pickup counter finds exact held custody across pages without opening a stale duplicate',async({page})=>{
 await page.clock.setFixedTime(new Date('2026-12-14T18:00:00Z'));
 await page.setViewportSize({width:390,height:844});
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentPickupDesk';",
  "const data={noticeSentOn:'2026-11-10',pickupDueOn:'2026-11-30',noticeReference:'SYN-NOTICE',custodyCause:'consignor_request'};const row=(id,sku,status,version=1,binCode=null,tenantId='shop-fixture')=>({id,kind:'stock_item',tenantId,title:id,status,version,data:{...data,sku,binCode,handoffOn:'2026-12-01'}});function App(){const [version,set]=React.useState(1);const [stale,setStale]=React.useState(false);const [opens,setOpens]=React.useState(0);const padding=Array.from({length:27},(_,i)=>row('a'+i,'PAD-'+i,'withdrawn'));const extra=(id,sku,due,version=1)=>{const r=row(id,sku,'withdrawn',version);r.data.pickupDueOn=due;return r;};const follow=(id,stockId,expectedVersion,nextCheckOn)=>({id,kind:'pickup_queue_review',status:'recorded',tenantId:'shop-fixture',data:{stockId,expectedVersion,nextCheckOn,reviewNumber:1,pickupDueOn:'2026-12-20',noticeSentOn:data.noticeSentOn,noticeReference:data.noticeReference,outcome:'awaiting_pickup'}});const ops={canManage:true,refreshRequired:stale,reload:()=>setStale(false),records:[extra('internal-due','CHECK-DUE','2026-12-20'),extra('internal-future','CHECK-FUTURE','2026-12-20'),extra('changed','CHECK-CHANGED','2026-12-20',2),extra('overdue','CHECK-OVERDUE','2026-12-13'),extra('last-day','CHECK-LAST','2026-12-21'),extra('later','CHECK-LATER','2026-12-22'),extra('first-day','CHECK-FIRST','2026-12-15'),follow('f-due-'+version,'internal-due',1,'2026-12-14'),follow('f-future','internal-future',1,'2026-12-17'),follow('f-changed','changed',1,'2026-12-17'),...padding,row('z-late','LATE','withdrawn',version,'BACK/A2'),row('completed','DONE','picked_up',1,'ARCHIVE/A1'),row('foreign','FOREIGN','withdrawn',1,'PRIVATE/SHELF','other-shop'),row('bad-bin','BAD-BIN','withdrawn',1,'not a shelf'),row('unexpected-a','DUP','withdrawn'),row('unexpected-b','DUP','sold')]};return <><button onClick={()=>set(v=>v+1)}>Change exact custody version</button><button onClick={()=>setStale(true)}>Require workspace refresh</button><span>Opened records: {opens}</span><C tenantId='shop-fixture' ops={ops} canEdit={true} onOpen={()=>setOpens(n=>n+1)}/></>;}localStorage.setItem('activeTenantId','shop-fixture');createRoot(document.getElementById('root')).render(<App/>);",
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
 const writes:string[]=[];
 page.on('request',request=>{if(request.method()!=='GET')writes.push(request.method());});
 const view=queue.getByLabel('Pickup queue view');
 await view.selectOption('attention');
 await expect(queue.getByText('Original custody evidence changed since the latest internal review.')).toHaveCount(1);
 await expect(queue.getByText('Internal follow-up due today.')).toHaveCount(1);
 await expect(queue.getByText(/CHECK-FUTURE · internal-future/)).toHaveCount(0);
 await expect(queue.getByText(/Pickup recorded · DONE/)).toHaveCount(0);
 await queue.getByText(/CHECK-DUE · internal-due/).click();
 const drafted=queue.getByRole('form',{name:'Review pickup CHECK-DUE'});
 await drafted.getByLabel('Internal review reference').fill('DRAFT-BEFORE-NEW-REVIEW');
 await drafted.getByRole('checkbox').check();
 await page.getByRole('button',{name:'Change exact custody version'}).click();
 await expect(drafted.getByLabel('Internal review reference')).toHaveValue('',{timeout:3500});
 await expect(drafted.getByRole('checkbox')).not.toBeChecked();
 await view.selectOption('upcoming');
 await expect(queue.locator('summary').filter({hasText:/CHECK-FIRST · first-day/})).toContainText('Original pickup due 2026-12-15 UTC.');
 await expect(queue.locator('summary').filter({hasText:/CHECK-FUTURE · internal-future/})).toContainText('Internal follow-up due 2026-12-17 UTC.');
 await expect(queue.locator('summary').filter({hasText:/CHECK-LAST · last-day/})).toContainText('Original pickup due 2026-12-21 UTC.');
 await expect(queue.getByText(/CHECK-OVERDUE · overdue|CHECK-DUE · internal-due|CHECK-CHANGED · changed|CHECK-LATER · later/)).toHaveCount(0);
 const windowRows=(await queue.locator('summary').allTextContents()).filter(s=>/CHECK-(FIRST|FUTURE|LAST)/.test(s));
 expect(windowRows.map(s=>s.match(/CHECK-(FIRST|FUTURE|LAST)/)![1])).toEqual(['FIRST','FUTURE','LAST']);
 await view.selectOption('active');
 await expect(queue.getByText(/LATE · z-late/)).toHaveCount(0);
 const bin=queue.getByLabel('Last recorded bin filter');
 await expect(bin).toBeVisible({timeout:3000});
 await expect(bin.locator('option')).toHaveText(['All bins','No bin recorded','BACK/A2']);
 await bin.selectOption('BACK/A2');
 await expect(queue.getByText(/LATE · z-late/)).toBeVisible();
 await expect(queue.getByText(/PAD-0 · a0|FOREIGN|BAD-BIN/)).toHaveCount(0);
 await bin.selectOption('none');
 await expect(queue.getByText(/LATE · z-late/)).toHaveCount(0);
 await lookup('late');await expect(queue.getByText(/LATE · z-late/)).toBeVisible();
 await expect(queue.getByText('Last recorded bin: BACK/A2',{exact:true})).toBeVisible();
 await expect(bin).toBeDisabled();
 await expect(queue.getByRole('form',{name:'Review pickup LATE'})).toBeVisible();
 await page.getByRole('button',{name:'Require workspace refresh'}).click();
 await expect(queue.getByRole('status')).toContainText('Refresh pickup records');
 await expect(queue.getByRole('button',{name:'Open original custody record'})).toHaveCount(0);
 await expect(queue.getByRole('form',{name:'Review pickup LATE'})).toHaveCount(0);
 await expect(finder.getByRole('button',{name:'Find custody record'})).toBeDisabled();
 await expect(bin).toHaveCount(0);
 await expect(page.getByText('Opened records: 0')).toBeVisible();
 await queue.getByRole('button',{name:'Refresh pickup records'}).click();
 await expect(queue.getByText(/LATE · z-late/)).toBeVisible();
 await page.getByRole('button',{name:'Change exact custody version'}).click();
 await expect(queue.getByRole('status')).toContainText('The original record changed');
 await expect(queue.getByRole('form',{name:'Review pickup LATE'})).toHaveCount(0);
 await lookup('DUP');await expect(queue.getByRole('status')).toContainText('More than one loaded item');
 await expect(queue.getByRole('button',{name:'Open original custody record'})).toHaveCount(0);
 await lookup('DONE');await expect(queue.getByText(/Pickup recorded · DONE · completed/)).toBeVisible();
 await expect(queue.getByText(/Last recorded bin: ARCHIVE/)).toHaveCount(0);
 await tag.fill('PENDING');await expect(queue.getByText(/Pickup recorded · DONE/)).toHaveCount(0);
 await finder.getByRole('button',{name:'Clear pickup tag lookup'}).click();await expect(tag).toBeFocused();
 expect(writes).toEqual([]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
