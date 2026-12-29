import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('different manager seals received quarantine handoff on phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentReturnQuarantine';",
  "localStorage.setItem('activeTenantId','shop-fixture');createRoot(document.getElementById('root')).render(<C tenantId='shop-fixture' returnId='fixture-return' canEdit={true}/>);",
 ].join('\n')},write:false,bundle:true,outfile:'return-quarantine.js',platform:'browser',format:'iife',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const js=built.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
 const css=built.outputFiles.find(f=>f.path.endsWith('.css'))?.text;
 let saved=false, unavailable=false, sameManager=true, mode:'lost'|'other'|'no-confirmation'|'not-saved'|'rejected'='lost';
 let posts=0,reads=0,failReads=0,stockVersion=2;
 const ref='00000000-0000-4000-8000-000000000003',day=new Date().toISOString().slice(0,10);
 await page.route('**/*',async route=>{
  const url=new URL(route.request().url());if(url.origin!=='https://desk.invalid')return route.abort();
  if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  if(!url.pathname.endsWith('/return-quarantine/fixture-return'))return route.abort();
  expect(route.request().headers()['x-tenant-id']).toBe('shop-fixture');
  if(route.request().method()==='POST'){
    posts++;
    if(mode==='rejected')return route.fulfill({status:409,json:{error:'The evidence reference was already used.'}});
    expect(route.request().postDataJSON()).toMatchObject({reference:ref,returnVersion:1,stockVersion:2,handoffOn:day,reviewed:true,physicalTag:'RETURN-TAG',consignorReference:'OWNER-REF'});saved=mode!=='not-saved';
    sameManager=mode!=='other';
    if(mode==='no-confirmation'||mode==='not-saved')failReads=1;
    return route.abort();
  }
  reads++;
  if(failReads>0){failReads--;return route.fulfill({status:503,json:{error:'Temporary receipt read failure'}});}
  if(unavailable)return route.fulfill({status:409,json:{error:'Return evidence changed. Review the current return before retrying.'}});
  return route.fulfill({json:{returnId:'fixture-return',returnVersion:1,stockVersion,returnedOn:day,canRecord:!saved,physicalBasis:{sku:'RETURN-TAG',consignorReference:'OWNER-REF'},
   handoff:saved?{id:'witnessed-1',reference:ref,handoffOn:day,recordedByCurrentManager:sameManager,physicalTag:'RETURN-TAG',consignorReference:'OWNER-REF'}:null}});
 });
 async function open(){
  await page.goto('https://desk.invalid/fixture');if(css)await page.addStyleTag({content:css});await page.addScriptTag({content:js});
  await page.getByText('Complete quarantine custody record',{exact:true}).click();
  await page.getByRole('button',{name:'Load quarantine custody'}).click();
 }
 await open();await page.getByLabel('Scan actual returned tag').fill('RETURN-TAG');await page.getByLabel('Verified original consignor reference').fill('OWNER-REF');await page.getByLabel('Actual handoff date (UTC)').fill(day);
 await page.getByLabel('Opaque custody evidence UUID').fill(ref);
 await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Seal verified handoff'}).click();
 await expect(page.getByRole('status')).toContainText('Physical handoff to original consignor recorded');
 await expect(page.getByText(/confirmed from the original saved receipt/)).toBeVisible();
 expect([posts,reads]).toEqual([1,2]);
 await open();await expect(page.getByRole('status')).toContainText(ref);
 unavailable=true;
 await page.getByRole('button',{name:'Load quarantine custody'}).click();
 await expect(page.getByRole('alert')).toContainText('Return evidence changed');
 await expect(page.getByText(/Physical handoff to original consignor recorded/)).toHaveCount(0);
 unavailable=false;
 await page.getByRole('button',{name:'Load quarantine custody'}).click();
 await expect(page.getByRole('status')).toContainText(ref);
 mode='other';saved=false;
 await open();await page.getByLabel('Scan actual returned tag').fill('RETURN-TAG');await page.getByLabel('Verified original consignor reference').fill('OWNER-REF');await page.getByLabel('Actual handoff date (UTC)').fill(day);
 await page.getByLabel('Opaque custody evidence UUID').fill(ref);
 await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Seal verified handoff'}).click();
 await expect(page.getByRole('alert')).toContainText('Could not confirm this handoff attempt');
 await expect(page.getByText(/confirmed from the original saved receipt/)).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Seal verified handoff'})).toHaveCount(0);
 expect(posts).toBe(2);
 for(const scenario of ['no-confirmation','not-saved'] as const){
   mode=scenario;saved=false;
   await open();
   await page.getByLabel('Scan actual returned tag').fill('RETURN-TAG');await page.getByLabel('Verified original consignor reference').fill('OWNER-REF');await page.getByLabel('Actual handoff date (UTC)').fill(day);
   await page.getByLabel('Opaque custody evidence UUID').fill(ref);
   await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Seal verified handoff'}).click();
   const check=page.getByRole('button',{name:'Check original handoff',exact:true});
   await expect(check).toBeVisible({timeout:3500});
   await expect(page.getByRole('button',{name:'Seal verified handoff'})).toHaveCount(0);
   const before=posts;
   unavailable=true;
   await check.click();
   await expect(page.getByRole('alert')).toContainText('Could not confirm this handoff attempt');
   await expect(page.getByRole('button',{name:'Seal verified handoff'})).toHaveCount(0);
   unavailable=false;
   if(scenario==='not-saved'){
     stockVersion=3;
     await check.click();
     await expect(page.getByRole('alert')).toContainText('Could not confirm this handoff attempt');
     await expect(page.getByRole('button',{name:'Seal verified handoff'})).toHaveCount(0);
     stockVersion=2;
   }
   await check.click();
   if(scenario==='no-confirmation'){
     await expect(page.getByText(/confirmed from the original saved receipt/)).toBeVisible();
     await expect(page.getByRole('button',{name:'Seal verified handoff'})).toHaveCount(0);
   }else{
     await expect(page.getByRole('status')).toContainText('No saved handoff receipt is visible for this unchanged return');
     await expect(page.getByLabel('Opaque custody evidence UUID')).toHaveValue(ref);
     await expect(page.getByLabel('Actual handoff date (UTC)')).toHaveValue(day);
     await expect(page.getByText(/Date and evidence reference restored/)).toBeVisible();
     await expect(page.getByRole('checkbox')).not.toBeChecked();
   }
   expect(posts).toBe(before);
 }
 expect(posts).toBe(4);
 mode='rejected';saved=false;
 await open();
 await page.getByLabel('Scan actual returned tag').fill('RETURN-TAG');await page.getByLabel('Verified original consignor reference').fill('OWNER-REF');await page.getByLabel('Actual handoff date (UTC)').fill(day);
 await page.getByLabel('Opaque custody evidence UUID').fill(ref);
 await page.getByRole('checkbox').check();
 const readsBeforeRejection=reads;
 await page.getByRole('button',{name:'Seal verified handoff'}).click();
 await expect(page.getByRole('alert')).toContainText('The evidence reference was already used.');
 expect(reads).toBe(readsBeforeRejection);
 const checkRejected=page.getByRole('button',{name:'Check original handoff',exact:true});
 await expect(checkRejected).toBeVisible();
 await expect(page.getByRole('button',{name:'Seal verified handoff'})).toHaveCount(0);
 stockVersion=3;
 await checkRejected.click();
 await expect(page.getByRole('alert')).toContainText('Could not confirm this handoff attempt');
 await expect(page.getByLabel('Opaque custody evidence UUID')).toHaveCount(0);
 stockVersion=2;
 await checkRejected.click();
 await expect(page.getByLabel('Opaque custody evidence UUID')).toHaveValue(ref);
 await expect(page.getByLabel('Actual handoff date (UTC)')).toHaveValue(day);
 await expect(page.getByRole('checkbox')).not.toBeChecked();
 expect([posts,reads]).toEqual([5,readsBeforeRejection+2]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('390px records exact independent quarantine placement and recovers lost reply',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:
 `import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentReturnQuarantine';
 localStorage.setItem('activeTenantId','shop-fixture');createRoot(document.getElementById('root')).render(<C tenantId='shop-fixture' returnId='fixture-return' canEdit={true}/>);`},write:false,bundle:true,outfile:'quarantine-storage.js',platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const day=new Date().toISOString().slice(0,10),ref='00000000-0000-4000-8000-000000000011',id='00000000-0000-4000-8000-000000000012';
 let saved=false,posts=0;const response=()=>({returnId:'fixture-return',returnVersion:1,stockVersion:2,returnedOn:day,canRecord:true,physicalBasis:{sku:'RETURN-TAG',consignorReference:'OWNER-REF'},handoff:null,storage:{canRecord:true,history:saved?[{id,sequence:1,destination:'BACK/Q1',previousBin:null,condition:'inspection_pending',movedOn:day,reference:ref,recordedByCurrentManager:true}]:[]}});
 await page.route('**/*',async route=>{const url=new URL(route.request().url());if(url.origin!=='https://desk.invalid')return route.abort();
  if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  if(url.pathname.endsWith('/return-quarantine/fixture-return/storage')){posts++;expect(route.request().postDataJSON()).toEqual({returnVersion:1,stockVersion:2,priorId:null,destination:'BACK/Q1',condition:'inspection_pending',movedOn:day,reference:ref,reviewed:true});saved=true;return route.abort();}
  if(url.pathname.endsWith('/return-quarantine/fixture-return'))return route.fulfill({json:response()});return route.abort();});
 await page.goto('https://desk.invalid/fixture');await page.addScriptTag({content:built.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByText('Complete quarantine custody record',{exact:true}).click();await page.getByRole('button',{name:'Load quarantine custody'}).click();
 const region=page.getByRole('region',{name:'Quarantine placement evidence'});await region.getByLabel('Named quarantine bin').fill('back/q1');
 await region.getByLabel('Physical condition').selectOption('inspection_pending');await region.getByLabel('Actual placement date (UTC)').fill(day);await region.getByLabel('Placement evidence UUID').fill(ref);
 await region.getByRole('checkbox').check();await region.getByRole('button',{name:'Record actual quarantine placement'}).click();
 await expect(region.getByRole('alert')).toContainText('Placement not confirmed');await expect(page.getByRole('button',{name:'Seal verified handoff'})).toHaveCount(0);
 await region.getByRole('button',{name:'Check original quarantine placement'}).click();
 await expect(region.getByText('Current recorded quarantine location: BACK/Q1',{exact:false})).toBeVisible();await expect(page.getByRole('button',{name:'Seal verified handoff'})).toBeVisible();
 expect(posts).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
