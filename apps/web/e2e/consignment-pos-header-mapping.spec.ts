import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('manager edits a source-column mapping and saves only mapped sales evidence on a phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const built=await(req('esbuild') as typeof import('esbuild')).build({
  stdin:{resolveDir:web,loader:'tsx',contents:[
   "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/PosReviewDesk';",
   "const ops={canManage:true,working:false,records:[{kind:'stock_item',data:{sku:'TAG-17',consignorShareBps:6000}}],create:async(input)=>window.captured=input};createRoot(document.getElementById('root')).render(<C ops={ops} canEdit={true}/>);"
  ].join('\n')},write:false,bundle:true,outfile:'mapped-pos.js',platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
  nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 await page.route('**/*',route=>route.request().url()==='https://desk.invalid/pos'
  ?route.fulfill({contentType:'text/html',body:'<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><main id="root"></main></body></html>'})
  :route.abort());
 await page.goto('https://desk.invalid/pos');
 const css=built.outputFiles.find(f=>f.path.endsWith('.css'));if(css)await page.addStyleTag({content:css.text});
 await page.addScriptTag({content:built.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByText('Map headers from another register',{exact:true}).click();
 await page.getByLabel('Mapped register CSV').setInputFiles({name:'synthetic-items.csv',mimeType:'text/csv',
  buffer:Buffer.from('Transaction ID,SKU,UTC timestamp,Net Sales,Tax,Quantity,Event Type,Customer Name\nPIECE-17,TAG-17,2026-11-30T19:00:00-05:00,$20.03,$1.25,1,Payment,Synthetic Private Person\nPIECE-18,TAG-17,2026-11-30T19:00:00-05:00,$20.03,$1.25,2,Payment,Synthetic Second Person')});
 const map=page.getByRole('form',{name:'Confirm register column mapping'});
 await map.getByLabel('Source date format').selectOption('offset');
 await map.getByLabel('Source amount format').selectOption('usd_symbol');
 await expect(map.getByRole('option',{name:'Customer Name'})).toHaveCount(0);
 await map.getByRole('checkbox').check();
 await map.getByRole('button',{name:'Preview mapped register rows'}).click();
 const preview=page.getByRole('region',{name:'Register preview'});
 await expect(preview.getByText(/1 matched · 0 repeated/)).toBeVisible();
 await expect(preview.getByText(/Row fingerprint [a-f0-9]{16}/)).toHaveCount(2);
 await expect(preview.getByRole('listitem').filter({hasText:'Row 3 · invalid'})).toContainText('Quantity is not exactly one.');
 await expect(preview.getByText(/PIECE-17|Synthetic Private Person/)).toHaveCount(0);
 // Edits invalidate the reviewed preview until the manager reconfirms.
 await map.getByLabel('Selected line amount includes tax?').selectOption('gross');
 await expect(preview).toHaveCount(0);
 await map.getByLabel('Selected line amount includes tax?').selectOption('net');
 await map.getByRole('checkbox').check();
 await map.getByRole('button',{name:'Preview mapped register rows'}).click();
 await preview.getByRole('button',{name:'Save manager review receipt'}).click();
 const sent=await page.evaluate(()=>(window as unknown as {captured:unknown}).captured);
 expect(sent).toMatchObject({kind:'pos_evidence_review',data:{mappingVersion:'mapped-pos-sales-v1',sourceProfile:'item_detail',
   reviewed:1,invalid:1,saleBasisCents:2003,mappingSha256:expect.stringMatching(/^[a-f0-9]{64}$/),
   normalizedRowsSha256:expect.stringMatching(/^[a-f0-9]{64}$/)}});
 expect(JSON.stringify(sent)).not.toMatch(/PIECE-17|PIECE-18|TAG-17|Synthetic (Private|Second) Person|Customer Name|Quantity is not exactly one/);
});
