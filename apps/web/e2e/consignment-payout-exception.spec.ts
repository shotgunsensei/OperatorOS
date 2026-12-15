import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('another manager confirms a blocked payout worksheet and the first manager cannot self-confirm on a phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentPayoutException';",
  "localStorage.setItem('activeTenantId','shop-fixture');createRoot(document.getElementById('root')).render(<C tenantId='shop-fixture' statements={[{id:'close-fixture',version:1,data:{month:'2026-11',consignorTitle:'Synthetic consignor'}}]}/>);",
 ].join('\n')},write:false,bundle:true,outfile:'payout-exception.js',platform:'browser',format:'iife',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 const js=built.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
 const css=built.outputFiles.find(f=>f.path.endsWith('.css'))?.text;
 let first=true,prepared=false,confirmed=false;
 const fingerprint='c'.repeat(64),witness={month:'2026-11',fingerprint,reasons:['above_worksheet_limit','corrections_present'],
   incomplete:false,retainedUnpaidCandidates:25,correctionSources:1,recordedBatchWitnesses:0};
 await page.route('**/*',async route=>{
  const u=new URL(route.request().url());if(u.origin!=='https://desk.invalid')return route.abort();
  if(u.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:'<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div></body></html>'});
  if(!u.pathname.endsWith('/payout-exceptions/close-fixture'))return route.abort();
  expect(route.request().headers()['x-tenant-id']).toBe('shop-fixture');
  const packet=()=>prepared?{id:'sealed-fixture',preparedOn:'2026-12-13',isCurrent:true,canConfirm:!first&&!confirmed,
    confirmation:confirmed?{confirmedOn:'2026-12-13'}:null}:null;
  if(route.request().method()==='GET')return route.fulfill({json:{witness,packet:packet()}});
  const data=route.request().postDataJSON();expect(data).toMatchObject({statementVersion:1,fingerprint,reviewed:true});
  if(first){expect(data).toMatchObject({action:'prepare',packetId:null});prepared=true;}
  else{expect(data).toMatchObject({action:'confirm',packetId:'sealed-fixture'});confirmed=true;}
  return route.fulfill({status:201,json:packet()});
 });
 async function open(){
  await page.goto('https://desk.invalid/fixture');
  if(css)await page.addStyleTag({content:css});
  await page.addScriptTag({content:js});
  await page.getByText('Review a blocked payout worksheet',{exact:true}).click();
  await page.getByLabel('Closed statement for exception').selectOption('close-fixture');
  await page.getByRole('button',{name:'Check exact worksheet blockers'}).click();
 }
 await open();
 const packet=page.getByRole('region',{name:'Worksheet exception packet'});
 await expect(packet.getByText(/More than 24 original sold records/)).toBeVisible();
 await expect(packet.getByText(/Recorded corrections require finance/)).toBeVisible();
 await packet.getByRole('checkbox').check();
 await packet.getByRole('button',{name:'Seal internal exception packet'}).click();
 await expect(packet.getByText(/Waiting for a different manager/)).toBeVisible();
 await expect(packet.getByRole('button',{name:'Independently confirm blockers'})).toHaveCount(0);
 first=false;
 await open();
 await packet.getByRole('checkbox').check();
 await packet.getByRole('button',{name:'Independently confirm blockers'}).click();
 await expect(packet.getByText(/finance follow-up remains required/)).toBeVisible();
 await expect(packet.getByRole('button',{name:/pay now|record payout|send funds/i})).toHaveCount(0);
});
