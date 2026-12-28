import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px manager records distinct cross-job triage decisions and recovers original batch',async({page})=>{
 const tenant='synthetic-tenant',origin='https://callback-work.invalid',base='/api/modules/permit-warranty/callback-triage-work';
 const work=[{projectId:'job-a',projectTitle:'East project',claimId:'one',claimTitle:'Roof report',reported:'2026-12-28',due:'2027-01-08',claimVersion:1,state:'untriaged',previousId:null,canTake:true,canComplete:false,canReturn:false},{projectId:'job-b',projectTitle:'West project',claimId:'two',claimTitle:'Door report',reported:'2026-12-28',due:'2027-01-09',claimVersion:2,state:'in_review',previousId:'prior',canTake:false,canComplete:true,canReturn:false}];
 let writes=0,recorded=false,original:unknown;
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {ConstructionCallbackDaily} from './src/components/industry/ConstructionCallbackDaily';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<ConstructionCallbackDaily tenantId="${tenant}" canWrite openJob={()=>{}}/>);`},write:false,bundle:true,outfile:'callback-daily.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 await page.route('**/*',async route=>{const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();
  if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(r.headers()['x-tenant-id']).toBe(tenant);
  if(u.pathname===base)return route.fulfill({headers:{'cache-control':'private, no-store'},json:{work:recorded?[]:work,unverified:0,truncated:false}});
  if(u.pathname===base+'/batch'){
   writes++;const c=r.postDataJSON();expect(c.items.map((x:any)=>[x.claimId,x.command.action,x.command.expectedClaimVersion])).toEqual([['one','take',1],['two','complete',2]]);
   if(writes===1){recorded=true;original=c;return route.fulfill({status:503,headers:{'cache-control':'private, no-store'},json:{error:'Lost response'}});}
   expect(c).toEqual(original);return route.fulfill({headers:{'cache-control':'private, no-store'},json:{receipts:c.items.map((x:any)=>({projectId:x.projectId,claimId:x.claimId,requestId:x.command.requestId,receipt:{id:'receipt-'+x.claimId,...x.command,claimVersion:x.command.expectedClaimVersion,recordedByMe:true}})),replayed:true}});
  }return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Refresh current reported callback work'}).click();await page.getByLabel('Batch action for Roof report').selectOption('take');await page.getByLabel('Reason or finding for Roof report').fill('Review reported roofing symptom.');await page.getByLabel('Priority for Roof report').selectOption('urgent');
 await page.getByLabel('Batch action for Door report').selectOption('complete');await page.getByLabel('Reason or finding for Door report').fill('Documented interior inspection needed.');
 await page.getByLabel('I reviewed each selected callback').check();await page.getByRole('button',{name:'Review selected callback actions'}).click();await page.getByRole('button',{name:'Record or recover exact callback batch'}).click();await expect(page.getByRole('alert')).toContainText('retry only the original batch');await page.getByRole('button',{name:'Record or recover exact callback batch'}).click();await expect(page.getByRole('status')).toContainText('Confirmed 2 internal callback triage receipts');expect(writes).toBe(2);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
