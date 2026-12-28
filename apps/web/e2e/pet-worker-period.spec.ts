import {expect,test} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),require=createRequire(resolve(web,'package.json'));
const {build}=require('esbuild') as typeof import('esbuild');
test('phone worker records actual odometer evidence, manager approves then seals and downloads exact private worker-period CSV',async({page})=>{
 const origin='http://127.0.0.1:41879',endpoint='/api/modules/pet-service-manager/industry-operations/worker-period';
 const ids=Array.from({length:9},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const [tenant,manager,worker,visitId,qualId,claimId,decisionId,receiptId,oldClaimId]=ids,date='2026-12-28',sourceDigest='a'.repeat(64),claimDigest='b'.repeat(64),reviewDigest='c'.repeat(64),recordedAt='2026-12-28T19:00:00.000Z';
 let role='worker',stage='none',receipt:any=null,writes=0,reads=0;
 const records=[{id:qualId,tenantId:tenant,kind:'worker_qualification',status:'qualified',title:'Assigned worker',version:1,data:{workerId:worker}},
  {id:visitId,tenantId:tenant,kind:'service_booking',status:'completed',title:'PRIVATE pet visit',version:3,data:{date,staff:'Assigned worker',workerQualificationId:qualId,actualArrivedAt:'2026-12-28T10:00:00.000Z',actualCompletedAt:'2026-12-28T10:05:00.000Z',actualArrivalWorkerId:worker,actualCompletionWorkerId:worker,location:'PRIVATE address',followUp:'PRIVATE note'}}];
 const row={visitId,visitVersion:3,date,observedMilliseconds:300000,mileageTenths:35,mileageClaimId:claimId,approvalId:decisionId},pin={workerId:worker,from:date,through:date};
 const claim={id:claimId,digest:claimDigest,revision:2,mode:'odometer',meterRef:'vehicle-a',startTenths:10000,endTenths:10035,milesTenths:35,recordedAt};
 const oldClaim={...claim,id:oldClaimId,digest:'d'.repeat(64),revision:1,endTenths:10030,milesTenths:30};let corrected=false;
 const bundle=await build({stdin:{resolveDir:web,loader:'tsx',contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import {PetVisitMileage} from './src/components/industry/PetWorkerPeriod';import {PetVisitTimeReview} from './src/components/industry/PetVisitTimeReview';localStorage.setItem('activeTenantId',"+JSON.stringify(tenant)+");const store={canManage:true,records:"+JSON.stringify(records)+",refreshRequired:false,working:false,loading:false};createRoot(document.getElementById('root')!).render(<><PetVisitMileage tenantId="+JSON.stringify(tenant)+" visitId="+JSON.stringify(visitId)+" visitVersion={3} ready/>{location.pathname==='/manager'&&<PetVisitTimeReview tenantId="+JSON.stringify(tenant)+" store={store as any} defaultDay="+JSON.stringify(date)+" canWrite/>}</>);"},
  bundle:true,write:false,outfile:'pet-worker-period-fixture.js',format:'iife',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'\"test\"','process.env':'{}'},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],
  alias:{'@':resolve(web,'src'),react:dirname(require.resolve('react')),'react-dom':dirname(require.resolve('react-dom'))},
  plugins:[{name:'synthetic-auth-context',setup(b){b.onResolve({filter:/components\/AuthProvider$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:"const auth={user:{id:location.pathname==='/worker'?"+JSON.stringify(worker)+":"+JSON.stringify(manager)+"},loading:false,captureIdentity:()=>()=>true};export function useAuth(){return auth};"}));}}]});
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(['/worker','/manager'].includes(url.pathname))return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
  const answer=(json:unknown,status=200)=>route.fulfill({status,json,headers:{'Cache-Control':'private, no-store'}});
  const view=()=>({tenantId:tenant,visitId,visitVersion:3,date,sourceDigest,state:stage,canClaim:role==='worker'&&stage==='none',canCorrect:role==='worker'&&stage==='pending'&&!corrected,canApprove:role==='manager'&&stage==='pending',canDecline:role==='manager'&&stage==='pending',claim:stage==='none'?null:corrected?claim:oldClaim,decision:stage==='approved'?{id:decisionId,recordedAt}:null});
  if(url.pathname===endpoint+'/mileage'){if(req.method()==='GET')return answer(view());writes++;const p=req.postDataJSON();
   if(p.action==='claim'){expect(role).toBe('worker');expect(p).toEqual({visitId,visitVersion:3,action:'claim',sourceDigest,mode:'odometer',meterRef:'vehicle-a',startTenths:10000,endTenths:10030,confirmed:true});stage='pending';}
   else if(p.action==='correct'){expect(role).toBe('worker');expect(p).toEqual({visitId,visitVersion:3,action:'correct',sourceDigest,claimId:oldClaimId,claimDigest:oldClaim.digest,reason:'odometer_entry_error',mode:'odometer',meterRef:'vehicle-a',startTenths:10000,endTenths:10035,confirmed:true});corrected=true;}
   else{expect(role).toBe('manager');expect(p).toEqual({visitId,visitVersion:3,action:'decide',claimId,claimDigest,outcome:'approved',confirmed:true});stage='approved';}return route.abort('failed');}
  if(url.pathname===endpoint+'/preview'){expect(req.postDataJSON()).toEqual(pin);return answer({tenantId:tenant,...pin,rows:[{...row,state:'ready'}],unplaced:0,oversized:false,verifiedTime:300000,verifiedMileage:35,reviewDigest,canSeal:true});}
  if(url.pathname===endpoint+'/seal'){writes++;const p=req.postDataJSON();expect(p).toEqual({...pin,commandId:p.commandId,reviewDigest,confirmed:true});receipt={...pin,commandId:p.commandId,reviewDigest,receiptId,recordedAt,rows:[row],totalMilliseconds:300000,totalMileageTenths:35};return route.abort('failed');}
  if(url.pathname===endpoint+'/receipt'){reads++;expect(url.searchParams.get('commandId')).toBe(receipt.commandId);return answer({tenantId:tenant,receipt});}
  return answer({},404);
 });
 const enter=async(who:string)=>{role=who;await page.goto(origin+'/'+who);await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text});};
 await page.setViewportSize({width:390,height:844});await enter('worker');await page.getByText('Business mileage attestation').click();await page.getByRole('button',{name:'Open exact mileage review'}).click();
 await page.getByLabel('Internal meter reference').fill('vehicle-a');await page.getByLabel('Actual odometer start (miles)').fill('1000');await page.getByLabel('Actual odometer end (miles)').fill('1003');
 await expect(page.getByText('Recorded difference: 3.0 miles.')).toBeVisible();await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Record mileage attestation'}).click();
 await expect(page.getByRole('status')).toContainText('independent manager review required');expect(writes).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 await page.getByLabel('Mileage correction reason').selectOption('odometer_entry_error');await page.getByLabel('Internal meter reference').fill('vehicle-a');await page.getByLabel('Actual odometer start (miles)').fill('1000');await page.getByLabel('Actual odometer end (miles)').fill('1003.5');
 await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Correct pending mileage attestation'}).click();
 await expect(page.getByRole('status')).toContainText('Original pending claim retained');await expect(page.getByText(/Claim revision 2: 3.5 miles/)).toBeVisible();expect(writes).toBe(2);
 await enter('manager');await page.getByText('Business mileage attestation').click();await page.getByRole('button',{name:'Open exact mileage review'}).click();
 const desk=page.locator('details').filter({hasText:'Business mileage attestation'});await desk.getByRole('checkbox').check();await desk.getByRole('button',{name:'Approve mileage evidence'}).click();await expect(desk.getByRole('status')).toContainText('No wages or reimbursement paid');expect(writes).toBe(3);
 await page.getByText('Assigned visit time review',{exact:true}).click();await page.getByLabel('Review worker').selectOption(worker);await page.getByText('Worker time + mileage evidence handoff',{exact:true}).click();
 await page.getByRole('button',{name:'Review exact worker period'}).click();const plan=page.getByRole('region',{name:'Exact worker period plan'});await expect(plan).toContainText('300000 observed ms');await expect(plan).toContainText('3.5 approved business miles');
 await plan.getByRole('checkbox').check();await plan.getByRole('button',{name:'Seal clean worker evidence handoff'}).click();const saved=page.getByRole('region',{name:'Frozen worker period handoff'});await expect(saved).toContainText('3.5');expect(writes).toBe(4);expect(reads).toBe(1);
 const dl=page.waitForEvent('download');await saved.getByRole('button',{name:'Download exact time and mileage CSV'}).click();const download=await dl;expect(download.suggestedFilename()).toContain('pet-worker-evidence');
 const stream=await download.createReadStream();const chunks:Buffer[]=[];for await(const chunk of stream)chunks.push(Buffer.from(chunk));const csv=Buffer.concat(chunks).toString('utf8');
 expect(csv).toContain([worker,date,visitId,3,300000,35,claimId,decisionId].join(','));expect(csv).not.toContain('PRIVATE');expect(csv).not.toContain('vehicle-a');expect(writes).toBe(4);expect(reads).toBe(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
