import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
for(const example of [{count:4224,sealedDelta:'$0.04',expectedDelta:'-$0.02',note:'The independent recount still differs from expected cash.'},{count:4226,sealedDelta:'$0.06',expectedDelta:'$0.00',note:'The independent recount reached expected cash. The original variance remains on record.'}]){
test('independent manager records exact recount and retains original variance on phone '+example.count,async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentDrawerRecount';",
  "localStorage.setItem('activeTenantId','shop-fixture');createRoot(document.getElementById('root')).render(<C tenantId='shop-fixture' closeId='fixture-close' closeVersion={1} canEdit={true}/>);",
 ].join('\n')},write:false,bundle:true,outfile:'drawer-recount.js',platform:'browser',format:'iife',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const js=built.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
 const css=built.outputFiles.find(f=>f.path.endsWith('.css'))?.text;
 let saved=false,posts=0,unverified=false,wrongClose=false;
 const recover=example.count===4226;
 const ref='00000000-0000-4000-8000-000000000003';
 await page.route('**/*',async route=>{
  const url=new URL(route.request().url());if(url.origin!=='https://desk.invalid')return route.abort();
  if(url.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  if(!url.pathname.endsWith('/drawer-recounts/fixture-close'))return route.abort();
  expect(route.request().headers()['x-tenant-id']).toBe('shop-fixture');
  if(unverified)return route.fulfill({status:404,json:{error:'This recount could not be verified.'}});
  if(route.request().method()==='POST'){
   expect(route.request().postDataJSON()).toMatchObject({reference:ref,receiptDigest:'a'.repeat(64),reviewId:'00000000-0000-4000-8000-000000000005',
      closeVersion:1,recountedCents:example.count,reviewed:true});saved=true;posts++;
  }
  const wrong=wrongClose||(recover&&route.request().method()==='POST');
  return route.fulfill({json:{closeId:wrong?'different-drawer':'fixture-close',closeVersion:1,reviewId:'00000000-0000-4000-8000-000000000005',receiptDigest:'a'.repeat(64),expectedCents:4226,sealedCents:4220,
   canRecord:!saved,receipt:saved?{id:'00000000-0000-4000-8000-000000000007',reference:ref,comparison:'differs_from_sealed_count',recountedCents:example.count,
    differenceFromSealedCount:example.count-4220,differenceFromExpected:example.count-4226,recordedOn:'2026-12-10'}:null}});
 });
 async function open(){
  await page.goto('https://desk.invalid/fixture');if(css)await page.addStyleTag({content:css});await page.addScriptTag({content:js});
  await page.getByText('Independent physical drawer recount',{exact:true}).click();
  await page.getByRole('button',{name:'Load independent recount'}).click();
 }
 wrongClose=true;
 await open();
 await expect(page.getByRole('alert')).toContainText('does not match this sealed drawer');
 await expect(page.getByLabel('Physical recount in USD')).toHaveCount(0);
 wrongClose=false;
 await page.getByRole('button',{name:'Load independent recount'}).click();
 const count=page.getByLabel('Physical recount in USD');
 if(recover)await count.fill((example.count/100).toFixed(2));
 else{
  await page.getByText('Count bills and coins',{exact:true}).click();
  await page.getByLabel('$20 bills',{exact:true}).fill('2');
  await page.getByLabel('$1 bills',{exact:true}).fill('2');
  await page.getByLabel('10¢ coins',{exact:true}).fill('2');
  await page.getByLabel('1¢ coins',{exact:true}).fill('4');
  await page.getByRole('button',{name:'Use physically counted total'}).click();
  await expect(count).toHaveValue('42.24');
  expect(posts).toBe(0);
  await expect(page.getByRole('checkbox')).not.toBeChecked();
 }
 await expect(page.getByLabel('Independent recount receipt')).toHaveCount(0);
 await page.getByLabel('Opaque evidence UUID').fill(ref);
 await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Seal independent recount'}).click();
 if(recover){
  await expect(page.getByRole('alert')).toContainText('Check the original recount');
  await expect(page.getByLabel('Independent recount receipt')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Seal independent recount'})).toHaveCount(0);
  expect(posts).toBe(1);
  await page.getByRole('button',{name:'Check original recount'}).click();
 }
 await expect(page.getByRole('status')).toContainText('Differs from sealed physical count');
 await expect(page.getByLabel('Independent recount receipt')).toContainText(example.note);
 await expect(page.getByLabel('Independent recount receipt')).toContainText('No adjustment or payment was recorded.');
 await expect(page.getByLabel('Independent recount receipt')).toContainText('Compared with sealed count: '+example.sealedDelta);
 await expect(page.getByLabel('Independent recount receipt')).toContainText('Compared with expected drawer: '+example.expectedDelta);
 await open();await expect(page.getByLabel('Independent recount receipt')).toContainText(ref);
 unverified=true;
 await page.getByRole('button',{name:'Load independent recount'}).click();
 await expect(page.getByRole('alert')).toContainText('This recount could not be verified');
 await expect(page.getByLabel('Independent recount receipt')).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Seal independent recount'})).toHaveCount(0);
 unverified=false;
 await page.getByRole('button',{name:'Load independent recount'}).click();
 await expect(page.getByLabel('Independent recount receipt')).toContainText(ref);
 expect(posts).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
}
