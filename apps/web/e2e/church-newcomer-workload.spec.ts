import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');

test('Coordinator reviews contact-free workload and recovers one acknowledged handoff on phone and desktop',async({page})=>{
 const origin='http://127.0.0.1:41896',tenant='22222222-2222-2222-2222-222222222222';
 const prior='33333333-3333-3333-3333-333333333333',next='44444444-4444-4444-4444-444444444444';
 const id='55555555-5555-5555-5555-555555555555',receiptId='66666666-6666-6666-6666-666666666666';
 const path='/api/modules/church-ops/industry-operations/newcomer-followups',due='2027-01-02',stamp='2027-01-02T00:00:00.000Z';
 const task={id,reference:'VC-HANDOFF',version:3,status:'acknowledged',due,contact:'opted-out',ownerId:prior,
  ownerName:'Old staff',ownerAvailable:false,handoffEligible:true};
 const writes:Record<string,unknown>[]=[];let receipt:Record<string,unknown>|null=null,dueReceipt:Record<string,unknown>|null=null,reads=0,dueWrites=0;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import {ChurchNewcomerWorkload} from './src/components/industry/ChurchNewcomerFollowup';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");createRoot(document.getElementById('root')).render(<ChurchNewcomerWorkload tenantId={"+JSON.stringify(tenant)+"} disabled={false} onReassigned={()=>{}}/>);"},
  bundle:true,write:false,outfile:'church-newcomer-workload-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth',setup(b){
   b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));
   b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const state={user:{id:'manager'},captureIdentity:()=>()=>true};export function useAuth(){return state};"}));
  }}]});
 await page.setViewportSize({width:390,height:844});
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url()),answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'no-store'}});
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  expect(req.headers()['x-tenant-id']).toBe(tenant);
  if(url.pathname===path+'/coordinator/workload')return answer({tasks:[task],asOf:'2027-01-03',truncated:false});
  if(url.pathname===path+'/coordinator/'+id+'/due-date'){
   if(req.method()==='POST'){
    const body=req.postDataJSON();dueWrites++;expect(body).toMatchObject({expectedVersion:6,expectedOwnerUserId:next,expectedDue:due,due:'2027-01-12',reason:'staffing-capacity',confirmed:true});
    dueReceipt={id:receiptId,intakeId:id,requestId:body.requestId,fromVersion:6,resultVersion:7,ownerId:next,previousDue:due,due:body.due,reason:body.reason,recordedAt:stamp};
    Object.assign(task,{version:7,due:body.due});return route.abort('failed');
   }
   expect(url.searchParams.get('requestId')).toBe(dueReceipt?.requestId);return answer({receipt:dueReceipt});
  }
  if(url.pathname===path+'/coordinator/'+id+'/resolve-blocker'){
   const body=req.postDataJSON();expect(body).toMatchObject({expectedVersion:5,blockerId:'blocked-item',ownerId:next,
     reason:'internal-material-ready',confirmed:true});
   Object.assign(task,{version:6,handoffEligible:true,blocker:{id:'blocked-item',state:'resolved',reason:'internal-material-unavailable',
     resolutionId:'resolution-item',resolutionReason:'internal-material-ready'}});
   return answer({receipt:{id:'resolution-item',taskId:id,requestId:body.requestId,action:'resolve',reason:body.reason,resultVersion:6,blockerId:body.blockerId}});
  }
  if(url.pathname===path+'/owner-lookup'){expect(req.postDataJSON()).toEqual({email:'new@example.test'});return answer({id:next,name:'New staff'});}
  if(url.pathname===path+'/coordinator/'+id+'/acknowledged-handoff'){
   if(req.method()==='POST'){
    const body=req.postDataJSON();writes.push(body);
    expect(body).toEqual({expectedVersion:3,expectedOwnerUserId:prior,nextOwnerUserId:next,requestId:expect.stringMatching(/^[a-f0-9-]{36}$/),reason:'owner-unavailable',confirmed:true});
    receipt={id:receiptId,intakeId:id,requestId:body.requestId,fromVersion:3,resultVersion:4,previousOwner:prior,nextOwner:next,
      previousAcknowledgedAt:stamp,due,contact:'opted-out',reason:body.reason,recordedAt:stamp};
    Object.assign(task,{version:4,status:'assigned',ownerId:next,ownerName:'New staff',ownerAvailable:true,handoffEligible:false});
    return route.abort('failed');
   }
   expect(url.searchParams.get('requestId')).toBe(receipt?.requestId);reads++;
   if(reads===1)return answer({},503);
   return answer({receipt});
  }
  return route.abort();
 });
 await page.goto(origin);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});
 await page.getByRole('button',{name:'Load current newcomer workload'}).click();
 await expect(page.getByText('1 open shown; 1 overdue; 1 with an unavailable owner.',{exact:false})).toBeVisible();
 await page.getByRole('button',{name:'Review acknowledged handoff'}).click();
 await page.getByLabel('Replacement staff account email').fill('new@example.test');
 await page.getByRole('button',{name:'Verify replacement owner'}).click();
 const transfer=page.getByRole('button',{name:'Transfer acknowledged follow-up'});
 await expect(transfer).toBeDisabled();
 await page.getByLabel('Handoff reason').selectOption('owner-unavailable');
 await page.getByRole('checkbox').check();await transfer.click();
 await expect(page.getByRole('button',{name:'Check original handoff receipt'})).toBeVisible();
 expect(writes).toHaveLength(1);
 await expect(page.getByRole('button',{name:'Transfer acknowledged follow-up'})).toHaveCount(0);
 await page.getByRole('button',{name:'Check original handoff receipt'}).click();
 await expect(page.getByRole('status')).toContainText('Replacement owner must acknowledge again');
 await expect(page.getByRole('region',{name:'Acknowledged handoff receipt'})).toContainText('Do not contact');
 await expect(page.getByRole('article',{name:'Workload VC-HANDOFF'})).toContainText('New staff');
 await expect(page.getByRole('button',{name:'Review acknowledged handoff'})).toHaveCount(0);
 expect(writes).toHaveLength(1);expect(reads).toBe(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 await page.setViewportSize({width:1280,height:900});
 await expect(page.getByRole('region',{name:'Acknowledged handoff receipt'})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
 Object.assign(task,{version:5,status:'acknowledged',rescheduleEligible:true,handoffEligible:false,blocker:{id:'blocked-item',state:'open',reason:'internal-material-unavailable',
   resolutionId:null,resolutionReason:null}});
 await page.setViewportSize({width:390,height:844});
 await page.getByRole('button',{name:'Load current newcomer workload'}).click();
 await page.getByRole('button',{name:'Review internal blocker resolution'}).click();
 const resolution=page.getByRole('form',{name:'Verify internal dependency resolution'});
 await resolution.getByRole('checkbox').check();
 await resolution.getByRole('button',{name:'Clear internal blocker'}).click();
 await expect(page.getByText(/Internal dependency cleared. Original owner continues/)).toBeVisible();
 await expect(page.getByText(/Dependency resolved: Internal material verified ready/)).toBeVisible();
 await expect(page.getByRole('article',{name:'Workload VC-HANDOFF'})).toContainText('Do not contact');
 await page.getByRole('button',{name:'Review internal due date change'}).click();
 const dueReview=page.getByRole('region',{name:'Review exact newcomer due date'});
 await dueReview.getByLabel('New internal due date').fill('2027-01-12');
 await dueReview.getByLabel('Due date change reason').selectOption('staffing-capacity');
 await dueReview.getByRole('checkbox').check();
 await dueReview.getByRole('button',{name:'Save reviewed internal due date'}).click();
 await expect(page.getByText(/Exact due date changed from 2027-01-02 to 2027-01-12/)).toBeVisible();
 await expect(page.getByRole('article',{name:'Workload VC-HANDOFF'})).toContainText('Due 2027-01-12');
 expect(dueWrites).toBe(1);
});
