import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px manager reviews actual subcontractor completion from cross-job desk and reads exact outcome',async({page})=>{
 const tenant='synthetic-tenant',origin='https://scope-review.invalid',desk='/api/modules/permit-warranty/subcontractor-completion-reviews';
 const completion='/api/modules/permit-warranty/projects/job-a/subcontractor-work-orders/order-a/work-completion',sha='a'.repeat(64),basis={orderId:'order-a',orderVersion:2,editionSha256:sha,assigneeId:'worker-a',startsAt:'2026-01-01T09:00:00Z',endsAt:'2026-01-01T13:00:00Z'};
 const row={projectId:'job-a',projectTitle:'East job',id:'order-a',title:'Anchors',version:2,editionSha256:sha,due:'2026-01-01',assigneeName:'Worker',trade:'Roofing',workArea:'East roof',workOn:'2026-01-01',reportedAt:'2026-01-01T11:00:00Z',receiptId:'report-a'};
 const history:any[]=[{id:'report-a',recordedAt:row.reportedAt,action:'report',basis,basisSha256:sha,previousReceiptId:null,requestId:'report-request',workOn:row.workOn,reference:'ANCHOR-1',summary:'Actual anchors installed.'}];let writes=0,sourceCurrent=true;
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {ConstructionSubcontractorReviewDesk} from './src/components/industry/ConstructionSubcontractorReviewDesk';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<ConstructionSubcontractorReviewDesk tenantId="${tenant}" canWrite openJob={()=>{}}/>);`},write:false,bundle:true,outfile:'subcontractor-desk.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 await page.route('**/*',async route=>{
  const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(r.headers()['x-tenant-id']).toBe(tenant);const headers={'cache-control':'private, no-store'};
  if(u.pathname===desk)return route.fulfill({headers,json:{work:writes?[]:[row],truncated:false,withheld:0}});
  if(u.pathname===completion&&r.method()==='GET')return route.fulfill({headers,json:{orderId:row.id,basis,basisSha256:sha,history,canReport:false,canReview:writes===0,current:sourceCurrent}});
  if(u.pathname===completion&&r.method()==='POST'){writes++;const c=r.postDataJSON();expect(c).toMatchObject({action:'verify',expectedBasisSha256:sha,previousReceiptId:'report-a',note:'Checked actual anchor reference.'});history.push({...c,id:'review-a',basis,basisSha256:sha,recordedAt:'2026-01-01T12:00:00Z'});return route.fulfill({status:503,headers,json:{error:'Response lost'}});}
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Refresh submitted subcontractor completions'}).click();await page.getByRole('button',{name:'Review submitted scope: Anchors'}).click();await page.getByText('Assigned scope completion and independent review',{exact:true}).click();
 await page.getByRole('button',{name:'Load exact scope completion'}).click();await expect(page.getByText('Actual anchors installed.',{exact:false})).toBeVisible();
 await page.getByLabel('Independent review observation').fill('Checked actual anchor reference.');await page.getByLabel('I independently checked').check();await page.getByRole('button',{name:'Verify internal completed scope'}).click();await expect(page.getByText('Exact scope completion receipt verified.',{exact:false})).toBeVisible();
 const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Download current private scope review record'}).click()]);
 expect(download.suggestedFilename()).toBe('private-scope-completion-review.html');
 const html=await (await import('node:fs/promises')).readFile((await download.path())!,'utf8');
 expect(html).toContain('Actual anchors installed.');expect(html).toContain('Checked actual anchor reference.');expect(html).toContain('Independently verified internal scope');expect(html).not.toContain('worker-a');
 sourceCurrent=false;await page.getByRole('button',{name:'Download current private scope review record'}).click();await expect(page.getByRole('alert')).toContainText('exact independent scope review changed');
 await expect(page.getByRole('button',{name:'Download current private scope review record'})).toHaveCount(0);
 expect(writes).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.getByRole('button',{name:'Refresh submitted subcontractor completions'}).click();await expect(page.getByRole('status')).toContainText('0 current submissions');expect(writes).toBe(1);
});
