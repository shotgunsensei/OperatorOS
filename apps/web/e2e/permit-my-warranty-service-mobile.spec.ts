import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px technician performs native arrival and repair proof without searching individual callbacks',async({page})=>{
 const tenant='lab-org',origin='https://service-day.invalid',queue='/api/modules/permit-warranty/my-warranty-service',path='/api/modules/permit-warranty/projects/job-a/warranty/claim-a/service-dispatch';
 const startsAt='2026-01-01T09:00:00.000Z',endsAt='2026-01-01T11:00:00.000Z';
 let row={id:'visit-a',version:1,status:'assigned',canAcknowledgeDispatch:true,canArrive:true,canHandBack:true,canSubmit:false,canAccept:false,canReopen:false,data:{projectId:'job-a',claimId:'claim-a',assigneeId:'worker-a',startsAt,endsAt,workNote:'Inspect actual bracket.'}};
 let writes=0,failProofRead=false;const summary='Observed defect: Loose bracket'+ '\nWork performed: Repaired actual bracket.'+'\nRetest / observed result: Stable during observed test';
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {ConstructionMyWarrantyService} from './src/components/industry/ConstructionMyWarrantyService';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<ConstructionMyWarrantyService tenantId="${tenant}" canWrite openJob={()=>{}}/>);`},write:false,bundle:true,outfile:'my-warranty.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 await page.route('**/*',async route=>{
  const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(r.headers()['x-tenant-id']).toBe(tenant);const headers={'cache-control':'private, no-store'};
  if(u.pathname===queue)return route.fulfill({headers,json:{work:[{projectId:'job-a',projectTitle:'East job',claimId:'claim-a',claimTitle:'Door callback',claimVersion:1,claimStatus:'reported',visitId:row.id,visitVersion:row.version,status:row.status,startsAt,endsAt,workNote:row.data.workNote,canAcknowledgeDispatch:row.canAcknowledgeDispatch,canArrive:row.canArrive,canHandBack:row.canHandBack,canSubmit:row.canSubmit,canReportMissedWindow:false}],truncated:false,unverified:0}});
  if(u.pathname===path){if(failProofRead){failProofRead=false;return route.fulfill({status:503,headers,json:{error:'Read temporarily unavailable'}});}return route.fulfill({headers,json:{visits:[row,{...row,id:'different-visit',data:{...row.data,workNote:'Other visit not shown'}}]}});}
  if(u.pathname===path+'/'+row.id&&r.method()==='PATCH'){
   writes++;const c=r.postDataJSON();
   if(writes===1){expect(c).toEqual({action:'acknowledge_dispatch',expectedVersion:1});row={...row,version:2,canAcknowledgeDispatch:false,data:{...row.data,dispatchAcknowledgedBy:'worker-a',dispatchAcknowledgedFromVersion:1,dispatchAcknowledgedAt:'2026-01-01T08:45:00.000Z'} as typeof row.data};return route.fulfill({status:503,headers,json:{error:'Response lost'}});}
   if(writes===2){expect(c).toEqual({action:'arrive',expectedVersion:2});row={...row,version:3,status:'arrived',canArrive:false,canSubmit:true,data:{...row.data,arrivedBy:'worker-a',arrivedAt:'2026-01-01T09:05:00.000Z'} as typeof row.data};}
   else{expect(c).toMatchObject({action:'submit_proof',expectedVersion:3,repairSummary:summary,proofReference:'PROOF-101'});row={...row,version:4,status:'proof_submitted',canHandBack:false,canSubmit:false,data:{...row.data,repairSummary:c.repairSummary,proofReference:c.proofReference,proofSubmittedBy:"worker-a",proofSubmittedAt:"2026-01-01T10:05:00.000Z"} as typeof row.data};failProofRead=true;return route.fulfill({status:503,headers,json:{error:'Response lost'}});}
   return route.fulfill({headers,json:{visit:row}});
  }
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Refresh my assigned warranty visits'}).click();
 await page.getByRole('button',{name:'Work exact visit: Door callback'}).click();await expect(page.getByText('Other visit not shown')).toHaveCount(0);
 await page.getByRole('button',{name:'Acknowledge my dispatch instructions'}).click();await expect(page.getByRole('status').filter({hasText:'Verified your original dispatch acknowledgment'})).toBeVisible();await expect(page.getByText('Technician acknowledged dispatch')).toBeVisible();
 await page.getByRole('button',{name:'Record my arrival now'}).click();
 await page.getByRole('button',{name:'Use guided repair report'}).click();await page.getByLabel('Observed defect').fill('Loose bracket');await page.getByLabel('Work actually performed').fill('Repaired actual bracket.');await page.getByLabel('Actual retest or reason unavailable').fill('Stable during observed test');await page.getByRole('button',{name:'Build editable repair summary'}).click();await expect(page.getByLabel('Repair work completed')).toHaveValue(summary);await page.getByLabel('Repair proof reference').fill('PROOF-101');await page.getByRole('button',{name:'Submit repair proof'}).click();
 await expect(page.getByRole('region',{name:'Original repair proof awaiting confirmation'})).toContainText('PROOF-101');await expect(page.getByRole('button',{name:'Submit repair proof'})).toHaveCount(0);expect(writes).toBe(3);await page.getByRole('button',{name:'Check original repair proof'}).click();await expect(page.getByRole('status').filter({hasText:'Verified your original repair proof was saved'})).toBeVisible();await expect(page.getByText('Repair proof submitted',{exact:true})).toBeVisible();expect(writes).toBe(3);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.getByRole('button',{name:'Close exact visit'}).click();await page.getByRole('button',{name:'Refresh my assigned warranty visits'}).click();await expect(page.getByText('Awaiting independent review.',{exact:false})).toBeVisible();
});
