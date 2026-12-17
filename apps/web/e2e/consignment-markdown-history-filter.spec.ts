import {expect,test} from '@playwright/test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

test('390px shop manager finds loaded markdowns by exact tag or due status without saving a price',async({page})=>{
 const web=resolve(import.meta.dirname,'..'),origin='http://127.0.0.1:41716';
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
   import {createRoot} from 'react-dom/client';
   import Markdown from './src/components/industry/ConsignmentMarkdowns';
   const tenantId='shop-fixture', today=new Date().toISOString().slice(0,10);
   const later=new Date(Date.now()+3*86400_000).toISOString().slice(0,10);
   const item=(id,sku)=>({id,tenantId,kind:'stock_item',status:'on_floor',version:3,title:'Blue Jacket',data:{sku,askingPriceCents:2000}});
   const plan=(id,row,reference,effectiveOn=today)=>({id,tenantId,kind:'markdown_plan',status:'scheduled',version:1,title:'Scheduled markdown',
    data:{stockId:row.id,expectedVersion:3,sku:row.data.sku,stockTitle:row.title,reference,effectiveOn,oldCents:2000,newCents:1500,reason:'Seasonal pricing'}});
   const a=item('one','CS-01'),b=item('two','CS-011'),c=item('three','CS-03');
   const bad=item('four','CS-04'),changed={...item('five','CS-05'),version:4},overlap=item('six','CS-06');
   const rows=[a,b,c,bad,changed,overlap,plan('a',a,'DUE-ONE'),plan('b',b,'LATER-TWO',later),plan('c',c,'WITHDRAWN-THREE'),
    plan('bad',bad,'INVALID-CALENDAR','2024-02-31'),plan('stale',changed,'STALE-VERSION'),
    plan('overlap1',overlap,'OVERLAP-FIRST'),plan('overlap2',overlap,'OVERLAP-SECOND'),
    {id:'closed-c',tenantId,kind:'markdown_withdrawal',status:'recorded',version:1,title:'Withdrawn',data:{planId:'c'}}];
   const ops={records:rows,loading:false,working:false,refreshRequired:false,create:async()=>{await fetch('/unexpected-write',{method:'POST'});},reload(){}};
   createRoot(document.getElementById('root')!).render(<Markdown ops={ops} canEdit appliedNotice="" onAppliedNotice={()=>{}}/>);
 `},bundle:true,write:false,outfile:'markdown-history.js',loader:{'.css':'empty'},format:'iife',platform:'browser',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src')}});
 let writes=0;
 await page.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin===origin&&url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  if(req.method()!=='GET')writes++;
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});
 await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByText('Markdown history',{exact:true}).click();
 const tag=page.getByLabel('Exact markdown shop tag'),status=page.getByLabel('Markdown history status');
 await tag.fill('cs-01');await tag.press('Enter');
 await expect(page.getByText(/DUE-ONE · CS-01 ·/)).toBeVisible();
 await expect(page.getByText(/LATER-TWO · CS-011 ·/)).toHaveCount(0);
 await tag.fill('CS-0');await tag.press('Enter');
 await expect(page.getByText('No loaded markdowns match these filters.')).toBeVisible();
 await page.getByRole('button',{name:'Clear markdown history filters'}).click();
 await expect(tag).toBeFocused();
 await expect(page.getByText(/LATER-TWO · CS-011 ·/)).toBeVisible();
 await status.selectOption('due');
 await expect(page.getByText(/DUE-ONE · CS-01 ·/)).toBeVisible();
 await expect(page.getByText(/LATER-TWO · CS-011 ·|WITHDRAWN-THREE · CS-03 ·|INVALID-CALENDAR ·|STALE-VERSION ·|OVERLAP-(FIRST|SECOND) ·/)).toHaveCount(0);
 await page.getByText(/DUE-ONE · CS-01 ·/).click();
 await expect(page.getByRole('form',{name:'Apply markdown DUE-ONE'})).toBeVisible();
 expect(writes).toBe(0);
});
