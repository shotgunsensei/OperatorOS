import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px manager reviews actual documented costs and recovers exact native records',async({page})=>{
 const tenant='synthetic-tenant',origin='https://actual-group.invalid',path='/api/modules/permit-warranty/projects/job-a/estimates/estimate-a/cost-controls/actual-cost-group',sha='a'.repeat(64),reviewSha='b'.repeat(64);
 let writes=0,original:unknown;
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {ConstructionActualCostGroup} from './src/components/industry/ConstructionActualCostGroup';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<ConstructionActualCostGroup tenantId="${tenant}" projectId="job-a" estimateId="estimate-a" canWrite onSaved={()=>{}}/>);`},write:false,bundle:true,outfile:'actual-group.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 await page.route('**/*',async route=>{
  const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(r.headers()['x-tenant-id']).toBe(tenant);const headers={'cache-control':'private, no-store'};
  if(u.pathname===path)return route.fulfill({headers,json:{projectId:'job-a',estimateId:'estimate-a',estimateVersion:3,sourceSha256:sha,budgetCents:100000,actualCents:1000,exposureCents:80000,commitments:[{id:'commit-a',title:'Electrical',amountCents:80000,actualCents:1000,released:false}]}});
  if(u.pathname===path+'/review'){const b=r.postDataJSON();expect(b.lines.map((l:any)=>[l.commitmentId,l.amountCents,l.sourceReference])).toEqual([['commit-a',90025,'DOC-001'],['commit-a',2000,'DOC-002']]);return route.fulfill({headers,json:{review:{projectId:'job-a',estimateId:'estimate-a',estimateVersion:3,sourceSha256:sha,sha256:reviewSha,lines:b.lines,budgetCents:100000,priorActualCents:1000,projectedActualCents:93025,priorExposureCents:80000,projectedExposureCents:93025,projectedBudgetLeftCents:6975,impacts:[{commitmentId:'commit-a',title:'Electrical',priorActualCents:1000,projectedActualCents:93025,overCommitmentCents:13025,released:false}]}}});}
  if(u.pathname===path+'/apply'){writes++;const b=r.postDataJSON();expect(b.expectedSha256).toBe(reviewSha);expect(b.confirmedActualReferences).toBe(true);if(writes===1){original=b;return route.fulfill({status:503,headers,json:{error:'Response lost'}});}
   expect(b).toEqual(original);return route.fulfill({headers,json:{records:b.lines.map((l:any,i:number)=>({id:'actual-'+i,kind:'actual_cost',data:{...l,projectId:'job-a',estimateId:'estimate-a'}})),replayed:true}});}
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Load current actual cost ledger'}).click();
 for(let i=1;i<=2;i++){await page.getByRole('button',{name:'Add documented cost line'}).click();await page.getByLabel('Cost line '+i+' commitment').selectOption('commit-a');await page.getByLabel('Cost line '+i+' amount (USD)').fill(i===1?'900.25':'20.00');await page.getByLabel('Cost line '+i+' actual source reference').fill('DOC-00'+i);await page.getByLabel('Cost line '+i+' actual date').fill('2026-01-01');}
 await page.getByRole('button',{name:'Review exact documented costs and exposure'}).click();await expect(page.getByText('over original commitment',{exact:false})).toBeVisible();
 await page.getByLabel('I checked every actual source line').check();await page.getByRole('button',{name:'Record reviewed actual costs'}).click();
 await expect(page.getByRole('alert')).toContainText('Recover only the exact original request');
 await page.getByRole('button',{name:'Recover original reviewed cost group'}).click();await expect(page.getByRole('status')).toContainText('Confirmed 2 native actual cost records');expect(writes).toBe(2);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
