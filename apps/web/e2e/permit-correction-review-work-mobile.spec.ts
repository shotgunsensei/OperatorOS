import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
test('390px independent manager verifies native correction with actual passing result and read-only recovery',async({page})=>{
 const tenant='synthetic-tenant',actor='manager-one',origin='https://correction-review.invalid',base='/api/modules/permit-warranty';
 const work={id:'correction-one',projectId:'job-a',projectTitle:'East job',inspectionId:'inspection-one',failureId:'failure-one',version:2,due:'2027-01-08',instructions:'Repair bracket',findings:'Unsecured bracket',proof:{id:'proof-one',version:1,reference:'REAL-PROOF',observed:'2026-12-28'},privateProof:false,passes:[{id:'pass-one',version:1,reference:'AUTHORITY-REF',occurred:'2026-12-29'}],passesTruncated:false};
 const privateWork={...work,id:'correction-two',projectId:'job-b',projectTitle:'West job',privateProof:true,passes:[]};
 let verified=false,writes=0,failedRead=false;
 const built=await(req('esbuild') as typeof import('esbuild')).build({stdin:{resolveDir:web,loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {ConstructionCorrectionReviewWork} from './src/components/industry/ConstructionCorrectionReviewWork';localStorage.setItem('activeTenantId','${tenant}');createRoot(document.getElementById('root')!).render(<ConstructionCorrectionReviewWork tenantId="${tenant}" canWrite openJob={()=>{}}/>);`},write:false,bundle:true,outfile:'correction-review.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))},plugins:[{name:'synthetic-auth-context',setup(b){
  b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:'const user={id:"'+actor+'"};const auth={user,captureIdentity:()=>()=>true};export function useAuth(){return auth};'}));
 }}]});
 await page.route('**/*',async route=>{const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'});
  expect(r.headers()['x-tenant-id']).toBe(tenant);
  if(u.pathname===base+'/correction-review-work')return route.fulfill({headers:{'cache-control':'private, no-store'},json:{work:verified?[privateWork]:[work,privateWork],unverified:0,truncated:false}});
  if(u.pathname===base+'/projects/job-a/inspection-corrections/correction-one'){writes++;expect(r.postDataJSON()).toEqual({action:'verify',expectedVersion:2,reinspectionId:'pass-one'});verified=true;return route.fulfill({status:503,json:{error:'Write response lost'}});}
  if(u.pathname===base+'/projects/job-a/inspection-corrections'){
   if(!failedRead){failedRead=true;return route.fulfill({status:503,json:{error:'Readback unavailable'}});}
   return route.fulfill({headers:{'cache-control':'private, no-store'},json:{records:[{id:work.id,status:'verified',version:3,data:{projectId:work.projectId,failureId:work.failureId,evidenceId:work.proof.id,reinspectionId:'pass-one',verifiedBy:actor}}]}});
  }
  return route.abort();
 });
 await page.setViewportSize({width:390,height:844});await page.goto(origin);await page.addScriptTag({content:built.outputFiles[0].text});
 await page.getByRole('button',{name:'Refresh submitted correction reviews'}).click();await expect(page.getByText('Private file attached. Review this proof in the native job.')).toBeVisible();
 await page.getByRole('button',{name:'Review exact submitted repair'}).click();await page.getByLabel('Independent disposition').selectOption('verify');await page.getByLabel('Actual later passing reinspection').selectOption('pass-one');await page.getByLabel('I independently reviewed this exact submitted repair').check();
 await page.getByRole('button',{name:'Record independent correction decision'}).click();await expect(page.getByRole('alert')).toContainText('Readback unavailable');await page.getByRole('button',{name:'Recheck original correction verification'}).click();await expect(page.getByRole('status')).toContainText('Exact native correction verified');expect(writes).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
