import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('phone worker proposes distinct owner narrative, manager independently approves and releases, household acknowledges exact correction with read-only recovery',async({page})=>{
 const origin='http://127.0.0.1:41879',root='/api/modules/pet-service-manager/industry-operations',staff=root+'/summary-revision',ownerPath=root+'/owner-reports/summary-revision',admin=root+'/owner-reports/admin/summary-revision';
 const ids=Array.from({length:10},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const [tenant,manager,worker,owner,visitId,proposalId,decisionId,releaseId,revisionId,receiptId]=ids;
 const sourceDigest='a'.repeat(64),proposalDigest='b'.repeat(64),reportDigest='c'.repeat(64),revisionDigest='d'.repeat(64),recordedAt='2026-12-28T19:00:00.000Z';
 const original={date:'2026-12-28',petName:'Moss',summary:'Three recalls practiced.'},corrected='Two recalls practiced.',content={...original,summary:corrected};
 let stage='none',released=false,acknowledged=false,writes=0,role='worker';
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import {PetStaffSummaryRevision as Staff,PetOwnerSummaryRevision as Owner} from './src/components/industry/PetSummaryRevision';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')!).render(location.pathname==='/owner'?<Owner tenantId="+JSON.stringify(tenant)+" releaseId="+JSON.stringify(releaseId)+" reportDigest="+JSON.stringify(reportDigest)+" manager={false}/>:<><Staff tenantId="+JSON.stringify(tenant)+" visitId="+JSON.stringify(visitId)+" visitVersion={3} ready/>{location.pathname==='/manager'&&<Owner tenantId="+JSON.stringify(tenant)+" releaseId="+JSON.stringify(releaseId)+" reportDigest="+JSON.stringify(reportDigest)+" manager/>}</>);"},
  bundle:true,write:false,outfile:'pet-summary-revision-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'\"test\"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:location.pathname==='/worker'?"+JSON.stringify(worker)+":location.pathname==='/manager'?"+JSON.stringify(manager)+":"+JSON.stringify(owner)+"},loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));}}]});
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(['/worker','/manager','/owner'].includes(url.pathname))return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private, no-store'}});
  const staffView=()=>({tenantId:tenant,visitId,visitVersion:3,sourceDigest,original,state:stage,canPropose:role==='worker'&&stage==='none',canApprove:role==='manager'&&stage==='pending',canDecline:role==='manager'&&stage==='pending',proposal:stage==='none'?null:{id:proposalId,summary:corrected,digest:proposalDigest,recordedAt},decision:stage==='approved'?{id:decisionId,recordedAt}:null});
  const ownerView=()=>released?{releaseId,reportDigest,state:'released',revisionId,revisionDigest,content,receipt:acknowledged?{id:receiptId,recordedAt}:null}:
   role==='manager'&&stage==='approved'?{releaseId,reportDigest,state:'available',revisionDigest,content}:{releaseId,reportDigest,state:'none'};
  if(url.pathname===staff){if(req.method()==='GET')return answer(staffView());writes++;const p=req.postDataJSON();if(p.action==='propose'){expect(role).toBe('worker');expect(p).toEqual({visitId,visitVersion:3,action:'propose',sourceDigest,summary:corrected,confirmed:true});stage='pending';}
   else{expect(role).toBe('manager');expect(p).toEqual({visitId,visitVersion:3,action:'decide',proposalId,proposalDigest,outcome:'approved',confirmed:true});stage='approved';}return route.abort('failed');}
  if(url.pathname===admin||url.pathname===ownerPath){if(req.method()==='GET')return answer(ownerView());writes++;const p=req.postDataJSON();if(url.pathname===admin){expect(role).toBe('manager');expect(p).toEqual({releaseId,reportDigest,revisionDigest,confirmed:true,action:'release'});released=true;}
   else{expect(role).toBe('owner');expect(p).toEqual({releaseId,reportDigest,revisionDigest,revisionId,confirmed:true});acknowledged=true;}return route.abort('failed');}
  return answer({},404);
 });
 const enter=async(who:string)=>{role=who;await page.goto(origin+'/'+who);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});};
 await page.setViewportSize({width:390,height:844});await enter('worker');await page.getByText('Correct owner-visible visit summary').click();await page.getByRole('button',{name:'Open exact summary revision'}).click();
 await expect(page.getByText(original.summary)).toBeVisible();await page.getByLabel('New owner-safe summary').fill(corrected);expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain(corrected);
 await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Submit owner-safe correction proposal'}).click();await expect(page.getByRole('status')).toContainText('recorded for independent review, not shared');expect(writes).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 await page.setViewportSize({width:1280,height:900});await enter('manager');await page.getByText('Correct owner-visible visit summary').click();await page.getByRole('button',{name:'Open exact summary revision'}).click();await expect(page.getByText(corrected)).toBeVisible();
 const staffDesk=page.locator('details').filter({hasText:'Correct owner-visible visit summary'});await staffDesk.getByRole('checkbox').check();await page.getByRole('button',{name:'Approve correction wording'}).click();await expect(staffDesk.getByRole('status')).toContainText('No owner release was made');expect(writes).toBe(2);
 const managerDesk=page.getByRole('region',{name:'Approved corrected owner summary'});await managerDesk.getByRole('button',{name:'Check independently approved summary revision'}).click();await managerDesk.getByRole('checkbox').check();await managerDesk.getByRole('button',{name:'Release corrected summary'}).click();await expect(managerDesk.getByRole('status')).toContainText('Exact corrected summary released');expect(writes).toBe(3);
 await page.setViewportSize({width:390,height:844});await enter('owner');const ownerDesk=page.getByRole('region',{name:'Corrected owner summary'});await ownerDesk.getByRole('button',{name:'Check for corrected visit summary'}).click();await expect(ownerDesk).toContainText(corrected);
 await ownerDesk.getByRole('checkbox').check();await ownerDesk.getByRole('button',{name:'Acknowledge corrected summary'}).click();await expect(ownerDesk.getByRole('status')).toContainText('Exact corrected summary acknowledged');expect(writes).toBe(4);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
