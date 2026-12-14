import {test,expect,type Page} from '@playwright/test';
import {createRequire} from 'node:module';import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'), req=createRequire(resolve(web,'package.json'));
let js='',css='';
test.beforeAll(async()=>{
 const r=await(req('esbuild') as typeof import('esbuild')).build({
  stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentOperations';import P from './src/components/industry/PropertyOperations';",
  "localStorage.setItem('activeTenantId','tenant-fixture');const App=location.pathname==='/pos'?C:P;createRoot(document.getElementById('root')).render(<App tenantId='tenant-fixture' canWrite={true}/>);"].join('\n')},
  write:false,bundle:true,outfile:'daily.js',platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
  nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}
 });js=r.outputFiles.find(f=>f.path.endsWith('.js'))!.text;css=r.outputFiles.find(f=>f.path.endsWith('.css'))!.text;
});
type Row={id:string;kind:string;title:string;status:string;data:Record<string,unknown>;tenantId:string;updatedAt:string;version:number};
const row=(id:string,kind:string,title:string,status:string,data:Record<string,unknown>):Row=>({id,kind,title,status,data,tenantId:'tenant-fixture',version:1,updatedAt:'2026-12-06T08:00:00Z'});
async function start(page:Page,path:string,rows:Row[]){
 await page.route('**/*',async r=>{
  const u=new URL(r.request().url());if(u.hostname!=='desk.invalid')return r.abort();
  if(u.pathname==='/'+path)return r.fulfill({contentType:'text/html',body:'<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:12px;font:16px system-ui;background:#172026;color:white"><div id="root"></div></body></html>'});
  if(!u.pathname.endsWith('/industry-operations'))return r.abort();
  expect(r.request().headers()['x-tenant-id']).toBe('tenant-fixture');
  if(r.request().method()==='GET')return r.fulfill({json:{records:rows,capabilities:{manager:true},nextCursor:null}});
  if(r.request().method()==='POST'){const d=r.request().postDataJSON();const saved=row('new-'+rows.length,d.kind,d.title,d.status,d.data);rows.push(saved);return r.fulfill({status:201,json:saved});}
  return r.abort();
 });
 await page.goto('https://desk.invalid/'+path);await page.addStyleTag({content:css});await page.addScriptTag({content:js});
}
async function reload(page:Page){await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});}
test('POS review persists the standard mapping and reopens unresolved evidence after reload',async({page},info)=>{
 await page.setViewportSize({width:390,height:844});
 const rows=[row('stock','stock_item','Ceramic vase','on_floor',{sku:'VASE-01',askingPriceCents:10001,consignorShareBps:6000})];
 await start(page,'pos',rows);await page.getByRole('button',{name:'POS review',exact:true}).click();
 const contents=['source_id,line_id,kind,date,sku,gross,tax,currency,original_id,original_line','SYN-100,1,sale,2026-11-01,VASE-01,108.01,8.00,USD,,','SYN-200,1,refund,2026-11-02,VASE-01,21.60,1.60,USD,SYN-100,1','OTHER,1,sale,2026-11-01,UNKNOWN,10.00,0,USD,,'].join('\n');
 const file={name:'register.csv',mimeType:'text/csv',buffer:Buffer.from(contents)};
 await page.getByLabel('Normalized POS CSV (USD)').setInputFiles(file);
 await expect(page.getByRole('heading',{name:'$80.01',exact:true})).toBeVisible();
  const estimate=page.getByRole('region',{name:'Estimated consignor allocation'});
  await expect(estimate.getByText('$48.01',{exact:true})).toBeVisible();
  await expect(estimate.getByText('$32.00',{exact:true})).toBeVisible();
 await page.getByLabel('Show rows').selectOption('exceptions');await expect(page.getByText('SKU not found in this workspace.')).toBeVisible();
 await page.getByRole('button',{name:'Save manager review receipt'}).click();
 await expect(page.getByRole('button',{name:'Receipt already saved for this file'})).toBeDisabled();
 expect(rows[1].data.sourceSha256).toMatch(/^[a-f0-9]{64}$/);expect(rows[1].data.totalRows).toBe(3);expect(JSON.stringify(rows[1])).not.toContain('VASE-01');
 await page.screenshot({path:info.outputPath('pos-register-mobile.png'),fullPage:true});
 await reload(page);await page.getByRole('button',{name:'POS review',exact:true}).click();
 await expect(page.getByText(/2\/3 matched/)).toBeVisible();await expect(page.getByRole('heading',{name:'Review results'})).toHaveCount(0);
 await page.getByText(/2\/3 matched/).click();
 await expect(page.getByText('Reviewed mapping: Normalized POS CSV v1',{exact:false})).toBeVisible();
 const savedRows=page.getByRole('list',{name:'Saved POS evidence rows'});
 await expect(savedRows.getByText('Row 4 · unresolved',{exact:true})).toBeVisible();
 await expect(savedRows.getByText('SKU not found in this workspace.',{exact:true})).toBeVisible();
 await page.getByRole('combobox',{name:'Saved row filter'}).selectOption('reviewed');
 await expect(savedRows.getByText('Row 2 · reviewed',{exact:true})).toBeVisible();
 await expect(savedRows.getByText('Reviewed basis $100.01',{exact:true})).toBeVisible();
 await expect(savedRows).not.toContainText('VASE-01');
 expect(rows[1].kind).toBe('pos_evidence_review');
});
test('property handoff records a board reference and keeps linked approved direction after reload',async({page},info)=>{
 await page.setViewportSize({width:1200,height:900});
 const rows=[row('unit','unit','Alder / 4','active',{propertyName:'Alder',unitCode:'4'}),row('order','maintenance','Entry gate repair','assigned',{unitId:'unit',priority:'urgent',assignee:'Rae',dueDate:'2026-12-04'})];
 await start(page,'hoa',rows);await page.getByRole('button',{name:'Successor handoff'}).click();
 await expect(page.getByText('Agree a visit date')).toBeVisible();await page.getByRole('button',{name:'Record board direction'}).click();
 await page.getByLabel('Board reference').fill('R-27');await page.getByLabel('Decision date').fill('2026-11-30');await page.getByRole('combobox',{name:/^Outcome/}).selectOption('authorized');await page.getByLabel('Direction for the next manager').fill('Book the service visit with the approved vendor.');
 await page.getByRole('button',{name:'Save linked decision'}).click();
 await expect(page.getByText('Decision recorded and linked to the work order.')).toBeVisible();expect(rows[2].data.workOrderId).toBe('order');
 await reload(page);await page.getByRole('button',{name:'Successor handoff'}).click();await page.getByLabel('Handoff view').selectOption('decisions');
 await expect(page.getByText('authorized · R-27')).toBeVisible();await expect(page.getByText(/Book the service visit/)).toBeVisible();await page.screenshot({path:info.outputPath('property-handoff-desktop.png'),fullPage:true});
 await page.getByRole('button',{name:'Open work order: Entry gate repair'}).click();await expect(page.getByRole('heading',{name:'Maintenance due queue'})).toBeVisible();
});