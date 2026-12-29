import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px manager finds actual field handoff across jobs and records exact independent return',async({page})=>{
 const tenant='synthetic-tenant',origin='https://crew-review.invalid',base='/api/modules/permit-warranty';
 const work={id:'one',projectId:'job-a',projectTitle:'East project',milestoneId:'m1',milestoneTitle:'Panel check',appointmentVersion:2,milestoneVersion:2,stage:'review',offerId:'offer-one',offerSha256:'a'.repeat(64),workOn:'2026-12-28',reference:'ACTUAL-PROOF-1',submittedAt:'2026-12-28T12:00:00.000Z',workArea:'East hall',crew:'Electrical'};
 const offer={id:'offer-one',sha256:'a'.repeat(64),status:'submitted',appointmentVersion:2,milestoneVersion:2,recordedAt:work.submittedAt,reference:work.reference,workOn:work.workOn};
 const returned={id:'return-one',sha256:'b'.repeat(64),status:'returned',appointmentVersion:2,milestoneVersion:2,recordedAt:work.submittedAt};
 const batchWork=[{...work,id:'two',milestoneId:'m2',milestoneTitle:'Roof check',offerId:'offer-two',reference:'ROOF-PROOF'},{...work,id:'three',projectId:'job-b',milestoneId:'m3',milestoneTitle:'Trim check',offerId:'offer-three',reference:'TRIM-PROOF'}];
 let isReturned=false,writes=0,batchWrites=0,recorded=false;let originalBatch:unknown;
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {ConstructionCrewReviewWork} from './src/components/industry/ConstructionCrewReviewWork';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<ConstructionCrewReviewWork tenantId="${tenant}" canWrite openJob={()=>{}}/>);`},write:false,bundle:true,outfile:'crew-review-fixture.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 await page.route('**/*',async route=>{
  const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();
  if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(r.headers()['x-tenant-id']).toBe(tenant);
  if(u.pathname===base+'/crew-completion-review-work')return route.fulfill({headers:{'cache-control':'private, no-store'},json:{work:recorded?[]:isReturned?batchWork:[work],unverified:0,truncated:false}});
  if(u.pathname===base+'/crew-completion-review-work/batch'){
   batchWrites++;const c=r.postDataJSON();expect(c.items.map((x:any)=>[x.appointmentId,x.command.offerId,x.command.decision])).toEqual([['two','offer-two','ready_for_manager_completion'],['three','offer-three','return_for_new_reference']]);
   if(batchWrites===1){originalBatch=c;recorded=true;return route.fulfill({status:503,json:{error:'Response lost'}});}
   expect(c).toEqual(originalBatch);return route.fulfill({headers:{'cache-control':'private, no-store'},json:{replayed:true,receipts:c.items.map((x:any)=>({projectId:x.projectId,appointmentId:x.appointmentId,requestId:x.command.requestId,receipt:{...returned,id:'receipt-'+x.appointmentId,status:x.command.decision==='ready_for_manager_completion'?'ready':'returned'}}))}});
  }
  if(u.pathname===base+'/projects/job-a/crew-dispatch/one/completion-handoff'){
   if(r.method()==='POST'){writes++;const c=r.postDataJSON();expect(c).toMatchObject({action:'review',expectedVersion:2,expectedMilestoneVersion:2,offerId:offer.id,offerSha256:offer.sha256,decision:'return_for_new_reference'});isReturned=true;return route.fulfill({json:{appointmentId:'one',requestId:c.requestId,receipt:returned}});}
   return route.fulfill({json:{appointmentId:'one',appointmentVersion:2,milestoneVersion:2,current:true,canOffer:false,canReview:!isReturned,canComplete:false,offer:isReturned?null:offer,review:isReturned?returned:null,history:isReturned?[offer,returned]:[offer]}});
  }
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Refresh current crew handoffs'}).click();await expect(page.getByText(/East project.*Panel check/)).toBeVisible();
 await page.getByRole('button',{name:'Open exact handoff controls'}).click();await page.getByText('Field-work completion handoff',{exact:true}).click();
 await page.getByRole('button',{name:'Load this handoff'}).click();await page.getByLabel('Internal disposition').selectOption('return_for_new_reference');await page.getByLabel('I independently reviewed this exact reference.').check();await page.getByRole('button',{name:'Record internal review'}).click();
 await expect(page.getByRole('status')).toContainText('Returned to the assigned worker');await page.getByRole('button',{name:'Refresh current crew handoffs'}).click();await expect(page.getByText('East project / Roof check',{exact:true})).toBeVisible();await page.getByLabel('Independent decision for Roof check').selectOption('ready_for_manager_completion');await page.getByLabel('Independent decision for Trim check').selectOption('return_for_new_reference');
 await page.getByLabel('I independently reviewed every selected exact reference').check();await page.getByRole('button',{name:'Review selected independent decisions'}).click();await page.getByRole('button',{name:'Record or recover this exact batch'}).click();await expect(page.getByRole('alert')).toContainText('Retry only the original batch');await page.getByRole('button',{name:'Record or recover this exact batch'}).click();await expect(page.getByRole('status')).toContainText('Confirmed 2 native independent review receipts');expect(batchWrites).toBe(2);
 await page.getByRole('button',{name:'Refresh current crew handoffs'}).click();await expect(page.getByText('No current independent handoffs match this stage.')).toBeVisible();expect(writes).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
