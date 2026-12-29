import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px manager resolves actual independently accepted callbacks across jobs and recovers exact original batch',async({page})=>{
 const tenant='synthetic-tenant',origin='https://warranty-resolution.invalid',base='/api/modules/permit-warranty/warranty-resolution-work';
 const rows=[{projectId:'job-a',projectTitle:'East job',claimId:'claim-a',claimTitle:'Roof callback A',claimVersion:1,due:'2026-12-28',visitId:'visit-a',visitVersion:4,proofReference:'PROOF-A',ackReference:'ACK-A',ackDate:'2026-12-28',acceptedAt:'2026-12-28T12:00:00Z',proofSha256:'a'.repeat(64)},{projectId:'job-b',projectTitle:'West job',claimId:'claim-b',claimTitle:'Roof callback B',claimVersion:2,due:'2026-12-29',visitId:'visit-b',visitVersion:4,proofReference:'PROOF-B',ackReference:'ACK-B',ackDate:'2026-12-28',acceptedAt:'2026-12-28T13:00:00Z',proofSha256:'b'.repeat(64)}];
 let writes=0,original:unknown;const sha='c'.repeat(64);
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {ConstructionWarrantyResolutionWork} from './src/components/industry/ConstructionWarrantyResolutionWork';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<ConstructionWarrantyResolutionWork tenantId="${tenant}" canWrite openJob={()=>{}}/>);`},write:false,bundle:true,outfile:'warranty-resolution.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 await page.route('**/*',async route=>{const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(r.headers()['x-tenant-id']).toBe(tenant);
  if(u.pathname===base)return route.fulfill({headers:{'cache-control':'private, no-store'},json:{work:rows,truncated:false,unverified:0}});
  if(u.pathname===base+'/review'){const c=r.postDataJSON();expect(c.items.map((x:any)=>[x.claimId,x.visitId,x.expectedClaimVersion])).toEqual([['claim-a','visit-a',1],['claim-b','visit-b',2]]);return route.fulfill({headers:{'cache-control':'private, no-store'},json:{sha256:sha,facts:rows}});}
  if(u.pathname===base+'/apply'){writes++;const c=r.postDataJSON();expect(c.expectedSha256).toBe(sha);
   if(writes===1){original=c;return route.fulfill({status:503,headers:{'cache-control':'private, no-store'},json:{error:'Response lost'}});}
   expect(c).toEqual(original);return route.fulfill({headers:{'cache-control':'private, no-store'},json:{receipt:{id:'batch-receipt',requestId:c.input.requestId,expectedSha256:sha,items:c.input.items.map((x:any)=>({id:'receipt-'+x.claimId,projectId:x.projectId,claimId:x.claimId,visitId:x.visitId,requestId:x.requestId,claimVersion:x.expectedClaimVersion+1}))},replayed:true}});
  }return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Load open callbacks with accepted repair'}).click();await page.getByLabel('East job / Roof callback A').check();await page.getByLabel('West job / Roof callback B').check();
 await page.getByRole('button',{name:'Review exact accepted service sources'}).click();await page.getByLabel('I reviewed every latest independently accepted service').check();await page.getByRole('button',{name:'Record or recover exact callback resolutions'}).click();await expect(page.getByRole('alert')).toContainText('Recover only the original batch');
 await page.getByRole('button',{name:'Record or recover exact callback resolutions'}).click();await expect(page.getByRole('status')).toContainText('Confirmed 2 native callbacks resolved');expect(writes).toBe(2);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
