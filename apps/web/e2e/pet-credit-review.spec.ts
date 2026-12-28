import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
import {creditHeader,parsePetCreditReview,type CreditReview,type CreditReviewReceipt} from '../../../packages/sdk/src/pet-credit-review.js';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('opening credit review shows native discrepancy, dependencies, and recovers a single recorded review at 390px',async({page})=>{
 const origin='http://127.0.0.1:41879',endpoint='/api/modules/pet-service-manager/industry-operations/native-import/credits';
 const ids=Array.from({length:9},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const [tenant,manager,importId,house,pet,pack,receiptId]=ids,asOf=new Date().toISOString().slice(0,10);
 const csv=creditHeader+'\n'+['C1','H1','P1',pack,'training',asOf,asOf,3].join(',');
 const source=parsePetCreditReview(csv);
 const preview:CreditReview={tenantId:tenant,namespace:'legacy',importRequestId:importId,asOf,sourceDigest:'a'.repeat(64),previewDigest:'b'.repeat(64),
  sourceTotal:3,nativeTotal:5,verifiedRows:1,repeated:0,rows:source.rows.map(r=>({...r,householdId:house,petId:pet,packageVersion:1,nativeUnits:5,delta:-2,state:'discrepancy',reason:'Review difference.'})),
  reversal:[{ref:'P1',nativeId:pet,kind:'pet',created:true,originalVersion:1,currentVersion:1,state:'review_dependencies',dependencies:[{id:pack,kind:'industry_v1:visit_package',status:'issued',version:1}]}]};
 let saved:CreditReviewReceipt|null=null,writes=0,reads=0;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import Desk from './src/components/industry/PetCreditReviewDesk';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(<Desk tenantId={"+JSON.stringify(tenant)+"} canManage ready/>);"},
  bundle:true,write:false,outfile:'pet-credit-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'\"test\"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-identity',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:"+JSON.stringify(manager)+"},loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));}}]});
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/manager')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private, no-store'}});
  if(url.pathname===endpoint+'/preview'){expect(req.postDataJSON()).toEqual({importRequestId:importId,asOf,csv,expectedCredits:3});return answer(preview);}
  if(url.pathname===endpoint+'/record'){writes++;const cmd=req.postDataJSON();expect(cmd).toEqual({importRequestId:importId,asOf,csv,expectedCredits:3,requestId:cmd.requestId,sourceDigest:preview.sourceDigest,previewDigest:preview.previewDigest,confirmed:true});saved={...preview,receiptId,requestId:cmd.requestId,recordedAt:new Date().toISOString()};return route.abort('failed');}
  if(url.pathname===endpoint+'/receipt'){reads++;return saved&&url.searchParams.get('requestId')===saved.requestId?answer({tenantId:tenant,receipt:saved}):answer({},404);}return answer({},404);
 });
 await page.setViewportSize({width:1280,height:900});await page.goto(origin+'/manager');await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});await page.locator('summary').filter({hasText:'Opening-credit reconciliation and import reversal readiness'}).click();
 await page.getByLabel('Prior import command ID').fill(importId);await page.getByLabel('Opening credit CSV').fill(csv);await page.getByLabel('Independent source credit total').fill('3');await page.getByRole('button',{name:'Compare exact native balances and dependencies'}).click();
 const result=page.getByRole('region',{name:'Credit comparison and correction readiness'});await expect(result).toContainText('difference -2');await expect(result).toContainText('review dependencies');await expect(result).toContainText(pack);
 await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Record immutable migration review'}).click();await expect(page.getByRole('status')).toContainText('no native credits, records or grants changed');expect(writes).toBe(1);expect(reads).toBe(1);
 await page.getByRole('button',{name:'Reopen migration review receipt'}).click();await expect(page.getByRole('status')).toContainText('Historical review reopened');expect(writes).toBe(1);expect(reads).toBe(2);await expect(result).toContainText('difference -2');
});
