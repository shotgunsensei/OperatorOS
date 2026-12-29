import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px assigned worker submits exact current repair proof across jobs, recovers without another write',async({page})=>{
 const tenant='synthetic-tenant',origin='https://correction-work.invalid',base='/api/modules/permit-warranty';
 const proof={id:'ref-one',version:1,reference:'REAL-REPAIR-1',observed:'2026-12-28',category:'correction'};
 const first={id:'correction-one',projectId:'job-a',projectTitle:'East job',inspectionId:'inspection-one',failureId:'failure-one',status:'assigned',version:2,due:'2027-01-08',instructions:'Repair bracket',findings:'Unsecured bracket',proof:[proof],proofTruncated:false,submittedEvidenceId:null,submittedByMe:false};
 const second={...first,id:'correction-two',projectId:'job-b',projectTitle:'West job',inspectionId:'inspection-two',failureId:'failure-two',findings:'Independent door correction',proof:[]};
 let submitted=false,writes=0,failedRead=false,captureWrites=0,originalCapture:unknown,captured=false;
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {ConstructionMyCorrectionWork} from './src/components/industry/ConstructionMyCorrectionWork';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<ConstructionMyCorrectionWork tenantId="${tenant}" canWrite openJob={()=>{}}/>);`},write:false,bundle:true,outfile:'correction-work.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 await page.route('**/*',async route=>{const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(r.headers()['x-tenant-id']).toBe(tenant);
  if(u.pathname===base+'/my-correction-work'){
   if(submitted&&!failedRead){failedRead=true;return route.fulfill({status:503,json:{error:'Readback unavailable'}});}
   return route.fulfill({headers:{'cache-control':'private, no-store'},json:{work:[submitted?{...first,status:'submitted',version:3,proof:[],submittedByMe:true,submittedEvidenceId:proof.id}:first,captured?{...second,status:'submitted',version:3,submittedEvidenceId:'new-proof',submittedByMe:true}:second],truncated:false,unverified:0}});
  }
  if(u.pathname===base+'/projects/job-a/inspection-corrections/correction-one'){writes++;expect(r.postDataJSON()).toEqual({action:'submit',expectedVersion:2,evidenceId:proof.id});submitted=true;return route.fulfill({status:503,json:{error:'Write response lost'}});}
  if(u.pathname===base+'/projects/job-b/inspection-corrections/correction-two/capture-and-submit'){captureWrites++;const c=r.postDataJSON();expect(c).toMatchObject({expectedVersion:2,inspectionId:'inspection-two',failureId:'failure-two',title:'Actual door repair reference',category:'correction',observed:'2026-12-28',reference:'NEW-DOOR-REF',observation:'Observed actual secure door fitting',confirmedActualReference:true});
   if(captureWrites===1){originalCapture=c;return route.fulfill({status:503,headers:{'cache-control':'private, no-store'},json:{error:'Reference response lost'}});}expect(c).toEqual(originalCapture);captured=true;return route.fulfill({headers:{'cache-control':'private, no-store'},json:{receipt:{id:'capture-receipt',...c,projectId:'job-b',correctionId:'correction-two',status:'submitted',version:3,evidenceId:'new-proof',evidenceVersion:1},replayed:true}});}
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Refresh my assigned corrections'}).click();await expect(page.getByText(/No eligible current proof reference/)).toBeVisible();
 await page.getByLabel('My dated repair reference for East job').selectOption(proof.id);await page.getByRole('button',{name:'Review this repair submission'}).click();await page.getByLabel('I recorded this actual repair reference').check();await page.getByRole('button',{name:'Submit exact repair reference'}).click();
 await expect(page.getByRole('alert')).toContainText('Readback unavailable');await page.getByRole('button',{name:'Recheck original repair submission'}).click();await expect(page.getByRole('status')).toContainText('Exact repair reference submitted for independent manager review');expect(writes).toBe(1);
 await page.getByRole('button',{name:'Record new actual repair reference: West job'}).click();const capture=page.getByRole('region',{name:'Record new actual correction reference'});
 await capture.getByLabel('Actual repair reference title').fill('Actual door repair reference');await capture.getByLabel('Actual repair observed date').fill('2026-12-28');await capture.getByLabel('New actual repair reference').fill('NEW-DOOR-REF');await capture.getByLabel('Actual repair observation').fill('Observed actual secure door fitting');
 await expect(capture.getByRole('button',{name:'Record and submit actual repair reference'})).toBeDisabled();await capture.getByLabel('I recorded this actual new repair observation').check();await capture.getByRole('button',{name:'Record and submit actual repair reference'}).click();await expect(page.getByRole('alert')).toContainText('Reference response lost');
 await capture.getByRole('button',{name:'Recover exact captured repair reference'}).click();await expect(page.getByRole('status')).toContainText('Actual new repair reference recorded and submitted');expect(captureWrites).toBe(2);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
